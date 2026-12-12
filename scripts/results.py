#!/usr/bin/env python3
"""Build runs/, traces/ and RESULTS.md from Harbor job folders. Every figure comes from a file it copies.

    python3 scripts/results.py --job-prefix heldout          # held-out runs -> RESULTS.md
    python3 scripts/results.py --job-prefix tune --out TUNING.md --no-copy   # tuning runs, kept out of RESULTS.md

For each configuration (A, B, Best) and each id in HELDOUT.md it takes the newest trial in
jobs/<config>/<job-prefix>*/ and reads:
  - verifier/reward.txt                      test result (1 = pass)
  - agent/pi/sessions/*.jsonl                usage the provider reported, per assistant message
  - agent/route/decisions.jsonl              router decisions, per-call latency, switch estimates
  - result.json                              wall-clock start and end of the agent
"""
import argparse, json, shutil, statistics, sys
from pathlib import Path

import yaml  # noqa: available in the project venv

ROOT = Path(__file__).resolve().parent.parent
CONFIGS = ["A", "B", "Best"]


def heldout_ids():
    return [l.split(":")[0].strip() for l in (ROOT / "HELDOUT.md").read_text().splitlines() if l.strip()]


def policy():
    return yaml.safe_load((ROOT / "policy" / "route-policy.yaml").read_text())


def tier_of(route, pol):
    for t, m in pol["models"].items():
        if route in m["routes"]:
            return t
    return None


# Trials that never let the model work (Pi install timed out, run cancelled by us) are not results.
# They are listed in RESULTS.md and the newest trial that did run is used instead.
INFRA_ERRORS = {"AgentSetupTimeoutError", "CancelledError", "EnvironmentStartTimeoutError"}
SKIPPED = []
# Trials excluded by name, with the reason. Each one was rerun.
EXCLUDED = {
    'heldout-a/copier-org__copier-2646__ivA7CnQ': "Pi killed by the Docker VM's out-of-memory killer (6 task containers on 11.7 GB); rerun with fewer at once",
    'heldout-a/nesquena__hermes-webui-330_inter__jmeVQaL': "Pi killed by the Docker VM's out-of-memory killer (6 task containers on 11.7 GB); rerun with fewer at once",
    'heldout-a/pyinfra-dev__pyinfra-1679_interf__rUshM6A': "Pi killed by the Docker VM's out-of-memory killer (6 task containers on 11.7 GB); rerun with fewer at once",
    'heldout-a/sigma67__ytmusicapi-909_interfac__rFMhZtM': "Pi's installer download failed before the model started; rerun",
    'heldout-best/copier-org__copier-2646__HRaAoKm': "Pi killed by the Docker VM's out-of-memory killer (6 task containers on 11.7 GB); rerun with fewer at once",
}

def newest_trial(config, task, prefix):
    cands = []
    for job in (ROOT / "jobs" / config).glob(f"{prefix}*"):
        # Harbor shortens long task names in folder names, so match on result.json's task_name.
        for trial in job.glob("*__*"):
            if (trial / "result.json").exists():
                res = json.loads((trial / "result.json").read_text())
                if res.get("task_name", "").split("/")[-1] != task:
                    continue
                exc = (res.get("exception_info") or {}).get("exception_type")
                key = trial.parent.name + "/" + trial.name
                if key in EXCLUDED:
                    SKIPPED.append((config, task, key, EXCLUDED[key]))
                    continue
                if exc in INFRA_ERRORS:
                    SKIPPED.append((config, task, trial.parent.name + "/" + trial.name, exc))
                    continue
                cands.append(trial)
    return max(cands, key=lambda p: p.stat().st_mtime) if cands else None


def session_messages(trial):
    msgs = []
    for f in sorted((trial / "agent" / "pi" / "sessions").glob("*.jsonl")):
        for line in f.read_text().splitlines():
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            m = e.get("message") if e.get("type") == "message" else None
            if m and m.get("role") == "assistant" and m.get("usage"):
                msgs.append(m)
    return msgs


def read_jsonl(p):
    if not p.exists():
        return []
    out = []
    for line in p.read_text().splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def iso_s(a, b):
    from datetime import datetime
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (f(b) - f(a)).total_seconds()


def analyse(trial, pol):
    res = json.loads((trial / "result.json").read_text())
    reward_file = trial / "verifier" / "reward.txt"
    reward = float(reward_file.read_text().strip()) if reward_file.exists() else None
    if reward is None:
        reward = (res.get("verifier_result") or {}).get("rewards", {}).get("reward")
    msgs = session_messages(trial)
    tok = {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0}
    cost = {"uncached_input": 0.0, "cached_input": 0.0, "output": 0.0}
    mix = {}
    unpriced = 0
    for m in msgs:
        u = m["usage"]
        route = f"{m.get('provider')}/{m.get('model')}"
        t = tier_of(route, pol)
        for k in tok:
            tok[k] += u.get(k, 0) or 0
        mix[route] = mix.get(route, 0) + 1
        if t is None:
            unpriced += 1
            continue
        p = pol["models"][t]["price"]
        cost["uncached_input"] += (u.get("input", 0) or 0) * p["input"] / 1e6
        cost["cached_input"] += ((u.get("cacheRead", 0) or 0) * p["cache_read"] + (u.get("cacheWrite", 0) or 0) * p["cache_write"]) / 1e6
        cost["output"] += (u.get("output", 0) or 0) * p["output"] / 1e6
    prompt = tok["input"] + tok["cacheRead"] + tok["cacheWrite"]
    trace = read_jsonl(trial / "agent" / "route" / "decisions.jsonl")
    lat = [r["latency_ms"] for r in trace if r.get("type") == "usage" and r.get("latency_ms") and r.get("level") != "subtask"]
    switches = sum(1 for r in trace if r.get("type") == "decision" and r.get("switched"))
    ae = res.get("agent_execution") or {}
    wall = iso_s(ae["started_at"], ae["finished_at"]) if ae.get("started_at") and ae.get("finished_at") else None
    return {
        "trial": str(trial.relative_to(ROOT)), "reward": reward, "passed": reward == 1.0,
        "calls": len(msgs), "tokens": tok, "cost": cost, "cost_total": sum(cost.values()),
        "cache_hit_rate": tok["cacheRead"] / prompt if prompt else 0.0, "latencies_ms": lat,
        "wall_s": wall, "switches": switches, "model_mix": mix, "unpriced_calls": unpriced,
        "exception": (res.get("exception_info") or {}).get("exception_type") if res.get("exception_info") else None,
    }


def copy_run(trial, dest):
    dest.mkdir(parents=True, exist_ok=True)
    for rel in ["result.json", "verifier/reward.txt", "verifier/report.json", "agent/route", "agent/pi/sessions"]:
        src = trial / rel
        if src.is_dir():
            shutil.copytree(src, dest / rel, dirs_exist_ok=True)
        elif src.exists():
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest / rel)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job-prefix", default="heldout")
    ap.add_argument("--out", default="RESULTS.md")
    ap.add_argument("--no-copy", action="store_true")
    a = ap.parse_args()
    pol = policy()
    ids = heldout_ids()
    rows, per_task = {}, {}
    for c in CONFIGS:
        stats = []
        for t in ids:
            trial = newest_trial(c, t, a.job_prefix)
            if trial is None:
                per_task[(c, t)] = None
                continue
            s = analyse(trial, pol)
            per_task[(c, t)] = s
            stats.append(s)
            if not a.no_copy:
                copy_run(trial, ROOT / "runs" / c / t)
                if c.startswith("Best"):
                    (ROOT / "traces").mkdir(exist_ok=True)
                    # One record per decision: the decision as logged before the call, joined with the
                    # usage the provider reported for that call (matched by decision_id) and the task
                    # outcome. plugin_loaded, compaction and control records are kept as they are.
                    recs = list(read_jsonl(trial / "agent" / "route" / "decisions.jsonl"))
                    usage = {}
                    for r in recs:
                        if r.get("type") == "usage" and r.get("decision_id"):
                            usage.setdefault(r["decision_id"], []).append({k: r.get(k) for k in (
                                "route", "tier", "usage", "latency_ms", "stop_reason", "error",
                                "reference_cost_usd", "actual_cost_usd", "pi_reported_cost_usd", "estimate_check")})
                    outcome = {"reward": s["reward"], "passed": s["passed"]}
                    with open(ROOT / "traces" / f"{t}.jsonl", "w") as out:
                        for r in recs:
                            if r.get("type") == "usage":
                                continue
                            if r.get("type") == "decision":
                                u = usage.get(r.get("decision_id"), [])
                                r["reported_usage"] = u[0] if len(u) == 1 else (u or None)
                            r["task_outcome"] = outcome
                            out.write(json.dumps(r) + "\n")
        rows[c] = stats

    def fig(c):
        st = rows[c]
        passed = [s for s in st if s["passed"]]
        n = len(passed)
        tot = {k: sum(s["cost"][k] for s in st) for k in ("cached_input", "uncached_input", "output")}
        allc = sum(tot.values())
        tok = {k: sum(s["tokens"][k] for s in st) for k in ("input", "cacheRead", "cacheWrite", "output")}
        prompt = tok["input"] + tok["cacheRead"] + tok["cacheWrite"]
        lat = [x for s in st for x in s["latencies_ms"]]
        walls = [s["wall_s"] for s in st if s["wall_s"] is not None]
        per = (lambda v: f"${v / n:.4f}") if n else (lambda v: "n/a (0 passed)")
        return {
            "ran": len(st), "passed": n, "total_ref": allc,
            "per_pass": per(allc), "per_pass_split": " / ".join(per(tot[k]) for k in ("cached_input", "uncached_input", "output")),
            "hit": f"{(tok['cacheRead'] / prompt * 100) if prompt else 0:.1f}%",
            "lat": f"{statistics.median(lat) / 1000:.1f} s" if lat else "n/a",
            "wall": f"{statistics.median(walls) / 60:.1f} min" if walls else "n/a",
            "switches": sum(s["switches"] for s in st), "calls": sum(s["calls"] for s in st),
        }

    lines = [f"# Results: {'held-out' if a.job_prefix == 'heldout' else a.job_prefix} runs", "",
             f"Generated by `scripts/results.py --job-prefix {a.job_prefix}` from the files in `runs/` and `traces/`. "
             "Actual spend is $0 on every row (free tiers); costs are reference costs at the list prices in "
             "`policy/route-policy.yaml` (checked 2026-12-11), from the token usage the provider reported.", "",
             "| Config | Passed | Cost per passed task at prices paid: cached in / uncached in / output | Total reference cost | Reference cost per passed task | split: cached in / uncached in / output | Cache hit rate | Median latency per LLM call | Median wall-clock per task | Switches | LLM calls |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for c in CONFIGS:
        f = fig(c)
        lines.append(f"| {c} | {f['passed']}/{len(ids)}" + (f" (ran {f['ran']})" if f["ran"] != len(ids) else "") +
                     f" | $0.00: $0.00 / $0.00 / $0.00 (free tiers) | ${f['total_ref']:.4f} | {f['per_pass']} | {f['per_pass_split']} | {f['hit']} | {f['lat']} | {f['wall']} | {f['switches']} | {f['calls']} |")
    lines += ["", "## Per task", "", "| Task | A | B | Best |", "|---|---|---|---|"]
    for t in ids:
        cells = []
        for c in CONFIGS:
            s = per_task.get((c, t))
            cells.append("not run" if s is None else f"{'PASS' if s['passed'] else 'fail'} · {s['calls']} calls · ${s['cost_total']:.4f}" + (f" · {s['exception']}" if s["exception"] else ""))
        lines.append(f"| {t} | " + " | ".join(cells) + " |")
    # Plain comparison with A, as the rubric asks: where Best did worse.
    lines += ["", "## Where Best did worse than A", ""]
    worse = []
    for t in ids:
        sa, sb = per_task.get(("A", t)), per_task.get(("Best", t))
        if not sa or not sb:
            continue
        if sa["passed"] and not sb["passed"]:
            worse.append(f"- **{t}: A passed, Best failed.**")
        if sb["cost_total"] > sa["cost_total"]:
            worse.append(f"- {t}: Best cost more than A (${sb['cost_total']:.4f} vs ${sa['cost_total']:.4f} reference).")
        if sb["wall_s"] and sa["wall_s"] and sb["wall_s"] > sa["wall_s"]:
            worse.append(f"- {t}: Best took longer than A ({sb['wall_s']/60:.1f} vs {sa['wall_s']/60:.1f} min wall-clock).")
    lines += worse or ["- On no task did Best fail where A passed, cost more, or take longer."]
    # What we paid, and what Best's tokens would have cost on A's model.
    sp = pol["models"]["strong"]["price"]
    pinned = sum((st["tokens"]["input"] * sp["input"] + st["tokens"]["cacheRead"] * sp["cache_read"] +
                  st["tokens"]["cacheWrite"] * sp["cache_write"] + st["tokens"]["output"] * sp["output"]) / 1e6
                 for (c, t), st in per_task.items() if c == "Best" and st)
    lines += ["", "## Cost at the prices we paid", "",
              "Every configuration cost **$0.00** in money: A ran on NVIDIA's free API, B on OpenRouter `:free`, Best on both. "
              "The cost columns above are reference costs: the provider-reported tokens at the list prices in the policy. "
              f"Best's own tokens priced at A's rates come to **${pinned:.4f}** (an estimate: it assumes A would have used the same tokens; "
              "the measured A runs are the row above)."]
    if SKIPPED:
        lines += ["", "## Trials not counted", "",
                  "These trials ended before the model could work (infrastructure), or were duplicates we stopped. "
                  "Each task was rerun and the rerun is the row above.", "",
                  "| Config | Task | Trial | Why |", "|---|---|---|---|"]
        for c, t, tr, exc in sorted(set(SKIPPED)):
            lines.append(f"| {c} | {t} | `{tr}` | {exc} |")
    (ROOT / a.out).write_text("\n".join(lines) + "\n")
    (ROOT / (a.out.replace(".md", ".json"))).write_text(json.dumps({f"{c}|{t}": s for (c, t), s in per_task.items()}, indent=1, default=str))
    print("\n".join(lines))


if __name__ == "__main__":
    sys.exit(main())
