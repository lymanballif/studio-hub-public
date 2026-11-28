#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
export RADISH_DEMO="${STUDIO_DEMO:-true}"
export PORT="${STUDIO_PORT:-4181}"
cd "$root"
echo "Starting studio control plane on http://127.0.0.1:$PORT (demo=$RADISH_DEMO)"
(
  cd studio-control-plane
  npm start
) & control_plane=$!
cleanup() { kill "$control_plane" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
echo "Starting Buzz Studio app"
exec pnpm exec vite --force --host 127.0.0.1
