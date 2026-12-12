#!/usr/bin/env bash
# Run one configuration through Harbor on a list of task ids.
#   scripts/run_config.sh <A|B|Best|Best-score> <job-name> <task-id> [task-id ...]
# Keys are read from sandbox/keys.env on this machine and passed to the task container as
# environment variables. They are never written into the repository.
# Agent time limit is 2.5x the task's default (slow free endpoints); 2 tasks run at once.
set -euo pipefail
cd "$(dirname "$0")/.."
CONFIG=$1; JOB=$2; shift 2
while IFS= read -r line; do export "$line"; done < <(grep -E '^[A-Z_0-9]+=.+' sandbox/keys.env)
case "$CONFIG" in
  A)          MODEL=nvidia/stepfun-ai/step-5-preview;            KW=(--ak router_mode=observe) ;;
  B)          MODEL=openrouter/nvidia/nemotron-3.5-super-vl:free;   KW=(--ak router_mode=observe) ;;
  Best)       MODEL=router/auto;                              KW=(--ak router_mode=route --ak router_engine=rules) ;;
  Best-score) MODEL=router/auto;                              KW=(--ak router_mode=route --ak router_engine=score) ;;
  *) echo "unknown config $CONFIG"; exit 2 ;;
esac
TASKS=(-p datasets/swe-rebench-leaderboard); for t in "$@"; do TASKS+=(-i "$t"); done
PYTHONPATH="$PWD" exec .venv/bin/harbor run "${TASKS[@]}" \
  --agent-import-path harbor_ext.routed_pi:RoutedPi -m "$MODEL" \
  --ak version=1.8.0 --ak max_turns="${MAX_TURNS:-80}" "${KW[@]}" \
  --agent-timeout-multiplier "${AGENT_TIMEOUT_X:-2.5}" --agent-setup-timeout-multiplier "${SETUP_TIMEOUT_X:-3}" \
  -o "jobs/$CONFIG" --job-name "$JOB" -n "${N_CONCURRENT:-2}" -y
