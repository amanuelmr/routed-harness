# The Routed Harness: a model router for Pi

A Pi extension that decides, call by call and sub-task by sub-task, which model and reasoning effort
handles the next piece of work. It prices every switch against the warm cache before making it,
keeps the routing policy in one readable file, explains itself (`/route`, a receipt per task), and
switches off with one command. It is evaluated on five held-out SWE-rebench tasks through Harbor,
next to two pinned baselines.

- Results: [RESULTS.md](RESULTS.md). Recommendation: [MEMO.md](MEMO.md).
- How it works: [DESIGN.md](DESIGN.md). The rules: [POLICY.md](POLICY.md) and `policy/route-policy.yaml`.
- What we claim, and how sure we are: [CLAIMS.md](CLAIMS.md). What we know is missing: [KNOWN_GAPS.md](KNOWN_GAPS.md).
- Failures seen in our runs: [FAILURES.md](FAILURES.md). Interim predictions: [PREDICTIONS.md](PREDICTIONS.md).

## Versions

| Part | Version |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.8.0** |
| Harbor | **0.28.0** (`.venv/bin/harbor`) |
| Agent adapter | `harbor_ext/routed_pi.py:RoutedPi`, a subclass of Harbor 0.28.0's built-in Pi adapter (`harbor.agents.installed.pi.Pi`) |
| Dataset | SWE-rebench leaderboard, Harbor format (`datasets/swe-rebench-leaderboard`, not committed) |

## Install the plugin into Pi 1.8.0 (one command)

```bash
npm install -g @earendil-works/pi-coding-agent@1.8.0 && pi install ./plugin
```

`pi install ./plugin` adds the extension (declared in `plugin/package.json` under `pi.extensions`) to
Pi's settings. Then select the router with `pi --model router/auto`. To try it without installing:
`pi -e ./plugin/src/index.ts --model router/auto`. Put `config/models.json` in Pi's agent directory
(`~/.pi/agent/models.json`) so the NVIDIA routes exist (OpenRouter is built into Pi). Run Pi in a container
(`sandbox/pi.sh`): Pi has no permission prompts.
Tested 12 Dec 2026 in a clean `node:22-slim` container: after the command, `pi --list-models` shows
`router/auto` and the plugin logs `plugin_loaded` with policy 1.4.0.

## Run a configuration through Harbor on a list of task ids (one command)

```bash
scripts/run_config.sh <A|B|Best> <job-name> <task-id> [task-id ...]
# e.g. every held-out id with the router:
scripts/run_config.sh Best heldout-best $(cut -d: -f1 HELDOUT.md)
```

The script reads keys from `sandbox/keys.env` on your machine (`NVIDIA_API_KEY` for A and
`OPENROUTER_API_KEY` for B; `GEMINI_API_KEY` is optional) and passes them to the task container as environment
variables. No key is written into this repository; `.gitignore` excludes every key file.

| Config | What runs |
|---|---|
| A | Pi pinned to the strongest model in the pool, Step 5 (StepFun, served by NVIDIA), at Pi's default effort |
| B | Pi pinned to the cheapest model, Nemotron 3.5 Super, called through OpenRouter (`:free`) |
| Best | Pi with the router (`router/auto`) and the `rules` engine |

In A and B the plugin is loaded in `observe` mode: it routes nothing and only records each call's
usage and latency, so all three configurations are measured the same way. Then build the results:

```bash
.venv/bin/python scripts/results.py --job-prefix heldout   # writes RESULTS.md, runs/, traces/
node scripts/replay.ts traces/*.jsonl                       # replay decisions under the current policy
python3 scripts/explain.py --random 5 traces/*.jsonl        # explain decisions: model, rule, stay vs switch, reported usage
cd plugin && npm test                                       # unit tests for engines, policy and estimator
```

## Turn routing off

- In a session: `/route off` pins Pi to configuration A's model. `/route on` resumes routing.
- For a whole run: `ROUTER_OFF=1`, or `enabled: false` in `policy/route-policy.yaml`.
- Or don't load the extension: `pi -ne`.

## What is ours, and credit

Everything in `plugin/`, `policy/`, `harbor_ext/`, `scripts/`, `tests/` and the documents at the root
was written for this project (with coding agents; every claim was checked by us).

- `harbor_ext/routed_pi.py` subclasses Harbor's Pi adapter (Apache-2.0). Its `run()` follows the
  structure of Harbor's own `Pi.run()`: the instruction kept out of argv, and the log filter, which it
  imports. The upload of our files, the environment and the modes are ours.
- The router uses Pi's virtual-model API, `registerVirtualModel` (`docs/virtual-models.md`). We read
  the Jev router example (`examples/extensions/jev-router.ts`, MIT) and pi-jev-router 0.5.0 for its
  shape. No code was copied from either; our router decides per call, not once per session.
- The `delegate` sub-task tool takes the idea of spawning a fresh `pi --mode json -p --no-session`
  process from Pi's subagent example (`examples/extensions/subagent`, MIT). Our version is a few
  lines and adds the written spec and the routing decision.

## Layout

```
plugin/src/core.ts      signals, the two engines, the policy, the switch-cost estimator (pure, tested)
plugin/src/index.ts     the Pi extension: router/auto, usage capture, compaction, /route, receipt, delegate
policy/                 route-policy.yaml (readable rules, versioned)
config/models.json      provider routes for Pi (NVIDIA catalog; Google kept for the Gemini evidence); keys by $VAR only
config/settings.json    Pi retry budget, the same for every configuration
harbor_ext/routed_pi.py Harbor agent adapter
scripts/                run_config.sh, results.py, replay.ts, explain.py
runs/ traces/           Harbor output per config and task; one JSONL record per routing decision
evidence/               tests behind claims (e.g. a model change applies at the next call)
interim/                the interim Sim Hours world and scenarios
```
