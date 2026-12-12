"""Explain decision records from traces/ in plain words: which model ran, why, and what staying on the
previous model would have cost, next to what the provider reported.

  python3 scripts/explain.py traces/<task>.jsonl            # every decision in the task
  python3 scripts/explain.py traces/<task>.jsonl 12 13      # decisions at line 12 and 13 of the file
  python3 scripts/explain.py --random 5 traces/*.jsonl      # five random decisions, as in the interview
"""
import json
import random
import sys


def explain(path, n, d):
    to, frm, est, pol = d.get("to") or {}, d.get("from") or {}, d.get("estimate") or {}, d.get("policy") or {}
    ru = d.get("reported_usage") or {}
    if isinstance(ru, list):
        ru = ru[-1] if ru else {}
    u = ru.get("usage") or {}
    eng = d.get("engine") or {}
    out = [f"{path}:{n}  decision {d.get('decision_id')}  ({d.get('level')}, request {d.get('request_reason')}, turn {d.get('turn')})",
           f"  ran:      {to.get('route')} ({to.get('tier')}, effort {to.get('effort')})"
           + (f"; switched from {(frm.get('route') or frm.get('model'))}" if d.get("switched") else f"; stayed (previous {(frm.get('route') or frm.get('model')) or 'none'})"),
           f"  why:      rule `{pol.get('rule')}`: {pol.get('explanation')}"]
    if eng:
        o = eng.get("output") or {}
        out.append(f"  engine:   {eng.get('name')} advised {o.get('tier')} / {o.get('effort')} (confidence {o.get('confidence')}): {o.get('why')}")
    if est:
        out.append(f"  estimate: stay ${est.get('stay_usd', 0):.5f} vs switch ${est.get('switch_usd', 0):.5f} "
                   f"(prefix {est.get('prefix_tokens')} tok, new {est.get('new_tokens')} tok, cache {'warm' if est.get('cache_warm') else 'cold'}, "
                   f"age {est.get('cache_age_s')} s, payback {est.get('payback_calls')} calls)")
    if u:
        ec = ru.get("estimate_check") or {}
        out.append(f"  reported: {u.get('input')} uncached in, {u.get('cacheRead')} cache read, {u.get('cacheWrite')} cache write, "
                   f"{u.get('output')} out; {ru.get('latency_ms')} ms; reference ${ru.get('reference_cost_usd') or 0:.5f}, paid $0"
                   + (f"; input estimate ${ec.get('estimated_input_usd', 0):.5f} vs actual ${ec.get('actual_input_usd', 0):.5f}" if ec else ""))
        if ru.get("error"):
            out.append(f"  error:    {ru['error'][:160]}")
    if d.get("switched") and d.get("what_switch_loses"):
        out.append(f"  loses:    {d['what_switch_loses']}")
    out.append(f"  outcome:  task {'passed' if (d.get('task_outcome') or {}).get('passed') else 'failed'}")
    return "\n".join(out)


def main(argv):
    pick = None
    if argv and argv[0] == "--random":
        pick, argv = int(argv[1]), argv[2:]
    files = [a for a in argv if not a.isdigit()]
    lines = {int(a) for a in argv if a.isdigit()}
    recs = []
    for f in files:
        for n, line in enumerate(open(f), 1):
            d = json.loads(line)
            if d.get("type") == "decision" and (not lines or n in lines):
                recs.append((f, n, d))
    if pick:
        recs = random.sample(recs, min(pick, len(recs)))
    print("\n\n".join(explain(*r) for r in recs))


if __name__ == "__main__":
    main(sys.argv[1:])
