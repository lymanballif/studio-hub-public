#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 user@hetzner-host <agent-name-or-pubkey-prefix>" >&2
  exit 2
}

target="${1:-}"
query="${2:-}"
[[ -n "$target" && -n "$query" ]] || usage

quoted_query=$(printf '%q' "$query")
lookup=$(ssh -o BatchMode=yes "$target" "python3 - $quoted_query" <<'PY'
import json, pathlib, sys
query = sys.argv[1].strip().lower()
rows = []
for path in pathlib.Path('/var/lib/studio-hub/agents/state').glob('*.json'):
    try:
        row = json.loads(path.read_text())
    except Exception:
        continue
    pubkey = row.get('pubkey', '')
    name = row.get('name', '')
    port = row.get('browse_port', '')
    if pubkey and port and (query in name.lower() or pubkey.lower().startswith(query)):
        rows.append((pubkey, name, str(port)))
if len(rows) != 1:
    print(f'ERROR: expected one matching agent, found {len(rows)}')
else:
    print('\t'.join(rows[0]))
PY
)

if [[ "$lookup" == ERROR:* ]]; then
  echo "$lookup" >&2
  echo "Use the exact agent name or enough of its pubkey to identify one agent." >&2
  exit 1
fi

IFS=$'\t' read -r pubkey name port <<<"$lookup"
container="studio-agent-${pubkey:0:24}"
echo "Agent: $name"
echo "Relay port: $port"

pair_output=$(ssh -o BatchMode=yes "$target" "sudo docker exec '$container' browse pair --wait-seconds 1" 2>&1 || true)
printf '%s\n' "$pair_output"
code=$(printf '%s\n' "$pair_output" | sed -n 's/.*Pairing code: \([A-Z0-9-][A-Z0-9-]*\).*/\1/p' | head -n 1)

cat <<EOF

Start this tunnel in another terminal:
  ssh -N -L $port:127.0.0.1:$port $target

In your browser's browse extension setup/options page, choose "Connect an agent on another computer" and enter:
  Relay address: 127.0.0.1:$port
  Pairing code:  ${code:-<copy the code above>}

The SSH tunnel carries the otherwise-unencrypted relay connection. Do not expose the Browse relay port publicly.
EOF
