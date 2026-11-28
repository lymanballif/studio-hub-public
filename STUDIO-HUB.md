# Studio Hub

Studio Hub is a Buzz desktop/web app with a permission-checked studio operating system built in. It keeps Buzz's messaging and agent-native interface, adds Studio as a first-class app surface, and connects both people and agents to the same audited control plane.

## What is included

- **Buzz foundation** — channels, direct messages, desktop shell, local agents, remote-agent model, design system, and plugin architecture.
- **Studio app surface** — Home, Work, Projects, Pipeline, Time, Finance, People, Agents, and Settings in Buzz's design system.
- **Studio control plane** — Express + SQLite WAL backend with 139 schema-described domain actions, optimistic concurrency, idempotency, sessions, Better Auth, invitations, agent tokens, durable agent workflows, inline chat, CRM, delivery, time, finance, people, operations, and audit state.
- **Agent tools inside Buzz** — agents can read authoritative studio state and schema, validate/execute exact commands, and inspect or start durable workflow runs without inventing data.
- **Hetzner cloud path** — Docker Compose deployment for the Buzz relay and control plane, plus a Buzz remote-agent provider that launches isolated content-pinned OpenCode + Browse agent containers over SSH.

## Run on macOS

```sh
git clone https://github.com/lymanballif/studio-hub-public.git
cd studio-hub-public
pnpm studio:setup
pnpm studio
```

Open the local URL Vite prints. In the Studio page, choose a sample persona (for example Maya) when using the default sample control plane.

For the native desktop app:

```sh
pnpm studio:desktop
```

The first desktop build can take a long time because Rust/Tauri compiles native dependencies. `STUDIO_DEMO=false` switches the control plane from sample data to the private database; a private deployment needs the bootstrap flow below.

## Private studio server on Hetzner

1. Create a Hetzner server with Ubuntu 24.04, SSH access, and enough memory for containers (4 GB minimum recommended). Use root SSH or an SSH user with passwordless sudo; the provisioner installs Docker and writes `/opt` and `/var/lib`.
2. Copy and edit deployment settings:

   ```sh
   cp deploy/hetzner/.env.example deploy/hetzner/.env
   ```

   Generate strong random values for passwords and `STUDIO_AUTH_SECRET`. Set `STUDIO_BASE_URL` and `RELAY_URL` to the exact HTTPS/WSS origins people will use. The checked-in defaults close the relay to members and enable owner-attested hosted agents.

   To use an existing external reverse proxy network instead of publishing ports on the host, create that Docker network first and set `STUDIO_EDGE_NETWORK` to its name. The provisioner then installs `compose.edge.yml` as the Compose override; leave it unset for direct port publishing.
3. Provision and start the server:

   ```sh
   deploy/hetzner/provision.sh user@SERVER_IP
   ```

   This installs Docker when needed, copies the deployment, builds the control-plane image, and starts the control plane, Buzz relay, Postgres, Redis, and object storage. Point HTTPS reverse-proxy routes at container names `control-plane:4181` and `relay:3000` when using the external-edge mode, or at the published host ports in direct mode.
4. Create the first owner account:

   ```sh
   ssh user@SERVER_IP 'cd /opt/studio-hub/deploy/hetzner && sudo docker compose exec control-plane npm run auth:bootstrap'
   ```

   Open the printed bootstrap URL, create the owner account, then invite people from Studio access controls.
5. Connect the app: in Studio → Connect, enter the server endpoint and the person's email/password. The app exchanges those credentials for a scoped agent token and stores that token locally. Passwords are not saved by the Studio plugin.

## Cloud agents

Studio registers a **Studio cloud** hosted-agent type in Buzz. It uses the local `buzz-backend-hetzner` bridge, which forwards lifecycle operations over SSH; the Hetzner server generates and holds each agent key, publishes the agent profile, and runs one content-pinned OpenCode container per agent.

Install the bridge after provisioning, passing the same SSH target:

```sh
deploy/hetzner/install-provider.sh user@SERVER_IP
```

Restart Buzz, then open **Agents → New agent → Studio cloud**. The provider reads the non-secret host/user pair from `~/.config/studio-hub/hetzner.json`; `STUDIO_HETZNER_HOST` and `STUDIO_HETZNER_USER` also work. Agent private keys are generated on the server and never enter the desktop config or the git repository.

The Studio page in native Buzz can also authenticate with the user's Buzz identity instead of a pasted token when `STUDIO_NOSTR_ACTORS` maps that identity pubkey to their studio person email, for example `64hexpubkey:owner@example.com`. Buzz signs each control-plane request locally; private keys never leave the desktop.

Cloud agents run **OpenCode 2.4.2 in ACP mode** with **OpenCode Browse 0.1.5** in the same content-pinned container image. The server builds that image during provisioning from digest-pinned Buzz Sprig and OpenCode bases, then records the local image ID in `/var/lib/studio-hub/agents/agent-image`.

Before creating agents, put model-provider settings and credentials in `/var/lib/studio-hub/agents/shared.env` on the server, mode `0600`. The image default is OpenRouter's Meta Muse Ember:

```sh
OPENCODE_MODEL=openrouter/meta/muse-ember
OPENROUTER_API_KEY=replace-me
```

Another provider works the same way; for example `OPENCODE_MODEL=anthropic/claude-sonnet-5-5` with `ANTHROPIC_API_KEY`, or `OPENCODE_MODEL=openai/gpt-5` with `OPENAI_API_KEY`.

`OPENCODE_MODEL` is optional; omit it to use the image default. If that provider has no credential, OpenCode falls back to an available free model so the agent can still start, but production work should use a paid/provider-backed model. Every cloud agent receives that shared environment, except Buzz-owned identity and lifecycle variables. OpenCode runs with autonomous tool approval inside the disposable container. Instructions edited in Buzz are stored on the server and applied by restarting that agent's container. Deleting the agent in Buzz removes its container, environment file, key record, Browse pairing state, and provider state.

### Connect a real browser to a cloud agent

OpenCode Browse uses your real browser, logins and extensions through the browse Chromium extension. The relay is never exposed publicly: each agent container publishes its relay only on the Hetzner host loopback, and the browser reaches it through an encrypted SSH tunnel.

1. Install the browse extension in Chrome, Edge, Brave, Arc, Helium, Vivaldi, Opera or Chromium.
2. Create/start the cloud agent in Buzz.
3. From the Studio Hub checkout on your Mac, generate a pairing code and exact connection values:

   ```sh
   deploy/hetzner/agent-browser.sh user@SERVER_IP "Agent Name"
   ```

4. In another terminal, start the tunnel printed by that script:

   ```sh
   ssh -N -L PORT:127.0.0.1:PORT user@SERVER_IP
   ```

5. In the extension setup page choose **Connect an agent on another computer**, enter `127.0.0.1:PORT` as the relay address and the one-time pairing code, then connect. Codes expire after ten minutes; rerun the script for a fresh one.

The SSH tunnel is required because Browse's remote link is not encrypted by Browse itself. Do not publish the Browse port on the open internet; use SSH, Tailscale or WireGuard. Pairing state persists in that agent's server-side Browse state directory.

The implementation preserves the core remote-agent invariants that matter on a small server: identity fail-closed, no secrets in provider configuration, content-pinned images, one live container per agent key, no automatic restart after intentional exit, and relay presence as the liveness signal. The server-side helper is deliberately small and auditable in `deploy/hetzner/remote-agent-deploy`.

## Local control-plane commands

```sh
pnpm studio:control-plane:demo     # sample studio API on port 4181
pnpm studio:control-plane          # private local studio API
npm --prefix studio-control-plane run typecheck
npm --prefix studio-control-plane test
```

For the private local database, bootstrap once:

```sh
cd studio-control-plane
npm run auth:bootstrap
```

## Security model

- Browser passwords are used only to create scoped agent tokens through `/api/auth/agent-token`.
- Agent tokens are opaque, revocable, expiring credentials with read/write scope.
- The token is never accepted for account administration routes.
- Studio commands are validated again on the server; the UI never becomes the authority.
- Finance and contractor visibility are projected per actor before state leaves the control plane.
- Writes use `expectedRevision` and idempotency keys and commit state/audit together.
- Hetzner agent keys and owner attestations travel over SSH; server-side key/state files are mode `0600`, and secrets are never placed in provider config or committed to the repository.

## Current product boundary

The initial Studio surface prioritizes operating visibility and core actions: board movement, assignment capture, pipeline movement, live time, financial/people/project visibility, and durable agent runs. The control plane already exposes the broader Helm-derived command catalog; subsequent UI iterations can expose the remaining 130+ commands through richer Buzz-native panels and dialogs without changing the security or data architecture.
