#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
if [[ -f bin/activate-hermit ]]; then source bin/activate-hermit; fi
export RADISH_DEMO="${STUDIO_DEMO:-true}"
export PORT="${STUDIO_PORT:-4181}"
(
  cd studio-control-plane
  npm start
) & control_plane=$!
cleanup() { kill "$control_plane" 2>/dev/null || true; }
trap cleanup EXIT INT TERM
exec just desktop
