# Connect an agent to Helm

Helm agents use the same studio permissions, domain validation, revision checks, and audit history as the web app. Start here: http://127.0.0.1:4181/agents/README.md.

## Install a pinned CLI

<!-- CLI-INSTALL:START -->
CLI **1.0.0**, API contract **1**, Node **22.16.0+**. The download below is immutable. Verify its hash before running it.

```sh
curl -fsS http://127.0.0.1:4181/cli/releases/8b0db439c37b8aa0050b638dedbb9efbe0305383608cd80818562a7afe34dd19/helm.mjs -o helm.mjs
printf '%s  helm.mjs\n' '8b0db439c37b8aa0050b638dedbb9efbe0305383608cd80818562a7afe34dd19' | shasum -a 256 -c -
node helm.mjs --version
```

SHA-256: `8b0db439c37b8aa0050b638dedbb9efbe0305383608cd80818562a7afe34dd19`. Linux may use `sha256sum -c -` in place of `shasum -a 256 -c -`.
<!-- CLI-INSTALL:END -->

The CLI has no npm dependencies. `/cli/release.json` describes the current release. `/cli/helm.mjs` remains a moving compatibility download; use the pinned download above for reproducible installations. Keep the reviewed URL and hash together when updating.

## Pair without copying a token

Run this in an agent runtime with a private writable filesystem:

```sh
node helm.mjs login --pair --name "Editorial research agent"
```

For delegated changes, explicitly request write access:

```sh
node helm.mjs login --pair --name "Project delivery agent" --scope write --expires-in-days 30
```

The CLI prints a short code and a Settings URL. Keep it running. Sign in to Helm at that URL, open **Settings > Agent access > Pair agent**, enter the code, and review the name, requested access, and lifetime. Confirm that the code matches the request you started, then approve or decline. You can reduce access or shorten the lifetime before approval.

The code expires after ten minutes and can be approved and redeemed only once. The CLI exchanges a separate private credential directly with Helm and stores the resulting token with private filesystem permissions. Neither credential is printed. A code or Settings URL is safe to pass in chat; a token or private exchange credential is not. The short code cannot retrieve a token by itself. This is Helm pairing v1, not a general OAuth authorization server.

If the CLI is interrupted or loses the redemption response, start a new pairing. Check Settings and revoke any unused connection with the previous name. Pairing requires private local storage; it does not make a runtime without private storage suitable for holding a credential.

## Existing tokens and CI

You can still create a named token in **Settings > Agent access** and paste it into the CLI's hidden terminal prompt with `node helm.mjs login`. Noninteractive login reads stdin; `login --token-file PATH` reads an existing private file with mode `0600`. Never put a token in a command argument, prompt, transcript, or checked-in file.

For CI, inject `HELM_TOKEN` through the runtime's secret store. It overrides saved credentials and is not persisted. Remove it from the process environment before starting pairing so it cannot override the new connection. Use a separate connection for each agent. `HELM_CONFIG_DIR` selects a private configuration directory without symbolic links. Saved credentials require Unix ownership and permissions; Windows agents can use a secret-store environment token.

`--url ORIGIN` selects an exact HTTPS origin; development also permits loopback HTTP. Saved credentials are bound to their origin, and the CLI rejects redirects. Do not forward a token to a new origin during migration; connect to the intended origin again.

## Verify the connection and write validation

```sh
node helm.mjs status
node helm.mjs whoami
node helm.mjs schema
node helm.mjs check
```

`status` shows the actual connection name, scope, expiry, remaining days, and a warning within ten days of expiry. Read-only connections can inspect permitted data but `check` requires write access.

`check` reads the current revision, then submits `agent.ping` with an empty payload to `/api/actions/validate`. It verifies the real authentication, write-scope, envelope, transaction-time account, and revision checks. The validation creates no records, audit entries, receipts, revision changes, or token metadata updates. The preceding metadata read can update the connection's last-used timestamp. Supply `check --expected-revision CURRENT_REVISION` to skip that read.

`agent.ping` is accepted only by validation. It cannot be saved through `/api/actions`. It proves write validation, not a database commit or permission to perform every domain action. Validate an intended action separately before submitting it.

## Discover, preview, and save

```sh
node helm.mjs state
node helm.mjs list projects
node helm.mjs get assignments ASSIGNMENT_ID
node helm.mjs work board --project PROJECT_ID
node helm.mjs schema assignment.move
node helm.mjs schema finance.plan.save
```

Use IDs from permitted state or list responses. `schema ACTION` is the payload reference: input JSON Schema is generated from the command-owned validator, alongside examples and workflow notes. Server validation also enforces refinements, current permissions, ownership, and relationships. Examples contain placeholders; do not submit them unchanged. The catalog documents actions, not a guarantee that your account may execute them.

Save the intended payload in a JSON file, then use the current numeric revision from `state`:

```sh
node helm.mjs action assignment.move --input move.json --expected-revision CURRENT_REVISION --dry-run
node helm.mjs action assignment.move --input move.json --expected-revision CURRENT_REVISION --idempotency-key YOUR_UNIQUE_REQUEST_KEY
```

`move.json` could contain `{"id":"ASSIGNMENT_ID","status":"In progress"}` after replacing the ID with a permitted record. `--input` accepts a filename or `-` for stdin, not inline JSON. Dry runs return `valid: true` and provisional results without persistence. They do not reserve the revision, and provisional IDs cannot be used as saved records.

Use one idempotency key of 8–200 characters for each intended write. If the response is lost, retry the identical request with its original key. A changed payload with the same key is rejected. On a revision conflict, reread and reconcile before explicitly submitting a new request; never blindly replace the revision. The CLI does not automatically retry writes.

For work, submit an actual artifact through `assignment.submit` and let the appointed reviewer use `assignment.review`. A board move cannot invent approval. Financial actions record planning or external evidence; they do not move money or establish client authorization. Read each action's schema and notes for field and permission rules, including replacement behavior. The catalog is the single payload reference for finance, proposals, timers, personal details, and editorial workflows.

## Inline threads

Inline is Helm's numbered thread workspace. Agents can read permitted threads and post messages without leaving the terminal. Threads are addressed by numeric `chatId` or by their displayed `threadNumber` (`#2`, or plain `2` when no chat has that id).

```sh
node helm.mjs inline threads
node helm.mjs inline threads --project PROJECT_ID --limit 20
node helm.mjs inline read 2 --limit 50
node helm.mjs inline send 2 --text "Checked the blockers. Two assignments are waiting on client feedback." --idempotency-key bower-blockers-001
```

`inline threads` prints permitted threads ordered by most recent activity, with `chatId`, `threadNumber`, title, linked project, unread count and attention state. `inline read` prints the thread, its recent messages and whether older messages remain. Messages carry the server's complete plain-text `text`; structural `blocks` are included when present.

`inline send` needs a write-scoped connection. A read-only connection can list and read threads but the server rejects `message.send` with `AGENT_WRITE_REQUIRED`. Use `--reply-to MSG_ID` to reply to a specific message. The server stamps the connection's name as "Sent via …"; agents post as themselves and must not impersonate a person.

`--blocks-file FILE` supplies structural Inline blocks from a JSON file no larger than 256 KiB. It contains either `{"text":"plain fallback","blocks":[...]}` or a bare array of blocks. `--text` wins when both are present:

```json
{
  "text": "Build passed. One file changed.",
  "blocks": [
    { "type": "paragraph", "text": { "offset": 0, "length": 13 } },
    { "type": "diff", "path": { "offset": 14, "length": 17 }, "change": "modified", "additions": 3, "deletions": 1 }
  ]
}
```

Text ranges are UTF-16 `{offset,length}` slices of the message `text`; the full document must validate before it is stored. Use one stable `--idempotency-key` of 8–200 characters per logical message. If a send response is lost, retry the identical request with the same key; the server returns the original message and `replayed: true`. A changed body with the same key is rejected.

## HTTP and recovery

Ordinary CLI output is JSON on stdout; failures are JSON on stderr with a nonzero exit code. Pairing emits a public pending record followed by a saved-connection record. `--timeout-ms N` changes the timeout for each request.

| Method and path | Purpose |
| --- | --- |
| `POST /api/agent/pairing/start` | Start pairing with name, scope, and expiresInDays; keep returned deviceCode private |
| `POST /api/agent/pairing/token` | Poll with deviceCode no more often than the returned interval; never log the response token |
| `GET /api/session` | Identity and connection metadata |
| `GET /api/state` | Permitted records and revision |
| `GET /api/studio-data/status` | Permitted counts and revision, used by `check` |
| `GET /api/agent/schema` | Domain and validation action contracts |
| `GET /api/studio-data/export` | Permitted export without credentials |
| `POST /api/actions/validate` | Validate `{action,payload,expectedRevision}` without persistence |
| `POST /api/actions` | Save the same envelope with an idempotencyKey |

Use `Authorization: Bearer YOUR_TOKEN` for authenticated endpoints and JSON for POST bodies. The public pairing exchange does not use a bearer token; approval endpoints require a browser session. Bearer and public pairing requests can omit Origin; an explicitly wrong Origin is rejected. Browser cookie requests retain same-origin checks.

Errors retain a human-readable `error` string and include stable `code` and `recovery` fields for connection failures. The CLI preserves these fields.

| Code | Recovery |
| --- | --- |
| `AUTH_REQUIRED` | Connect or sign in |
| `AGENT_TOKEN_INVALID` | Check the intended origin and connect again |
| `AGENT_TOKEN_EXPIRED` / `AGENT_TOKEN_REVOKED` | Ask the owner to approve a new connection |
| `AGENT_ACCESS_INACTIVE` | Ask a Partner to review account access |
| `ORIGIN_NOT_PERMITTED` | Use the exact server origin; omit Origin for CLI requests |
| `AGENT_WRITE_REQUIRED` | Request an explicitly approved write connection |
| `PAIRING_UNAVAILABLE` / `PAIRING_EXPIRED` | Start a new pairing |
| `PAIRING_DENIED` | Stop; the owner declined |
| `REVISION_CONFLICT` | Reread and reconcile the intended change |
| `ENDPOINT_DEPRECATED` | Follow the returned documentation path |

HTTP 401 means authentication failure; 403 denied access; 404 unavailable records; 409 conflict; 410 retired integration. Some endpoints, including pairing, can return 429 when rate limited; ordinary actions do not currently have a general rate limit. Pairing polling can return `status: pending` or `status: slow_down`; honor the polling interval and Retry-After. Other malformed inputs return 400 or 422.

Revoke a connection in Settings to stop it immediately. Expiry, password reset/change, deactivation, and backup restoration also invalidate access; reactivation does not revive old credentials. Pending approvals are cleared on account credential reset and backup restoration. `logout` removes only the locally saved credential, not the server token or an injected environment token.

## Migration notes

- CLI 1.0.0 adds pairing, a record-free write-validation check, real connection names, expiry warnings, structured connection errors, generated input schemas, and pinned downloads.
- The supported integration is the API documented above. Retired compatibility paths under `/api/tools`, `/api/vault`, and `/vault` return HTTP 410 with `ENDPOINT_DEPRECATED` and this guide's path, including without authentication. Reconnect through the current CLI instead of retrying old credentials.
- Maintainers: `npm run cli:sync` prepares the download and release manifest; `npm run agents:sync` updates the pinned instructions and hosted guide. `npm run cli:check` and `npm run agents:check` fail when these artifacts drift.

## Time tracking commands

Use `helm action timer.start`, `timer.stop`, `timer.switch`, `time.create`, `time.update`, `time.delete`, `time.sheet.set`, `time.restore`, `timer.restore`, `time.reminders.update` and `time.favorite.toggle` with their documented JSON payloads; use `helm schema` to inspect the current catalog. Write-scoped agent tokens can change only their owner's time. Timer discard and time deletion are destructive; inspect the target before acting. Bulk operations, time imports, rate settings, week approval, return and inactive-week finalization require a signed-in browser session. A manager must ask another reviewer to approve or return their own week, except that the sole active Partner may do so with a recorded reason.

Time commands default to the studio timezone; when providing manual `intervalStart`, `intervalEnd` and `intervalTimezone`, the interval timezone must match the studio timezone. Manual intervals reject overlaps unless an internal user explicitly reviews `allowOverlap: true` with an `overlapReason`; stored hours stay exact. `timer.update` can correct `startedAt` within the past 24 hours while retaining the rate snapshot. `time.restore` and `timer.restore` recover captured deletions/discards within 24 hours, subject to current access and lock checks. Use `GET /api/time/export` for a permitted time CSV; `helm export` exports the permitted workspace, not the time CSV.

`time.update` on any overnight member identifies the complete split group. Omitted date/hours preserve its full timing; supplied date/hours describe the group. `time.delete` defaults to the whole group, and one `time.restore` restores the deleted group. Rate-map patches merge by key; an explicit null deletes one key.

An internal reviewer may deliberately post an overlapping capture with `time.pending.reconcile {id, reason, allowOverlap:true}`. The required reason and override remain in its edit history. This does not bypass locked weeks, invalid intervals or daily limits, and contractors cannot use the exception. Without the flag, overlaps remain held.

From a signed-in browser session, preview Toggl batches through `/api/time/import/preview`; agent tokens cannot access this route or commit imports. Submit its `previewToken` alone as the `time.import.batch` payload against the returned revision. Large previews are committed in chunks: follow each receipt's `nextPreviewToken` and revision until `remainingRows` is zero, using a fresh idempotency key for each chunk and the same key when retrying that chunk. `/api/time/import/commit` accepts `{previewToken, expectedRevision, idempotencyKey}` and returns a compact receipt without a workspace snapshot. An unrelated workspace change requires another source preview; previously imported rows remain saved and are recognized on re-import. Tokens expire after 15 minutes. Raw large batches require the reviewed-token path.


## Typed ontology reads

`GET /api/ontology` discovers the currently permitted object types, properties, inverse links and executable query/function input schemas. `POST /api/objects/query` supports typed field selection, filters, ordering, one-hop links and bounded cursor pagination. `POST /api/functions/project.context` accepts `{"projectId":"REPLACE_WITH_PERMITTED_PROJECT_ID","limit":20}` and returns connected project facts, evidence and explicit completeness limits.

These POST endpoints are reads and accept read-only agent tokens. They do not grant write or write-validation access. Use the same Bearer authentication as existing requests. Query results carry the workspace revision and ontology version; repeat the same query with its returned `nextCursor`, or restart after a stale cursor response. Fields unavailable to the current actor cannot be selected, filtered or sorted.

The initial types are Project, Deliverable, Assignment, StudioPerson, TimeOffRequest, AgreementCoverage, Review and Source, subject to current permissions. The CLI's `schema` discovery includes the new routes; these endpoints currently use direct HTTP rather than dedicated CLI query subcommands. Existing CLI commands remain compatible.


## Prepared changes through the API

The CLI's schema catalog also advertises versioned action metadata and a bounded prepared-change API. These routes currently use direct HTTP; no new CLI batch subcommand is required. `GET /api/ontology` marks the six supported work/planning commands and their exact prepared payload schemas. Metadata is not authorization.

1. Read the permitted records and current workspace revision.
2. POST `{expectedRevision,summary,steps}` to `/api/change-sets/prepare`. Each step has a unique `key`, `action` and strict `payload`. Refer to an earlier created identity with `{"$ref":"earlierKey.result.id"}` in an identity field.
3. Review the saved plan's exact effects. Inspect it with `GET /api/change-sets/:id` if necessary.
4. POST `{id,digest,idempotencyKey}` to `/api/change-sets/commit`. Preserve the same key on retries; do not substitute payloads or revisions.

All three routes require current authority and the same preparing account principal or exact write-token identity. A read-only token cannot inspect or prepare a plan. Prepared plans expire after 15 minutes and use a global workspace revision plus state fingerprint. Stale data, changed authority, mismatched content or changed evidence requires fresh preparation and review. Local changes and their receipts/audits/notification intents commit atomically; external writes are excluded.

On a disconnected commit response, inspect the saved plan and recover with the original request. `applied` with a receipt establishes completion; a timeout does not establish rollback. A semantic `unchanged` result retains receipts without changing the business revision. See [ontology and prepared changes](ONTOLOGY.md#prepare-coordinated-work-changes) for a complete two-step example, field restrictions, timestamp meaning and limits.

## Scoped durable workflows

Settings → Agent workflows issues explicit grants for `project-risk`, `intake-prepare`, optionally `apply-prepared`, explicitly enabled `project-agent` analysis, and `project-plan-agent` tool-based preparation, limited to named projects/actions, expiry and shared run/step budgets. Root grants require the signed-in browser account. The one-time `helmd_` credential is separate from the CLI's ordinary `helm_` connection and works only on permitted `/api/agent-runs` routes. It cannot access general state, ordinary queries/actions or root-grant management.

Use direct HTTP for this slice; no new CLI workflow subcommands are provided. Discover schemas with `GET /api/agent-runs/workflows`, enqueue `{grantId,workflow,input,requestKey}` at `POST /api/agent-runs`, and inspect `GET /api/agent-runs/:id`. Keep the request key after an uncertain response. Project-risk runs expose fresh operational context at `/:id/context`; intake stops at review and exposes a restricted plan at `/:id/plan`. Exact application requires the explicit workflow/action grant and saved plan ID/digest.

Children stay within their parent's scope and share all ancestor budgets. Revocation, expiry, account binding, current domain permission and restore epochs are checked on every use. Optional `project-agent` analysis requires explicit provider/model authority and consumes shared provider allowances. Tool-using `project-plan-agent` version 2 runs can search and page through all permitted project assignments/deliverables and prepare up to 20 changes within explicitly requested limits. Existing version 1 runs retain their original contract. Both versions end at a saved review plan. Only the signed-in owner can approve it through `POST /api/agent-runs/:id/approve`; both token types and `apply-prepared` are refused for these plans. See [tool scope and review](AGENT-TOOLS.md). Already dispatched uncertain requests are never automatically resent; no external-service mutations or recurrence are added. See [durable workflow API and recovery](AGENT-RUNS.md) for examples, credential handling, cancellation and restoration.

For durable specialist coordination and linked delivery preparation, see [Coordinated agents and delivery preparation](AGENT-COORDINATION.md). These workflows use existing scoped grants and signed-in human review. The CLI gains no root-grant or approval authority.
