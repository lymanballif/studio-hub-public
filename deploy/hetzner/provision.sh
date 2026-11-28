#!/usr/bin/env bash
set -euo pipefail
usage() { echo "Usage: $0 user@hetzner-host" >&2; exit 2; }
target="${1:-}"; [[ -n "$target" && "$target" == *@* ]] || usage
root="$(cd "$(dirname "$0")/../.." && pwd)"
echo "Preparing Docker on $target"
ssh -o BatchMode=yes "$target" 'bash -s' <<'REMOTE'
set -euo pipefail
as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | as_root sh
fi
as_root mkdir -p /opt/studio-hub /var/lib/studio-hub/agents
as_root chmod 755 /opt/studio-hub
as_root chmod 700 /var/lib/studio-hub/agents
if [ "$(id -u)" -eq 0 ]; then
  as_root chown root:root /var/lib/studio-hub/agents
else
  as_root chown -R "$(id -u):$(id -g)" /var/lib/studio-hub/agents
  as_root usermod -aG docker "$(id -un)" 2>/dev/null || true
fi
REMOTE
if [[ ! -f "$root/deploy/hetzner/.env" ]]; then
  echo "Missing deploy/hetzner/.env. Copy .env.example first and set secrets." >&2
  exit 1
fi
echo "Copying Studio Hub"
rsync -az --delete \
  --exclude .git --exclude node_modules --exclude dist --exclude target --exclude .hermit \
  --exclude studio-control-plane/data --exclude studio-control-plane/node_modules \
  "$root/" "$target:/tmp/studio-hub-upload/"
ssh -o BatchMode=yes "$target" 'bash -s' <<'REMOTE'
set -euo pipefail
sudo rsync -a --delete /tmp/studio-hub-upload/ /opt/studio-hub/
rm -rf /tmp/studio-hub-upload
sudo chmod +x /opt/studio-hub/deploy/hetzner/buzz-backend-hetzner /opt/studio-hub/deploy/hetzner/remote-agent-deploy
sudo docker build -f /opt/studio-hub/deploy/hetzner/agent-image/Dockerfile -t studio-cloud-agent:local /opt/studio-hub/deploy/hetzner/agent-image
image_id=$(sudo docker image inspect --format '{{.Id}}' studio-cloud-agent:local)
printf '%s\n' "$image_id" | sudo tee /var/lib/studio-hub/agents/agent-image >/dev/null
sudo chown "$(id -u):$(id -g)" /var/lib/studio-hub/agents/agent-image
cd /opt/studio-hub/deploy/hetzner
probe_file=$(mktemp)
cat >"$probe_file" <<'PROBE'
services:
  probe:
    image: alpine
    environment:
      STUDIO_EDGE_NETWORK: ${STUDIO_EDGE_NETWORK:-}
PROBE
probe_config=$(sudo docker compose --env-file .env -f "$probe_file" config --format json 2>/dev/null || true)
rm -f "$probe_file"
edge_network=$(printf '%s' "$probe_config" | python3 -c 'import json,sys; data=json.load(sys.stdin); print(data["services"]["probe"]["environment"].get("STUDIO_EDGE_NETWORK") or "")' 2>/dev/null || true)
if [ -n "$edge_network" ]; then
  if ! sudo docker compose -f compose.yml -f compose.edge.yml config --quiet; then
    echo "STUDIO_EDGE_NETWORK is set, but the edge Compose configuration is invalid" >&2
    exit 1
  fi
  sudo cp compose.edge.yml compose.override.yml
elif grep -Eq '^[[:space:]]*(export[[:space:]]+)?STUDIO_EDGE_NETWORK[[:space:]]*=' .env; then
  echo "STUDIO_EDGE_NETWORK is empty or invalid; remove it for direct port publishing" >&2
  exit 1
else
  sudo rm -f compose.override.yml
fi
sudo docker compose up -d --build
REMOTE
echo "Deployed. Create the first owner account with:"
echo "  ssh $target 'cd /opt/studio-hub/deploy/hetzner && sudo docker compose exec control-plane npm run auth:bootstrap'"
echo "Then open the printed bootstrap link, create the owner account, and connect Studio in the desktop app."
echo "Cloud agents use OpenCode + OpenCode Browse. Put provider credentials in /var/lib/studio-hub/agents/shared.env on the server."
echo "After creating an agent, pair a browser with: deploy/hetzner/agent-browser.sh $target \"Agent Name\""
