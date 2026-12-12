// Pure routing logic: session signals, decision engines, policy, switch-cost estimate.
// No Pi imports here, so it can be unit-tested and replayed against old traces.

export type Tier = "cheap" | "strong";
export type Effort = "low" | "medium" | "high";
export const EFFORTS: Effort[] = ["low", "medium", "high"];

export interface Price { input: number; output: number; cache_read: number; cache_write: number } // USD per 1M tokens
export interface ModelSpec { name: string; provider_family: string; routes: string[]; price: Price; cache_lifetime_s: number; requires_own_tool_signatures?: boolean }

/** Policy check run at load. A model whose API rejects earlier tool calls that it did not sign itself
 *  (Gemini 4 thought signatures, evidence/gemini-thought-signature/) cannot receive a session that
 *  another model started, and the plugin never rewrites a main-session request to hide that. Both
 *  tiers can be switched into mid-session, so such a model is refused for either tier. */
export function checkPolicy(p: Policy): string[] {
  const errors: string[] = [];
  for (const tier of ["cheap", "strong"] as Tier[]) {
    if (p.models[tier]?.requires_own_tool_signatures)
      errors.push(`${tier} model ${p.models[tier].name} requires its own tool-call signatures, so a mid-session switch into it fails; remove it from the pool (use it only in a separate session)`);
  }
  return errors;
}

export interface Policy {
  version: string;
  enabled: boolean;
  pinned_model: Tier;
  models: Record<Tier, ModelSpec>;
  default_tier: Tier;
  default_effort: Effort;
  floors: { paths: string[]; min_tier: Tier; why: string }[];
  cost_ceiling_per_task_usd: number;
  latency_target_ms: number;
  max_switches_per_task: number;
  step_up: { failed_commands_in_a_row: number; failing_tests_after_edit: number; same_file_edits: number; turns_without_progress: number; try_effort_first: boolean };
  step_down: { calm_turns: number; only_when_switch_pays: boolean; payback_calls: number };
  no_switch: { min_turns_between_switches: number; cold_cache_is_free_moment: boolean };
  subtasks: { enabled: boolean; default_tier: Tier; max_spec_chars: number };
}

// ---------- signals from the session ----------

export interface Msg { role: string; content?: any; toolName?: string; isError?: boolean; usage?: any; model?: string; provider?: string; timestamp?: number; stopReason?: string }

export interface Features {
  turns: number;                     // assistant responses so far
  failedCommandsInARow: number;      // trailing run of failing bash calls
  failingTestsAfterEdit: number;     // test runs that failed after the latest edit
  maxSameFileEdits: number;          // most edits to one file
  turnsWithoutProgress: number;      // trailing turns with no successful edit and no passing test
  sensitivePaths: string[];          // touched or named paths that match a floor
  prefixTokens: number;              // tokens the last request carried (cacheable prefix of the next one)
  avgOutputTokens: number;           // mean output tokens per response so far (for the payback count)
  newTokens: number;                 // rough tokens added since the last response (tool results etc.), chars/4
  lastCallAgeS: number;              // seconds since the last model response
  lastLatencyMs: number;             // latency of the last call, if known
  compactedSinceLastCall: boolean;   // a compaction happened after the last response
  cacheObserved?: boolean;           // false once the current route reported no cache reads on warm calls
  spentUsd: number;                  // reference cost so far in this task
}

const TEST_CMD = /\b(pytest|py\.test|tox|nox|unittest|npm (run )?test|yarn test|go test|cargo test|make test)\b/;
const TEST_FAIL = /(\d+ failed|FAILED|ERRORS?\b|Traceback|AssertionError|error:|exit code [1-9]|exited with code [1-9])/;
const TEST_PASS = /(\d+ passed)(?![\s\S]*\d+ failed)/;
const EDIT_TOOLS = new Set(["edit", "write", "multiedit", "apply_patch"]);

function text(content: any): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n");
}

function toolCalls(m: Msg): { name: string; args: any }[] {
  if (m.role !== "assistant" || !Array.isArray(m.content)) return [];
  return m.content.filter((b: any) => b?.type === "toolCall").map((b: any) => ({ name: String(b.name), args: b.arguments ?? {} }));
}

export function matchFloorPaths(s: string, policy: Policy): string[] {
  const hits: string[] = [];
  for (const f of policy.floors) for (const p of f.paths) if (s.includes(p) && !hits.includes(p)) hits.push(p);
  return hits;
}

export function computeFeatures(messages: Msg[], policy: Policy, now: number, opts: { lastLatencyMs?: number; compacted?: boolean; spentUsd?: number; cacheObserved?: boolean } = {}): Features {
  let turns = 0, failedRun = 0, failingAfterEdit = 0, noProgress = 0;
  const editTurns: { path: string; turn: number }[] = [];
  const sensitive = new Set<string>();
  let lastAssistant: Msg | undefined;
  let outSum = 0;
  const pendingCalls = new Map<string, { name: string; args: any }>();
  let sawEdit = false;

  for (const m of messages) {
    if (m.role === "user") for (const p of matchFloorPaths(text(m.content), policy)) sensitive.add(p);
    if (m.role === "assistant") {
      turns++; lastAssistant = m; outSum += m.usage?.output ?? 0;
      let progressThisTurn = false;
      for (const c of toolCalls(m)) {
        const path = String(c.args?.path ?? c.args?.file_path ?? c.args?.command ?? "");
        for (const p of matchFloorPaths(path, policy)) sensitive.add(p);
        if (EDIT_TOOLS.has(c.name) && c.args?.path) {
          editTurns.push({ path: String(c.args.path), turn: turns });
          progressThisTurn = true; sawEdit = true; failingAfterEdit = 0;
        }
        pendingCalls.set(c.name + ":" + JSON.stringify(c.args).slice(0, 200), c);
      }
      noProgress = progressThisTurn ? 0 : noProgress + 1;
    }
    if (m.role === "toolResult") {
      const out = text(m.content);
      if (m.toolName === "bash") {
        const failed = !!m.isError || /exit(ed)? (with )?code [1-9]/i.test(out);
        failedRun = failed ? failedRun + 1 : 0;
        // find the command that produced this result (last bash call)
        const isTest = TEST_CMD.test(out) || /=+ .*(passed|failed).* =+/.test(out);
        if (isTest) {
          if (TEST_PASS.test(out) && !failed) noProgress = 0;
          else if (TEST_FAIL.test(out) && sawEdit) failingAfterEdit++;
        }
      } else if (m.isError) {
        failedRun++;
      }
    }
  }
  const lastIdx = lastAssistant ? messages.lastIndexOf(lastAssistant) : -1;
  const newChars = messages.slice(lastIdx + 1).reduce((n, m: any) => n + JSON.stringify(m.content ?? "").length + (m.toolsAdded ? JSON.stringify(m.toolsAdded).length : 0), 0);
  const u = lastAssistant?.usage ?? {};
  // Before the first response nothing is cached yet: the whole request (system prompt included) is new.
  const prefix = lastAssistant ? (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) + (u.output ?? 0) : 0;
  const age = lastAssistant?.timestamp ? Math.max(0, (now - lastAssistant.timestamp) / 1000) : Infinity;
  return {
    turns,
    failedCommandsInARow: failedRun,
    failingTestsAfterEdit: failingAfterEdit,
    maxSameFileEdits: recentSameFileEdits(editTurns, turns, 8),
    turnsWithoutProgress: noProgress,
    sensitivePaths: [...sensitive],
    prefixTokens: prefix,
    newTokens: Math.round(newChars / 4),
    avgOutputTokens: turns ? Math.round(outSum / turns) : 0,
    lastCallAgeS: age,
    lastLatencyMs: opts.lastLatencyMs ?? 0,
    compactedSinceLastCall: !!opts.compacted,
    cacheObserved: opts.cacheObserved,
    spentUsd: opts.spentUsd ?? 0,
  };
}

/** Most edits to one file within the last `window` assistant turns. */
function recentSameFileEdits(edits: { path: string; turn: number }[], turns: number, window: number): number {
  const counts = new Map<string, number>();
  for (const e of edits) if (turns - e.turn < window) counts.set(e.path, (counts.get(e.path) ?? 0) + 1);
  return Math.max(0, ...counts.values());
}

// ---------- engines: advice only ----------

export interface Advice { tier: Tier; effort: Effort; confidence: number; why: string }
export interface Engine { name: string; usesLLM: boolean; suggest(f: Features, current: { tier: Tier; effort: Effort }, policy: Policy): Advice }

/** Rules engine: thresholds straight from the policy's step-up list. No LLM. */
export const rulesEngine: Engine = {
  name: "rules",
  usesLLM: false,
  suggest(f, cur, p) {
    const s = p.step_up;
    const reasons: string[] = [];
    if (f.failedCommandsInARow >= s.failed_commands_in_a_row) reasons.push(`${f.failedCommandsInARow} failing commands in a row`);
    if (f.failingTestsAfterEdit >= s.failing_tests_after_edit) reasons.push(`tests still failing after an edit (${f.failingTestsAfterEdit}x)`);
    if (f.maxSameFileEdits >= s.same_file_edits) reasons.push(`same file edited ${f.maxSameFileEdits} times`);
    if (f.turnsWithoutProgress >= s.turns_without_progress) reasons.push(`${f.turnsWithoutProgress} turns without progress`);
    if (reasons.length) return { tier: "strong", effort: "medium", confidence: Math.min(0.95, 0.6 + 0.1 * reasons.length), why: reasons.join("; ") };
    return { tier: "cheap", effort: "medium", confidence: 0.6, why: "no trouble signal" };
  },
};

/** Score engine: a small logistic model on session features. No LLM. Weights are hand-set
 *  from the tuning runs (see DESIGN.md); it gives a probability that the strong model is needed. */
export const SCORE_WEIGHTS = { bias: -2.2, failedRun: 0.9, failingTests: 1.1, sameFile: 0.35, noProgress: 0.45, bigPrefix: 0.4 };
export const scoreEngine: Engine = {
  name: "score",
  usesLLM: false,
  suggest(f) {
    const w = SCORE_WEIGHTS;
    const z = w.bias + w.failedRun * f.failedCommandsInARow + w.failingTests * f.failingTestsAfterEdit +
      w.sameFile * Math.max(0, f.maxSameFileEdits - 1) + w.noProgress * f.turnsWithoutProgress + w.bigPrefix * (f.prefixTokens > 80_000 ? 1 : 0);
    const pStrong = 1 / (1 + Math.exp(-z));
    if (pStrong >= 0.5) return { tier: "strong", effort: pStrong > 0.8 ? "high" : "medium", confidence: pStrong, why: `p(strong needed)=${pStrong.toFixed(2)}` };
    return { tier: "cheap", effort: "medium", confidence: 1 - pStrong, why: `p(strong needed)=${pStrong.toFixed(2)}` };
  },
};

export const ENGINES: Record<string, Engine> = { rules: rulesEngine, score: scoreEngine };

// ---------- switch-cost estimate ----------

export interface Estimate { prefixTokens: number; newTokens: number; cacheWarm: boolean; cacheAgeS: number; stayUsd: number; switchUsd: number; ratio: number; paybackCalls: number | null }

/** Input cost of the next call if we stay on `from` versus switch to `to`.
 *  Stay: the prefix is read from a warm cache at the cache-read price (full input price when cold),
 *  plus the new tokens at full input price. Switch: the new model has no cache for this prefix, so
 *  the whole request is paid at full input price, or the cache-write price where the provider charges
 *  a write premium. Output cost is the same either way at equal length, so it is left out. */
export function estimateSwitch(f: Features, from: ModelSpec, to: ModelSpec): Estimate {
  const M = 1_000_000;
  const prefix = f.prefixTokens, fresh = f.newTokens ?? 0;
  const warm = !f.compactedSinceLastCall && f.lastCallAgeS < from.cache_lifetime_s && prefix > 0 && f.cacheObserved !== false;
  const stayUsd = ((warm ? prefix * from.price.cache_read : prefix * from.price.input) + fresh * from.price.input) / M;
  const switchUsd = ((prefix + fresh) * Math.max(to.price.input, to.price.cache_write)) / M;
  // per-call cost (input + expected output) once each model's cache is warm, for the payback count
  const out = f.avgOutputTokens ?? 0;
  const fromWarm = (prefix * from.price.cache_read + fresh * from.price.input + out * from.price.output) / M;
  const toWarm = (prefix * to.price.cache_read + fresh * to.price.input + out * to.price.output) / M;
  const premium = switchUsd - stayUsd, saving = fromWarm - toWarm;
  const paybackCalls = premium <= 0 ? 0 : saving > 0 ? Math.ceil(premium / saving) : null;
  return { prefixTokens: prefix, newTokens: fresh, cacheWarm: warm, cacheAgeS: f.lastCallAgeS, stayUsd, switchUsd, ratio: stayUsd > 0 ? switchUsd / stayUsd : Infinity, paybackCalls };
}

export function refCost(u: any, price: Price): number {
  const M = 1_000_000;
  return ((u?.input ?? 0) * price.input + (u?.output ?? 0) * price.output + (u?.cacheRead ?? 0) * price.cache_read + (u?.cacheWrite ?? 0) * price.cache_write) / M;
}

// ---------- policy: the only place a decision is made ----------

export interface RouterState { tier: Tier; effort: Effort; switches: number; lastSwitchTurn: number; calmTurns: number; off: boolean }
export interface Decision { tier: Tier; effort: Effort; rule: string; explanation: string; switched: boolean; estimate: Estimate | null; floor: string[] }

const rank = (t: Tier) => (t === "strong" ? 1 : 0);

export function decide(policy: Policy, state: RouterState, f: Features, advice: Advice, reason: string): Decision {
  const cur = state.tier;
  const floorPaths = f.sensitivePaths;
  const floorTier: Tier = floorPaths.length ? policy.floors.find((fl) => fl.paths.some((p) => floorPaths.includes(p)))?.min_tier ?? "cheap" : "cheap";
  // Every return goes through mk, and mk clamps to the floor last: whatever the engine advised and
  // whichever rule fired, the decision can never name a tier below the floor.
  const mk = (tier: Tier, effort: Effort, rule: string, explanation: string, est: Estimate | null = null): Decision => {
    if (rank(tier) < rank(floorTier)) {
      explanation = `${explanation} Raised to the ${floorTier} model by the floor (${floorPaths.join(", ")}).`;
      tier = floorTier; rule = "floor";
    }
    return { tier, effort, rule, explanation, switched: tier !== cur, estimate: est, floor: floorPaths };
  };

  if (state.off || !policy.enabled) return mk(policy.pinned_model, policy.default_effort, "routing-off", "Routing is off; using the pinned model.");

  // Floors come first and last: nothing goes below them.
  if (rank(floorTier) > rank(cur)) {
    const est = estimateSwitch(f, policy.models[cur], policy.models[floorTier]);
    return mk(floorTier, state.effort, "floor", `Sensitive path ${floorPaths.join(", ")} requires the ${floorTier} model.`, est);
  }

  const sinceSwitch = f.turns - state.lastSwitchTurn;
  const wantUp = rank(advice.tier) > rank(cur);
  const wantDown = rank(advice.tier) < rank(cur);

  if (wantUp) {
    const est = estimateSwitch(f, policy.models[cur], policy.models["strong"]);
    if (state.switches >= policy.max_switches_per_task) return mk(cur, raise(state.effort), "max-switches", `Switch limit reached; raising effort instead (${advice.why}).`, est);
    if (policy.step_up.try_effort_first && state.effort !== "high" && state.calmTurns >= 0 && !state_effortTried(state)) {
      return mk(cur, raise(state.effort), "step-up-effort", `Trouble signal (${advice.why}); raising effort on the same model first, which keeps the cache.`, est);
    }
    if (f.spentUsd > policy.cost_ceiling_per_task_usd) return mk(cur, raise(state.effort), "cost-ceiling", `Over the task cost ceiling; staying (${advice.why}).`, est);
    return mk("strong", "medium", "step-up", `Trouble signal (${advice.why}); moving to the strong model. Next input costs ~$${est.switchUsd.toFixed(4)} vs $${est.stayUsd.toFixed(4)} to stay.`, est);
  }

  if (wantDown) {
    const est = estimateSwitch(f, policy.models[cur], policy.models[advice.tier]);
    const floorBlocks = rank(floorTier) >= rank(cur);
    if (floorBlocks) return mk(cur, state.effort, "floor", `Floor keeps the ${cur} model (${floorPaths.join(", ")}).`, est);
    if (state.calmTurns < policy.step_down.calm_turns) return mk(cur, state.effort, "no-switch-calm", `Only ${state.calmTurns} calm turns; need ${policy.step_down.calm_turns} before stepping down.`, est);
    if (sinceSwitch < policy.no_switch.min_turns_between_switches) return mk(cur, state.effort, "no-switch-recent", `Switched ${sinceSwitch} turns ago; holding.`, est);
    const coldFree = policy.no_switch.cold_cache_is_free_moment && !est.cacheWarm;
    const pays = coldFree || (est.paybackCalls !== null && est.paybackCalls <= policy.step_down.payback_calls);
    if (policy.step_down.only_when_switch_pays && !pays) return mk(cur, state.effort, "no-switch-warm-cache", `Cache is warm; switching costs $${est.switchUsd.toFixed(4)} vs $${est.stayUsd.toFixed(4)} and pays back only after ${est.paybackCalls ?? "never"} calls.`, est);
    return mk(advice.tier, policy.default_effort, "step-down", `${state.calmTurns} calm turns; stepping down to the cheap model${coldFree ? " while the cache is cold" : `, pays back in ${est.paybackCalls} calls`}.`, est);
  }

  // Same tier: maybe relax effort after calm turns.
  if (state.effort !== policy.default_effort && state.calmTurns >= policy.step_down.calm_turns) {
    return mk(cur, policy.default_effort, "effort-down", "Calm again; effort back to the default.");
  }
  return mk(cur, state.effort, "stay", `Engine agrees with the current ${cur} model (${advice.why}).`);
}

function raise(e: Effort): Effort { return e === "low" ? "medium" : "high"; }
// effort was already raised on this tier if it is above default
function state_effortTried(s: RouterState): boolean { return s.effort === "high"; }

export function nextState(state: RouterState, d: Decision, f: Features, troubled: boolean): RouterState {
  return {
    tier: d.tier,
    effort: d.effort,
    switches: state.switches + (d.switched ? 1 : 0),
    lastSwitchTurn: d.switched ? f.turns : state.lastSwitchTurn,
    calmTurns: troubled ? 0 : state.calmTurns + 1,
    off: state.off,
  };
}

export function troubled(f: Features, p: Policy): boolean {
  const s = p.step_up;
  return f.failedCommandsInARow >= s.failed_commands_in_a_row || f.failingTestsAfterEdit >= s.failing_tests_after_edit ||
    f.maxSameFileEdits >= s.same_file_edits || f.turnsWithoutProgress >= s.turns_without_progress;
}
