#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
if [[ -d /opt/homebrew/bin && -w /opt/homebrew/bin ]]; then
  bindir=/opt/homebrew/bin
elif [[ -d /usr/local/bin && -w /usr/local/bin ]]; then
  bindir=/usr/local/bin
else
  bindir="$HOME/.local/bin"
fi
mkdir -p "$bindir"
cp "$root/deploy/hetzner/buzz-backend-hetzner" "$bindir/buzz-backend-hetzner"
chmod +x "$bindir/buzz-backend-hetzner"
if [[ "$bindir" == "$HOME/.local/bin" && "$OSTYPE" == darwin* ]]; then
  line='export PATH="$HOME/.local/bin:$PATH"'
  touch "$HOME/.zprofile"
  grep -Fqx "$line" "$HOME/.zprofile" 2>/dev/null || printf '\n# Studio Hub cloud-agent bridge\n%s\n' "$line" >> "$HOME/.zprofile"
fi
if [[ "${1:-}" == *@* ]]; then
  user="${1%@*}"; host="${1#*@}"
  mkdir -p "$HOME/.config/studio-hub"
  chmod 700 "$HOME/.config/studio-hub"
  if [[ ! "$user" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ || ! "$host" =~ ^[A-Za-z0-9.-]+$ ]]; then
    echo "Invalid SSH target; use user@host" >&2
    exit 1
  fi
  printf '{\n  "host": "%s",\n  "user": "%s"\n}\n' "$host" "$user" > "$HOME/.config/studio-hub/hetzner.json"
  chmod 600 "$HOME/.config/studio-hub/hetzner.json"
  echo "Installed buzz-backend-hetzner for $1"
else
  echo "Installed buzz-backend-hetzner"
  echo "Write {\"host\":\"SERVER\",\"user\":\"USER\"} to ~/.config/studio-hub/hetzner.json or rerun: $0 user@SERVER"
fi
