#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"
if [[ -f bin/activate-hermit ]]; then source bin/activate-hermit; fi
pnpm install
(cd studio-control-plane && npm install)
if command -v rustup >/dev/null 2>&1; then rustup toolchain install || true; fi
if command -v just >/dev/null 2>&1; then just hooks || true; fi
printf '\nStudio Hub is ready. Run one of:\n'
printf '  pnpm studio          # Buzz web app + sample studio control plane\n'
printf '  pnpm studio:desktop  # Buzz desktop + sample studio control plane\n'
printf '\nFor Hetzner cloud agents:\n'
printf '  cp deploy/hetzner/.env.example deploy/hetzner/.env\n'
printf '  edit deploy/hetzner/.env, then deploy/hetzner/provision.sh user@SERVER\n'
printf '  deploy/hetzner/install-provider.sh user@SERVER\n'
