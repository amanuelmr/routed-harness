#!/usr/bin/env bash
# Run one configuration through Harbor on a list of task ids.
#   scripts/run_config.sh <A|B|Best|Best-score> <job-name> <task-id> [task-id ...]
# Keys are read from sandbox/keys.env on this machine and passed to the task container as
# environment variables. They are never written into the repository.
set -euo pipefail
cd "$(dirname "$0")/.."
CONFIG=$1; JOB=$2; shift 2
while IFS= read -r line; do export "$line"; done < <(grep -E '^[A-Z_0-9]+=.+' sandbox/keys.env)
case "$CONFIG" in
  A)          MODEL=nvidia/mistralai/mistral-large-4-1t-a52b;   KW=(--ak router_mode=observe) ;;
  B)          MODEL=nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b;KW=(--ak router_mode=observe) ;;
  Best)       MODEL=router/auto;                              KW=(--ak router_mode=route --ak router_engine=rules) ;;
  Best-score) MODEL=router/auto;                              KW=(--ak router_mode=route --ak router_engine=score) ;;
  *) echo "unknown config $CONFIG"; exit 2 ;;
esac
TASKS=(); for t in "$@"; do TASKS+=(-p "datasets/swe-rebench-leaderboard/$t"); done
PYTHONPATH="$PWD" exec .venv/bin/harbor run "${TASKS[@]}" \
  --agent-import-path harbor_ext.routed_pi:RoutedPi -m "$MODEL" \
  --ak version=1.8.0 --ak max_turns="${MAX_TURNS:-80}" "${KW[@]}" \
  -o "jobs/$CONFIG" --job-name "$JOB" -n "${N_CONCURRENT:-1}" -y
