// Copperline routed harness: a Pi 1.8.0 extension.
// Registers the virtual model `router/auto`. Pi calls route() before every LLM request in the session;
// the engine gives advice, the policy decides, every decision is written to a JSONL trace.
// Also: a `delegate` tool for sub-tasks in a fresh context, the /route command, and a receipt per task.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  ENGINES, computeFeatures, decide, estimateSwitch, matchFloorPaths, nextState, refCost, troubled,
  type Decision, type Effort, type Features, type Policy, type RouterState, type Tier,
} from "./core.ts";

const HERE = (() => { try { return path.dirname(fileURLToPath(import.meta.url)); } catch { return __dirname; } })();
const POLICY_PATH = process.env.ROUTER_POLICY ?? path.resolve(HERE, "../../policy/route-policy.yaml");
const TRACE_DIR = process.env.ROUTER_TRACE_DIR ?? path.join(os.homedir(), ".pi", "router");
const ENGINE_NAME = process.env.ROUTER_ENGINE ?? "rules";
const TASK_ID = process.env.ROUTER_TASK_ID ?? "interactive";
const MODE = process.env.ROUTER_MODE ?? "route"; // "route" = router/auto; "observe" = log usage only (pinned A/B runs)
const IS_CHILD = process.env.ROUTER_CHILD === "1";

function loadPolicy(): Policy {
  // The repo keeps the readable YAML; runs load the JSON copy made from it (scripts/policy_json.py),
  // because Pi installs outside Docker images cannot always resolve the yaml package.
  const raw = fs.readFileSync(POLICY_PATH, "utf8");
  let p: Policy;
  if (POLICY_PATH.endsWith(".json")) p = JSON.parse(raw);
  else { const req = (globalThis as any).require ?? eval("require"); p = req("yaml").parse(raw); }
  if (process.env.ROUTER_OFF === "1") p.enabled = false;
  return p;
}

// ---------- trace ----------
fs.mkdirSync(TRACE_DIR, { recursive: true });
const TRACE_FILE = path.join(TRACE_DIR, IS_CHILD ? "decisions.child.jsonl" : "decisions.jsonl");
function trace(rec: Record<string, unknown>) {
  fs.appendFileSync(TRACE_FILE, JSON.stringify({ ts: new Date().toISOString(), task_id: TASK_ID, ...rec }) + "\n");
}

// ---------- per-process bookkeeping ----------
interface Pending { id: string; t0: number; tier: Tier; level: string; chosenEstimateUsd: number | null }
let seq = 0;
let pending: Pending | undefined;
let compacted = false;
let lastLatencyMs = 0;
let spentUsd = 0;
const decisions: (Decision & { id: string; turn: number; model: string; engineWhy: string })[] = [];
const routeCooldown = new Map<string, number>(); // route -> epoch ms until usable again
// Does the provider actually report cache reads on this route? Learned from usage, not assumed.
const cacheSeen = new Map<string, { warmCalls: number; reads: number }>();
let lastRoute: string | null = null;
function cacheObservedFor(route: string | null): boolean | undefined {
  const c = route ? cacheSeen.get(route) : undefined;
  if (!c || c.warmCalls < 2) return undefined; // not enough evidence yet: trust the policy
  return c.reads > 0;
}
interface Line { calls: number; input: number; output: number; cacheRead: number; cacheWrite: number; refUsd: number; latencies: number[] }
const mix = new Map<string, Line>();
let pinnedEstimateUsd = 0; // what configuration A's model would have cost for the same tokens (estimate)

function tierOfModel(policy: Policy, provider: string, id: string): Tier | undefined {
  for (const t of Object.keys(policy.models) as Tier[]) if (policy.models[t].routes.includes(`${provider}/${id}`)) return t;
  return undefined;
}

function pickRoute(policy: Policy, tier: Tier, ctx: ExtensionContext): { route: string; model: any } | undefined {
  const now = Date.now();
  const routes = policy.models[tier].routes;
  const usable = routes.filter((r) => (routeCooldown.get(r) ?? 0) <= now);
  for (const r of [...usable, ...routes]) {
    const i = r.indexOf("/");
    const model = ctx.modelRegistry.find(r.slice(0, i), r.slice(i + 1));
    if (model && (ctx.modelRegistry as any).hasConfiguredAuth(model)) return { route: r, model };
  }
  return undefined;
}

function errorKind(msg: string | undefined): "413" | "429" | "503" | "other" {
  const m = msg ?? "";
  if (/\b413\b|too large|payload|request entity/i.test(m)) return "413";
  if (/\b429\b|rate.?limit|quota|resource.?exhausted|too many requests/i.test(m)) return "429";
  if (/\b50[0-4]\b|overloaded|unavailable|timeout|ECONNRESET/i.test(m)) return "503";
  return "other";
}

function newId(): string { return `${TASK_ID}:${process.pid}:${++seq}`; }

// ---------- receipt ----------
function writeReceipt(policy: Policy) {
  const lines = [...mix.entries()];
  const tot = lines.reduce((a, [, l]) => ({ calls: a.calls + l.calls, input: a.input + l.input, cacheRead: a.cacheRead + l.cacheRead, cacheWrite: a.cacheWrite + l.cacheWrite, output: a.output + l.output, refUsd: a.refUsd + l.refUsd }), { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, refUsd: 0 });
  const promptTokens = tot.input + tot.cacheRead + tot.cacheWrite;
  const hit = promptTokens ? tot.cacheRead / promptTokens : 0;
  const switches = decisions.filter((d) => d.switched).length;
  const json = {
    task_id: TASK_ID, mode: MODE, engine: ENGINE_NAME, policy_version: policy.version,
    actual_spend_usd: 0, reference_cost_usd: tot.refUsd,
    estimated_cost_if_pinned_to_A_usd: pinnedEstimateUsd, pinned_estimate_is_estimate: true,
    cache_hit_rate: hit, calls: tot.calls, switches,
    model_mix: Object.fromEntries(lines.map(([k, l]) => [k, { calls: l.calls, input: l.input, cacheRead: l.cacheRead, cacheWrite: l.cacheWrite, output: l.output, reference_usd: l.refUsd }])),
  };
  fs.writeFileSync(path.join(TRACE_DIR, IS_CHILD ? "receipt.child.json" : "receipt.json"), JSON.stringify(json, null, 2));
  const md = [
    `# Routing receipt: ${TASK_ID}`,
    ``,
    `Policy ${policy.version}, engine \`${ENGINE_NAME}\`, mode ${MODE}.`,
    ``,
    `| Model | Calls | Uncached in | Cache read | Cache write | Output | Reference cost |`,
    `|---|---|---|---|---|---|---|`,
    ...lines.map(([k, l]) => `| ${k} | ${l.calls} | ${l.input} | ${l.cacheRead} | ${l.cacheWrite} | ${l.output} | $${l.refUsd.toFixed(4)} |`),
    ``,
    `- Actual spend: **$0** (free tiers). Reference cost at list prices: **$${tot.refUsd.toFixed(4)}**.`,
    `- Cache hit rate: **${(hit * 100).toFixed(1)}%** of prompt tokens read from cache.`,
    `- Switches: **${switches}**.`,
    `- If pinned to configuration A's model (${policy.models[policy.pinned_model].name}): **~$${pinnedEstimateUsd.toFixed(4)}**. This is an estimate: same tokens and cache reads, priced at A's rates.`,
    ``,
  ].join("\n");
  fs.writeFileSync(path.join(TRACE_DIR, IS_CHILD ? "receipt.child.md" : "receipt.md"), md);
}

function explainLatest(n: number): string {
  const last = decisions.slice(-n);
  if (!last.length) return "No routing decisions yet.";
  return last.map((d) => `#${d.turn} ${d.switched ? "SWITCH to" : "stayed on"} ${d.model} (${d.tier}, effort ${d.effort}). Rule: ${d.rule}. ${d.explanation}` +
    (d.estimate ? ` Estimate: stay $${d.estimate.stayUsd.toFixed(4)}, switch $${d.estimate.switchUsd.toFixed(4)}, cache ${d.estimate.cacheWarm ? "warm" : "cold"}.` : "")).join("\n");
}

// ---------- extension ----------
export default function routedHarness(pi: ExtensionAPI) {
  const policy = loadPolicy();
  const engine = ENGINES[ENGINE_NAME];
  if (!engine) throw new Error(`Unknown ROUTER_ENGINE ${ENGINE_NAME}; choose one of ${Object.keys(ENGINES).join(", ")}`);
  trace({ type: "plugin_loaded", plugin: "copperline-router", policy_version: policy.version, engine: engine.name, mode: MODE, child: IS_CHILD, pi_version: process.env.PI_VERSION ?? null, policy_path: POLICY_PATH });

  const initial: RouterState = { tier: policy.default_tier, effort: policy.default_effort, switches: 0, lastSwitchTurn: 0, calmTurns: 0, off: !policy.enabled };

  if (MODE === "route") {
    pi.registerVirtualModel<RouterState>({
      provider: "router",
      id: "auto",
      name: "Copperline router",
      thinkingLevels: ["low", "medium", "high"],
      contextWindow: 262_144,
      maxTokens: 65_536,
      route(request, ctx) {
        const now = Date.now();
        const state: RouterState = request.state ?? initial;
        const id = newId();
        const msgs = (request.messages ?? []) as any[];
        const f: Features = computeFeatures(msgs, policy, now, { lastLatencyMs, compacted, spentUsd, cacheObserved: cacheObservedFor(lastRoute) });

        // Compaction summaries and other direct calls: cheap model, no state change.
        if (request.reason === "direct") {
          const pick = pickRoute(policy, "cheap", ctx)!;
          trace({ type: "decision", decision_id: id, level: "direct", request_reason: "direct", turn: f.turns, to: { tier: "cheap", route: pick.route, effort: "low" }, policy: { version: policy.version, rule: "direct-call", explanation: "Compaction summary or extension call outside the agent loop goes to the cheap model." } });
          pending = { id, t0: now, tier: "cheap", level: "direct", chosenEstimateUsd: null };
          return { model: pick.model, thinkingLevel: "low" };
        }

        // Provider errors: back off this route and try the next route of the same tier, then the other tier.
        if (request.reason === "retry" && request.failed) {
          const kind = errorKind(request.failed.message?.errorMessage);
          const failedRoute = `${request.failed.model.provider}/${request.failed.model.id}`;
          if (kind !== "other") routeCooldown.set(failedRoute, now + (kind === "429" ? 60_000 : 20_000));
          let tier = state.tier;
          let pick = pickRoute(policy, tier, ctx);
          let rule = `retry-${kind}-next-route`;
          if (!pick || pick.route === failedRoute) {
            const other: Tier = tier === "cheap" ? "strong" : "cheap";
            const floorTier = f.sensitivePaths.length ? "strong" : "cheap";
            if (!(other === "cheap" && floorTier === "strong")) { tier = other; pick = pickRoute(policy, tier, ctx); rule = `retry-${kind}-other-provider`; }
          }
          pick = pick ?? pickRoute(policy, state.tier, ctx)!;
          trace({ type: "decision", decision_id: id, level: "retry", request_reason: "retry", turn: f.turns, error: request.failed.message?.errorMessage?.slice(0, 300), error_kind: kind, from: { route: failedRoute }, to: { tier, route: pick.route, effort: state.effort }, switched: pick.route !== failedRoute, policy: { version: policy.version, rule, explanation: `Provider error ${kind} on ${failedRoute}; ${pick.route === failedRoute ? "retrying the same route after Pi's backoff" : `moving to ${pick.route}`}.` } });
          pending = { id, t0: now, tier, level: "retry", chosenEstimateUsd: null };
          return { model: pick.model, thinkingLevel: state.effort, state: tier !== state.tier ? { ...state, tier, switches: state.switches + 1, lastSwitchTurn: f.turns } : undefined };
        }

        // Latency target: a route that answered slower than the target is rested, so the next route of the same model is tried.
        let latencyNote: string | null = null;
        if (lastRoute && lastLatencyMs > policy.latency_target_ms && policy.models[state.tier].routes.length > 1) {
          routeCooldown.set(lastRoute, now + 120_000);
          latencyNote = `latency-target: last call on ${lastRoute} took ${lastLatencyMs} ms (target ${policy.latency_target_ms} ms); resting that route for 2 minutes`;
          lastLatencyMs = 0;
        }
        const advice = engine.suggest(f, { tier: state.tier, effort: state.effort }, policy);
        const d = decide(policy, state, f, advice, request.reason);
        const ns = nextState(state, d, f, troubled(f, policy));
        const pick = pickRoute(policy, d.tier, ctx);
        if (!pick) throw new Error(`No usable route for tier ${d.tier}`);
        const prev = request.previous ? `${request.previous.model.provider}/${request.previous.model.id}` : null;
        const est = d.estimate ?? estimateSwitch(f, policy.models[state.tier], policy.models[d.tier]);
        const chosen = d.switched ? est.switchUsd : est.stayUsd;
        compacted = false;
        trace({
          type: "decision", decision_id: id, level: "call", request_reason: request.reason, turn: f.turns,
          engine: { name: engine.name, uses_llm: engine.usesLLM, inputs: f, output: advice },
          policy: { version: policy.version, rule: d.rule, explanation: d.explanation, floor_paths: d.floor, latency_rule: latencyNote },
          state, // router state before this decision, so scripts/replay.ts can re-run it under another policy
          from: { tier: state.tier, effort: state.effort, model: prev },
          to: { tier: d.tier, effort: d.effort, route: pick.route },
          switched: d.switched || (prev !== null && prev !== pick.route),
          estimate: { prefix_tokens: est.prefixTokens, new_tokens: est.newTokens, cache_warm: est.cacheWarm, cache_observed_on_route: f.cacheObserved ?? null, cache_age_s: Number.isFinite(est.cacheAgeS) ? Math.round(est.cacheAgeS) : null, stay_usd: est.stayUsd, switch_usd: est.switchUsd, chosen_usd: chosen, payback_calls: est.paybackCalls },
          what_switch_loses: d.switched ? "Prompt cache of the old model; the old model's thinking blocks (Pi drops them for a different model); provider-specific tool/reasoning formatting is re-serialised." : null,
        });
        pending = { id, t0: now, tier: d.tier, level: "call", chosenEstimateUsd: chosen };
        decisions.push({ ...d, id, turn: f.turns, model: pick.route, engineWhy: advice.why });
        const changed = JSON.stringify(ns) !== JSON.stringify(state);
        return { model: pick.model, thinkingLevel: d.effort, state: changed ? ns : undefined };
      },
    });
  }

  // The one place we touch a request: Gemini 4 rejects tool calls in history that carry no thought
  // signature (400), and Pi forwards signatures only from the same provider+model. After a switch to
  // Gemini, fill the missing ones with the placeholder Gemini accepts. Nothing else is changed.
  // Evidence: evidence/gemini-thought-signature/README.md
  // Off by default: it rewrites the request outside a sub-task, which the plugin otherwise never does.
  // Turn on with ROUTER_GEMINI_SIGNATURE_PATCH=1 only for a pool with Gemini as the target of a switch.
  if (MODE === "route" && process.env.ROUTER_GEMINI_SIGNATURE_PATCH === "1") {
    pi.on("before_provider_request", (event: any) => {
      const p = event.payload;
      if (!p || !Array.isArray(p.contents)) return undefined;
      let patched = 0;
      const contents = p.contents.map((c: any) => {
        if (c?.role !== "model" || !Array.isArray(c.parts)) return c;
        let changed = false;
        const parts = c.parts.map((part: any) => {
          if (part?.functionCall && !part.thoughtSignature) { patched++; changed = true; return { ...part, thoughtSignature: "skip_thought_signature_validator" }; }
          return part;
        });
        return changed ? { ...c, parts } : c;
      });
      if (!patched) return undefined;
      trace({ type: "request_patch", decision_id: pending?.id ?? null, patched_function_calls: patched, why: "Gemini requires a thought signature on earlier tool calls; these came from another model or provider id." });
      return { ...p, contents };
    });
  }

  // Actual usage for every assistant message, matched to the decision that routed it.
  pi.on("message_end", async (event) => {
    const m: any = event.message;
    if (m?.role !== "assistant" || !m.usage) return;
    const route = `${m.provider}/${m.model}`;
    if (route === lastRoute && (m.usage.input ?? 0) + (m.usage.cacheRead ?? 0) > 1024) {
      const c = cacheSeen.get(route) ?? { warmCalls: 0, reads: 0 };
      c.warmCalls++; if ((m.usage.cacheRead ?? 0) > 0) c.reads++;
      cacheSeen.set(route, c);
    }
    lastRoute = route;
    const tier = tierOfModel(policy, m.provider, m.model);
    const price = tier ? policy.models[tier].price : undefined;
    const ref = price ? refCost(m.usage, price) : 0;
    const pinnedPrice = policy.models[policy.pinned_model].price;
    pinnedEstimateUsd += refCost(m.usage, pinnedPrice);
    spentUsd += ref;
    const latency = pending ? Date.now() - pending.t0 : null;
    if (latency !== null) lastLatencyMs = latency;
    const l = mix.get(route) ?? { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, refUsd: 0, latencies: [] };
    l.calls++; l.input += m.usage.input ?? 0; l.output += m.usage.output ?? 0; l.cacheRead += m.usage.cacheRead ?? 0; l.cacheWrite += m.usage.cacheWrite ?? 0; l.refUsd += ref;
    if (latency !== null) l.latencies.push(latency);
    mix.set(route, l);
    const inputSide = price ? ((m.usage.input ?? 0) * price.input + (m.usage.cacheRead ?? 0) * price.cache_read + (m.usage.cacheWrite ?? 0) * price.cache_write) / 1e6 : null;
    trace({
      type: "usage", decision_id: pending?.id ?? null, level: pending?.level ?? (MODE === "observe" ? "pinned" : null), route, tier: tier ?? null,
      usage: { input: m.usage.input, cacheRead: m.usage.cacheRead, cacheWrite: m.usage.cacheWrite, output: m.usage.output, reasoning: m.usage.reasoning ?? null },
      latency_ms: latency, stop_reason: m.stopReason, error: m.errorMessage?.slice(0, 300) ?? null,
      reference_cost_usd: ref, actual_cost_usd: 0, pi_reported_cost_usd: m.usage.cost?.total ?? null,
      cache_observed_on_route: cacheObservedFor(route) ?? null,
      estimate_check: pending?.chosenEstimateUsd != null && inputSide != null ? { estimated_input_usd: pending.chosenEstimateUsd, actual_input_usd: inputSide } : null,
    });
    pending = undefined;
  });

  // Observe mode (pinned A/B runs) has no router, so mark the start of each call here for latency.
  if (MODE === "observe") pi.on("turn_start", async () => { pending = { id: newId(), t0: Date.now(), tier: "cheap", level: "pinned", chosenEstimateUsd: null }; });

  // A compaction rewrites history: the next request shares no prefix with the cached one.
  pi.on("session_compact", async (event: any) => {
    compacted = true;
    trace({ type: "compaction", reason: event.reason, tokens_before: event.compactionEntry?.tokensBefore ?? null, note: "Treated as a cache reset: the next call is priced cold, which makes it a free moment to switch." });
  });

  pi.on("agent_settled", async () => writeReceipt(policy));
  pi.on("session_shutdown", async () => writeReceipt(policy));

  // ---------- the engineer's controls ----------
  pi.registerCommand("route", {
    description: "Explain recent routing decisions. `/route off` pins one model; `/route on` resumes routing; `/route receipt` shows the receipt.",
    handler: async (args, ctx) => {
      const a = (args ?? "").trim();
      if (a === "off") {
        const pick = pickRoute(policy, policy.pinned_model, ctx);
        if (pick && (await pi.setModel(pick.model))) {
          trace({ type: "control", action: "route-off", pinned: pick.route });
          ctx.ui.notify(`Routing off. Pi is pinned to ${pick.route}.`, "info");
        } else ctx.ui.notify("Could not pin a model (no credentials?)", "error");
        return;
      }
      if (a === "on") {
        const v = ctx.modelRegistry.find("router", "auto");
        if (v && (await pi.setModel(v))) { trace({ type: "control", action: "route-on" }); ctx.ui.notify("Routing on (router/auto).", "info"); }
        return;
      }
      if (a === "receipt") { writeReceipt(policy); ctx.ui.notify(fs.readFileSync(path.join(TRACE_DIR, "receipt.md"), "utf8"), "info"); return; }
      ctx.ui.notify(explainLatest(Number(a) || 5), "info");
    },
  });

  // ---------- second level: sub-tasks in a fresh context ----------
  if (MODE === "route" && policy.subtasks.enabled && !IS_CHILD) {
    pi.registerTool({
      name: "delegate",
      label: "Delegate sub-task",
      description: "Run a self-contained sub-task in a fresh context with a written spec (no conversation history). The router picks the model. Returns the sub-agent's final answer.",
      promptSnippet: "Hand a self-contained sub-task (find code, summarise test output, draft one focused change) to a fresh sub-agent with a written spec",
      promptGuidelines: [
        "Use delegate for self-contained exploration, such as locating the code relevant to a bug or summarising a long test failure, so the main context stays small.",
        "When calling delegate, put everything the sub-agent needs into the spec: goal, facts already known, relevant files, constraints and what 'done' means. It cannot see this conversation.",
      ],
      parameters: Type.Object({
        goal: Type.String({ description: "What the sub-agent must achieve" }),
        known_facts: Type.Optional(Type.String({ description: "What you already know that it should not rediscover" })),
        files: Type.Optional(Type.Array(Type.String(), { description: "Relevant file paths" })),
        constraints: Type.Optional(Type.String()),
        done_when: Type.Optional(Type.String()),
        kind: Type.Optional(Type.String({ description: "explore | implement | review" })),
      }),
      async execute(_toolCallId, params: any, signal, _onUpdate, ctx) {
        const spec = [
          `# Sub-task spec`, `Goal: ${params.goal}`,
          params.known_facts ? `Known facts:\n${params.known_facts}` : "",
          params.files?.length ? `Relevant files:\n${params.files.map((x: string) => `- ${x}`).join("\n")}` : "",
          params.constraints ? `Constraints: ${params.constraints}` : "",
          `Done when: ${params.done_when ?? "you can state the answer with file paths and line numbers"}`,
          `Work in ${ctx.cwd}. Do not edit files unless the goal says so. End with a short, concrete answer.`,
        ].filter(Boolean).join("\n\n").slice(0, policy.subtasks.max_spec_chars);
        const floor = matchFloorPaths(spec, policy);
        const kind = String(params.kind ?? "explore");
        const tier: Tier = floor.length ? "strong" : kind === "implement" ? "strong" : policy.subtasks.default_tier;
        const effort: Effort = kind === "explore" ? "low" : "medium";
        const pick = pickRoute(policy, tier, ctx)!;
        const id = newId();
        const t0 = Date.now();
        const rule = floor.length ? "floor" : kind === "implement" ? "subtask-implement-strong" : "subtask-default-tier";
        trace({ type: "decision", decision_id: id, level: "subtask", turn: decisions.length, to: { tier, route: pick.route, effort },
          policy: { version: policy.version, rule, explanation: `Sub-task (${kind}) gets a fresh context with a ${spec.length}-char spec instead of the full history; ${tier} model${floor.length ? ` because of ${floor.join(", ")}` : ""}.`, floor_paths: floor },
          context: { kind: "written-spec", spec_chars: spec.length, spec_tokens_est: Math.round(spec.length / 4), spec },
          estimate: { prefix_tokens: 0, cache_warm: false, note: "Fresh context: no cache to lose, so this is a free moment to pick any model." } });
        const res = await runChild(pick.route, effort, spec, ctx.cwd, signal);
        const price = policy.models[tier].price;
        const ref = refCost(res.usage, price);
        spentUsd += ref;
        trace({ type: "usage", decision_id: id, level: "subtask", route: pick.route, tier, usage: res.usage, calls: res.calls, latency_ms: Date.now() - t0, reference_cost_usd: ref, actual_cost_usd: 0, error: res.error ?? null });
        const l = mix.get(`${pick.route} (sub-task)`) ?? { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, refUsd: 0, latencies: [] };
        l.calls += res.calls; l.input += res.usage.input; l.output += res.usage.output; l.cacheRead += res.usage.cacheRead; l.cacheWrite += res.usage.cacheWrite; l.refUsd += ref;
        mix.set(`${pick.route} (sub-task)`, l);
        return { content: [{ type: "text", text: res.text || `Sub-agent returned no answer${res.error ? `: ${res.error}` : ""}.` }], details: { route: pick.route, tier, usage: res.usage } };
      },
    });
  }
}

interface ChildResult { text: string; usage: { input: number; output: number; cacheRead: number; cacheWrite: number }; calls: number; error?: string }

function runChild(route: string, effort: Effort, spec: string, cwd: string, signal?: AbortSignal): Promise<ChildResult> {
  const i = route.indexOf("/");
  const args = [process.argv[1], "--mode", "json", "-p", "--no-session", "--provider", route.slice(0, i), "--model", route.slice(i + 1), "--thinking", effort];
  return new Promise((resolve) => {
    const out: ChildResult = { text: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, calls: 0 };
    const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ROUTER_CHILD: "1" }, stdio: ["pipe", "pipe", "pipe"], signal });
    p.stdin.end(spec);
    let buf = "";
    p.stdout.on("data", (d) => {
      buf += d.toString();
      let k;
      while ((k = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, k); buf = buf.slice(k + 1);
        try {
          const ev = JSON.parse(line);
          if (ev.type === "message_end" && ev.message?.role === "assistant") {
            const u = ev.message.usage ?? {};
            out.calls++; out.usage.input += u.input ?? 0; out.usage.output += u.output ?? 0; out.usage.cacheRead += u.cacheRead ?? 0; out.usage.cacheWrite += u.cacheWrite ?? 0;
            const t = (ev.message.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
            if (t) out.text = t;
            if (ev.message.errorMessage) out.error = ev.message.errorMessage;
          }
        } catch { /* plain diagnostics */ }
      }
    });
    p.on("error", (e) => { out.error = String(e); resolve(out); });
    p.on("close", () => resolve(out));
  });
}
