# External project analysis

The `project-agent` workflow sends one bounded OpenRouter request and returns a structured project report. It uses the durable run ledger, a current scoped grant and a separate provider reservation. Its report contains a summary, evidence-linked findings, recommendations and limitations. It does not call tools or apply studio changes.

The existing `project-risk`, `intake-prepare` and `apply-prepared` workflows remain local. Existing grants do not acquire provider authority. General agent and prepared-action behavior is documented in [AGENT-RUNS.md](AGENT-RUNS.md) and [ONTOLOGY.md](ONTOLOGY.md).

The separately authorized `project-plan-agent` now uses the same adapter for bounded tool turns ending in a mandatory human-review plan. See [AGENT-TOOLS.md](AGENT-TOOLS.md). The single-call, no-tools behavior below describes `project-agent` only.

## Server configuration

Provider execution is disabled by default. The server requires all three settings:

| Setting | Meaning |
| --- | --- |
| `HELM_AGENT_PROVIDER_ENABLED=true` | Explicitly enables this adapter. Other values leave it disabled. |
| `HELM_AGENT_PROVIDER_MODELS=vendor/model,vendor/another-model` | Comma-separated exact model allowlist. Configure models whose endpoints support the requested schema and privacy parameters. |
| `OPENROUTER_API_KEY` | Server-side inference credential. This adapter reads the environment setting, not an encrypted assistant connection saved through Settings. |

The model names above are placeholders. There is no default model, automatic model selection, SDK retry or alternate provider adapter. Invalid model syntax disables configuration; `openrouter/` router aliases and the `:online` search suffix are rejected. The public availability object exposes only `enabled`, `provider`, allowed `models` and a generic configuration reason. It never returns the key.

Requests go only to `https://openrouter.ai/api/v1/chat/completions`, with redirects rejected. The adapter requests structured JSON, `require_parameters: true`, `allow_fallbacks: false`, `data_collection: "deny"` and `zdr: true`. These are routing requirements, not a guarantee that a configured model has an eligible endpoint. Unsupported combinations fail closed. OpenRouter documents endpoint-specific schema support and the routing controls in its [structured-output guide](https://openrouter.ai/docs/guides/features/structured-outputs) and [provider-routing reference](https://openrouter.ai/docs/guides/routing/provider-selection).

The adapter has a 45-second deadline covering headers and response-body reading, a 65,536-byte complete request-body cap, a 262,144-byte response-body cap and a requested output cap of 1–4,000 tokens. It disables reasoning where supported and sends no tools, web-search plugins, arbitrary URLs or fallback model list.

## Grant and request

An internal user creates the root grant through the signed-in browser. Root grant issuance and revocation remain unavailable to bearer tokens and chat tools. Select `project-agent` and explicitly include a `providerPolicy`; neither can be present without the other.

Example body for `POST /api/agent-grants` in an authenticated browser request:

```json
{
  "name": "Delivery analysis",
  "projectIds": ["PROJECT_ID"],
  "workflows": ["project-agent"],
  "allowedActions": [],
  "expiresAt": "2026-11-07T18:00:00Z",
  "maxRuns": 3,
  "maxSteps": 3,
  "maxDepth": 0,
  "providerPolicy": {
    "provider": "openrouter",
    "models": ["vendor/model"],
    "maxCalls": 3,
    "maxInputBytes": 196608,
    "maxOutputTokens": 6000
  }
}
```

Replace the IDs and model with real permitted values, and choose a future expiry within 90 days. This response includes the dedicated `helmd_` token once. Store it securely if an external API caller will use the grant. A browser can use its existing authenticated session instead.

Discover available definitions, current grants and safe provider configuration with `GET /api/agent-runs/workflows`. A dedicated delegation token remains restricted to the durable-run routes and to its own grant. It does not become an ordinary Helm API token.

Start analysis with `POST /api/agent-runs`:

```json
{
  "grantId": "GRANT_UUID",
  "workflow": "project-agent",
  "requestKey": "delivery-analysis-2026-11-06-001",
  "input": {
    "projectId": "PROJECT_ID",
    "task": "Identify delivery risks and suggest practical next steps using the supplied evidence.",
    "model": "vendor/model",
    "maxOutputTokens": 2000
  }
}
```

Use `Authorization: Bearer <delegation-token>` for a dedicated credential. The task is required and limited to 2,000 characters; `maxOutputTokens` defaults to 1,500 when omitted. The exact model must be permitted by the server and the grant. Grant ownership, current account binding, expiry, revocation, project access and workflow scope are checked again before dispatch.

The POST returns the queued run. Repeating the same request key and exact input within the same grant returns the same run; different input conflicts. This is Helm enqueue idempotency. It does not imply that OpenRouter deduplicates network requests.

Read status with `GET /api/agent-runs/RUN_UUID`. Once successful, read the structured report with `GET /api/agent-runs/RUN_UUID/report`:

```json
{
  "runId": "RUN_UUID",
  "projectId": "PROJECT_ID",
  "asOfRevision": 42,
  "provider": "openrouter",
  "model": "vendor/model",
  "report": {
    "summary": "A review date needs attention.",
    "findings": [
      {
        "title": "Review timing",
        "detail": "Review is scheduled after the supplied due date.",
        "evidenceIds": ["Assignment:ASSIGNMENT_ID"]
      }
    ],
    "recommendations": ["Review the schedule with the project planner."],
    "limitations": ["This analysis uses the supplied operational snapshot."]
  },
  "usage": { "inputTokens": 210, "outputTokens": 85, "cost": 0.001 }
}
```

`usage` and its individual fields are optional. Missing cost or token information remains unknown; it is never rewritten as zero. The report is model-generated advice. Passing its schema and evidence-ID checks establishes its shape and permitted references, not the truth of every statement.

## Data and current access

The server builds project context through the existing permission-filtered projection with finance access disabled and self-identity excluded. That generated context is limited to operational data for the delegated project. The task text is sent as provided, so deliberately authored sensitive text in the task is also transmitted. The adapter does not infer permission from instructions inside task text, project records or provider output.

The request envelope and accepted or late provider response are retained privately in the SQLite dispatch ledger for execution evidence. Public run lists and events contain generic status messages, not saved prompts or reports. Provider bodies and keys are excluded from error messages. The report route requires the current grant and owner authority, the original actor permissions and the exact studio revision; context changes make the report unavailable until a fresh analysis is run. The strict global revision check can invalidate a report after an unrelated studio edit.

Server configuration or credential changes detected during a request prevent the adapter from accepting its response. A response that arrives after revocation, a lost lease, cancellation, restore, or changed studio context cannot become an accessible successful report.

## Reservations and uncertain outcomes

Run and step budgets are reserved when a run is queued. Immediately before a provider call, one owner transaction reserves one call, the full serialized UTF-8 request bytes and the requested maximum output tokens, then persists the dispatch marker. Network work runs outside that transaction.

The provider policy's `maxCalls`, `maxInputBytes` and `maxOutputTokens` are cumulative limits. They are consumed across the grant's subtree and every ancestor. A child can reduce models and remaining limits, but cannot reset its root's counters. Public `providerUsage` reports reserved calls, request bytes and output-token allowance; it is not actual model consumption. The returned report's `usage` contains observed provider usage when available.

Reservations are not refunded after dispatch, including for short successful responses, rejected responses, timeouts, crashes or uncertain results. A crash after the durable marker but before a network send can therefore consume allowance without an actual provider call. This conservative choice prevents ambiguity from reopening standing authority. Pre-dispatch failures consume no provider reservation, though the run and step reservation remains.

These limits are not a dollar budget. OpenRouter's `max_tokens` bounds generated tokens, and reasoning can consume that allowance on some models. It does not cap the monetary charge. Prices and input tokenization also affect cost. Helm records returned cost when available without using it to refund or enlarge authorization. See OpenRouter's [token parameter reference](https://openrouter.ai/docs/api_reference/parameters) and [usage-accounting documentation](https://openrouter.ai/docs/cookbook/administration/usage-accounting).

Once a dispatch marker exists, Helm never automatically sends that run's provider request again. Every post-dispatch error is treated conservatively as `uncertain`, including malformed output and provider HTTP errors. Expired worker leases do not cause another send. `POST /api/agent-runs/RUN_UUID/retry` rejects a run that already has a provider dispatch. Cancellation after dispatch stops waiting for an acceptable result; it cannot promise that the provider stopped or that no usage was charged.

An uncertain run requires operator review. This slice has no reconciliation endpoint or automatic recovery of a lost completion. A new request key starts new work and can incur another charge; it is not a safe retry of an uncertain provider call. Restoring a backup rotates the execution epoch, revokes old grants and preserves unresolved external dispatches as uncertain. It does not replay old requests or reverse external charges.

## Provider guarantees and limits

The official OpenRouter sources reviewed describe structured output, token limits and generation usage lookup. They do not establish a chat-completion idempotency or exactly-once delivery guarantee. The implementation makes no such claim.

OpenRouter's [generation metadata endpoint](https://openrouter.ai/docs/api/api-reference/generations/get-request-&-usage-metadata-for-a-generation) requires the returned generation ID and reports request and usage statistics. It is not a request-key replay API. The separate [stored generation-content endpoint](https://openrouter.ai/docs/api/api-reference/generations/get-stored-prompt-completion-and-error-content-for-a-generation) documents management-key authorization. Helm does not request management credentials or use either endpoint in this slice. A missing response or generation ID therefore remains unresolved.

The adapter validates the completed JSON envelope, report bounds, allowed evidence IDs, absence of tool calls and `finish_reason: "stop"` locally. OpenRouter documents that strict-schema enforcement differs by provider endpoint, which is why provider-side formatting is not treated as sufficient validation. Recommendations remain text and cannot bypass the existing prepared-action review and commit contracts.

## Verification

`tests/agent-provider.test.ts` uses injected synthetic fetch responses. It verifies default-disabled configuration, exact model restrictions, request and response byte limits, fixed origin, rejected redirects, malformed and refused reports, hidden evidence IDs, unavailable usage, credential changes, deadlines and no automatic retry. No credentials or live model calls are needed for these tests. Durable dispatch, authority, restore and HTTP behavior are verified separately by the run-engine and boundary tests; synthetic verification does not establish production configuration or live-model quality.
