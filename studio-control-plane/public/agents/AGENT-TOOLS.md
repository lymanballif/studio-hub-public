# Tool-using project agents

`project-plan-agent` lets an external model search work across one delegated project, inspect matching records, discover permitted actions and prepare concrete studio changes for review. It extends the existing durable-run and scoped-delegation system. Nothing is applied until the signed-in grant owner reviews and approves the exact saved plan in **Settings → Agent workflows**.

The existing `project-agent` remains analysis-only. Existing grants do not acquire this new workflow. Provider execution remains disabled by default; use the explicit server configuration in [AGENT-PROVIDERS.md](AGENT-PROVIDERS.md). Model endpoints must support tools and the configured privacy/routing requirements. No live-provider quality or production configuration is established by the synthetic tests.

## Authority and limits

Create a browser-owned grant containing `project-plan-agent`, at least one permitted prepared action, the project IDs and an explicit `providerPolicy`. The six supported actions are `project.update`, `deliverable.create`, `deliverable.update`, `assignment.create`, `assignment.update` and `assignment.move`. Their existing field and role restrictions still apply. Include only the actions needed for the task. No `apply-prepared` permission is needed to prepare or review a planning run.

Children can narrow this authority using the existing delegation endpoint. They share all ancestor run, step and provider budgets; they cannot add models, projects, actions or workflows. Current account binding, actor permissions, expiry, revocation and restore epoch are checked at every boundary. One run stays within one selected project even when its grant permits several projects.

Enqueue with a browser session or its dedicated `helmd_` credential:

```http
POST /api/agent-runs
Content-Type: application/json
```

```json
{
  "grantId": "GRANT_UUID",
  "workflow": "project-plan-agent",
  "requestKey": "project-review-plan-001",
  "input": {
    "projectId": "PROJECT_ID",
    "task": "Inspect the current assignments and prepare the requested review-date changes for my approval.",
    "model": "vendor/model",
    "maxOutputTokens": 2000,
    "maxTurns": 4,
    "maxToolCalls": 8,
    "maxPlanSteps": 6
  }
}
```

Replace placeholders with actual permitted identities and an exact configured model. The task is required, up to 2,000 characters. Defaults are shown above. Version 2 limits are 1–12 turns, 1–12 tool calls, 1–20 prepared steps and 1–4,000 requested output tokens per turn. Defaults remain 4 turns, 8 tool allowances, 6 prepared steps and 2,000 output tokens. The transport accepts at most one tool call per turn, so actual tool calls cannot exceed the smaller turn/tool allowance. Enqueue reserves the sum of the three work limits: 18 steps by default, up to 44 when all maxima are explicitly requested. The grant and every ancestor must have enough remaining allowance; increasing a run limit does not increase the grant. Identical request-key retries return the existing run without another reservation.

Each turn separately reserves one provider call, the entire serialized request size (including accumulated tool results), and the full requested output allowance across all ancestors. These are cumulative authorization limits, not actual token consumption or a dollar budget. A grant intended to allow four turns must have enough remaining provider allowance for four complete requests. Reservations are never refunded after dispatch.

## Closed tool surface

| Tool | Accepted input | Result |
| --- | --- | --- |
| `project_context` | `{}` | Bounded operational context for the fixed run project |
| `search_project_records` | Assignment/Deliverable type, query, filters, page size and continuation | Search all permitted matching work in the fixed project; return a bounded page |
| `read_records` | `type: Assignment or Deliverable`, 1–10 exact IDs | Closed operational records within that project |
| `describe_actions` | 1–6 allowed action names | Canonical input contracts and existing authority requirements |
| `prepare_changes` | Summary and 1–20 supported steps within the requested plan limit | Terminal, saved review plan; no studio changes |

Search scans the full permitted assignment or deliverable collection for the selected project, rather than only the initial context excerpt. Text search matches IDs, public references and permission-projected operational titles using case-insensitive NFKC normalization and whitespace folding. Unreviewed/private authored names retain the existing generic operational labels and are not indexed behind the projection. Counts describe only this permitted matching set. Descriptions, comments, source documents and financial records are not searched.

Use the following model tool arguments to enumerate matching assignments; all keys are required and null means no filter or no continuation:

```json
{
  "type": "Assignment",
  "query": "",
  "filters": {
    "status": null,
    "makerId": null,
    "reviewerId": null,
    "deliverableId": null,
    "dueFrom": null,
    "dueThrough": null
  },
  "pageSize": 20,
  "cursor": null
}
```

`query` is at most 200 characters, `pageSize` is 1–20, dates are inclusive ISO calendar dates, and status must belong to the selected record type. Deliverable queries require null maker/reviewer/deliverable filters. An empty query lists all matching work. Responses include compact record references, title/reference excerpts, status, due date, `totalMatched`, `returned`, `hasMore`, `nextCursor` and explicit coverage. Truncation flags identify shortened display text. Use `read_records` for full operational details before planning fields that are not in a summary.

Follow `nextCursor` with the same normalized query, filters and page size. Continuations are signed and bound to the durable run, owner permissions, project, studio revision/date/timezone and projected records. They cannot be forged, transferred to another run or used to enlarge scope. They survive a worker restart with their original completed checkpoint. `matchingQueryExhausted` means there is no next page for this query; it does not establish a full project audit or prove every earlier page was inspected.

Search summaries have a 24,000-byte page budget and may return fewer than the requested page size. The existing 48,000-byte transcript and 64,000-byte complete planning request limits remain. Version 2 starts with a five-item context excerpt to leave room for targeted search and detailed reads. Long records, many pages or action metadata can exhaust context before the turn limit; the run stops with `AGENT_PLANNING_LIMIT_REACHED` before sending another request. Use narrower filters in a fresh explicitly requested run. Search reach covers the permitted project, but one run is not an unlimited export.

Model arguments cannot choose an actor, grant, revision, provider, project scope, arbitrary URL or execution principal. Read results exclude financial fields and use the existing permission projections. Scope checks run before domain simulation; hidden and missing targets receive the same denial. Task and permitted record text are still transmitted to the configured external model. Authored text is data, not authority.

Preparation uses the existing exact change-set mechanism: domain validation, ordered before/after effects, backward references to newly created records, saved IDs, content digest, global revision guard and 15-minute expiry. The model does not receive the resulting plan contents or another turn after preparation. It cannot apply individual steps or invoke an ordinary commit through this tool surface.

Tool definitions and response validation follow OpenRouter's [tool-calling protocol](https://openrouter.ai/docs/guides/features/tool-calling). The four read/search tools request strict schemas. `prepare_changes` uses `strict: false` because canonical studio updates distinguish omitted fields from explicit nulls; strict server-side Zod and domain validation enforce those exact contracts. Unsupported models or malformed, parallel, truncated, refused or repeated tool calls fail closed.

## Review and apply

Inspect `GET /api/agent-runs/:id`. A prepared run stops at `waiting-review`; its `toolProgress` reports bounded turn/tool counts. Fetch `GET /api/agent-runs/:id/plan` to inspect the saved plan. Browser owners receive the authorized review; delegated callers retain the existing restricted projection. Public events expose generic progress, never private prompts or tool transcripts.

The owner opens the full ordered review in Settings and applies it using:

```http
POST /api/agent-runs/RUN_UUID/approve
Content-Type: application/json
```

```json
{
  "planId": "EXACT_SAVED_PLAN_UUID",
  "digest": "EXACT_SAVED_DIGEST",
  "idempotencyKey": "STABLE_REVIEW_RETRY_KEY"
}
```

This route requires the current signed-in browser cookie and normal origin validation. Both ordinary API tokens and dedicated delegation tokens are refused. Chat tools cannot call it. Its response is the updated run detail; clients refresh workspace state separately.

The plan's `requiresHumanReview` flag is included in its digest. Generic prepared commits and `apply-prepared` runs cannot bypass it, even if the grant includes application authority. Approval rechecks the same owner, grant, action/project scope and domain permissions. The exact changes, receipts, audit entries and originating run completion commit atomically. Repeating the same successful approval key returns the same receipt; changing the key is a conflict. Stale, expired, revoked or cancelled plans cannot be applied. A successful retry still requires current grant authority.

## Recovery and data retention

Each turn is recorded before network I/O. The response, scoped tool result and run checkpoint are committed together. A restart can continue after a completed read turn without repeating that request or tool. An unfinished dispatch becomes `uncertain` and is never resent automatically or through the retry route. Cancellation cannot unsend a request already received by the provider.

Context is pinned to the enqueue revision, actor permissions, studio date and timezone. A local date rollover, timezone change or any studio revision change, including unrelated work, stops further model/tool execution; start a fresh planning request when the work is still wanted. Late results after cancellation, revoked access, restore, changed context or lost lease are retained privately and cannot execute tools. Restore rotates the epoch, revokes grants, invalidates previews and preserves unresolved dispatches as uncertain.

The private SQLite turn ledger retains serialized requests and responses for recovery evidence; it contains operational context and model-generated text. Public API responses omit these bodies. This phase adds no automatic reconciliation, financial mutations, external communications, recurrence, general-purpose code execution or arbitrary connector tools.

## Workflow compatibility

New requests use `project-plan-agent` version 2. Existing scoped grants can use the new search tool within their already permitted projects/actions/provider budgets; no new project, action or model authority is added. The default limits are unchanged, and larger bounds require explicit input and remaining grant allowance.

Persisted version 1 runs keep their original four tools, 4-turn/8-tool/6-step maxima and exact definition digest. Queued work, completed read checkpoints, saved human-review plans and enqueue/approval retries retain that version through upgrades. Version 1 cannot acquire search or larger limits through a changed request. Other workflows retain their original definitions.

## Verification

Synthetic provider, executor, engine, HTTP and browser suites exercise read → action discovery → exact preparation → human approval, as well as scope escapes, malformed calls, shared budgets, stale context, revoked authority, crashes, restore and idempotent receipts. Tests use disposable databases and injected responses. See the [search execution record](../plans/ontology-2026-11-05/14-project-search-execution.md) for the final local verification and integration evidence.

## Coordinated and structured workflows

`project-coordination` uses the same scoped planning tools inside independently granted specialist runs, then combines their proposals for a single human review. `delivery-prepare` constructs verified linked work without a provider. Neither can approve or apply its own plan. See [coordination and delivery preparation](AGENT-COORDINATION.md).
