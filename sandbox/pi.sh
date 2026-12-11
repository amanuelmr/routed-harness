#!/usr/bin/env bash
# Run Pi 1.8.0 in a throwaway container. Only ./work and ./pi-home are visible to it.
cd "$(dirname "$0")"
mkdir -p work pi-home
# drop empty KEY= lines so Pi does not see blank keys
grep -E '^[A-Z_]+=.+' keys.env > .keys.runtime 2>/dev/null || true
exec docker run -it --rm \
  --env-file .keys.runtime \
  -v "$PWD/work:/work" \
  -v "$PWD/pi-home:/home/dev/.pi" \
  trp2-pi:1.8.0 pi "$@"
