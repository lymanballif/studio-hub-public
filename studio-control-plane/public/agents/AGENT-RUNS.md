# Durable agent workflows

Helm persists and executes bounded workflows under explicitly issued grants. Local work uses existing domain commands, prepared plans and current permissions. The optional `project-agent` workflow makes one scoped external model request; it requires separate server configuration and explicit provider authority. No recurring business-workflow scheduler is added.

| Workflow | Input | Result |
| --- | --- | --- |
| `project-risk` | One permitted `projectId` | Evaluates operational project context; the run links to a freshly projected response |
| `intake-prepare` | Current `expectedRevision`, optional summary and 1–20 supported steps | Saves a prepared plan and stops at `waiting-review`; applies no studio changes |
| `apply-prepared` | Exact saved `planId` and `digest` | Commits that plan under the grant and current domain authority, with a receipt |
| `project-agent` | Permitted project, task, model and output cap | Calls an explicitly allowed model once and saves structured analysis without changing studio work |
| `project-coordination` | One project, task, model and two or three specialists | Creates attenuated specialist runs and combines safe proposals into one signed-in human review |
| `delivery-prepare` | Revision and linked deliverable/assignment packages | Prepares up to twenty changes for signed-in review, with no provider calls |
| `project-plan-agent` | One permitted project, task, model and bounded turn/tool/plan limits | Searches scoped project work, uses bounded tools and saves an exact plan requiring signed-in human approval |

Project risk reports recorded commitments, blockers, estimates and limitations; it does not infer a complete dependency graph or schedule forecast. Intake preparation validates supplied work steps; it does not import documents or infer unspecified work. `GET /api/agent-runs/workflows` returns versioned executable input schemas and permitted grant metadata.

## Issue and manage a grant

Open **Settings → Agent workflows** to create a grant, inspect runs or revoke authority. Root grant creation, listing and revocation require a signed-in browser account. Models and bearer tokens cannot issue root authority; contractors cannot issue a root grant in this slice.

`POST /api/agent-grants` accepts this browser request. Replace the project ID and expiry with permitted values and a future ISO timestamp:

```json
{
  "name": "Project planning assistant",
  "projectIds": ["REPLACE_WITH_PROJECT_ID"],
  "workflows": ["project-risk", "intake-prepare"],
  "allowedActions": ["assignment.update", "deliverable.create", "assignment.create"],
  "maxRuns": 10,
  "maxSteps": 40,
  "maxDepth": 0,
  "expiresAt": "REPLACE_WITH_FUTURE_ISO_TIMESTAMP"
}
```

The response is `{grant,token}`. The dedicated `helmd_` token is returned once; only its hash is stored. Public grant metadata contains neither the secret nor the account email. Store the secret securely and send `Authorization: Bearer <token>` only to permitted agent-run routes. It cannot read general studio state, use ontology queries, invoke ordinary actions or access general prepared-change endpoints.

`GET /api/agent-grants` lists the current owner's metadata. `POST /api/agent-grants/:id/revoke` with `{}` stops future use, including descendants. Every use rechecks the current account/person/email binding, active access, expiry, ancestor revocations and execution security epoch. A grant never substitutes for current domain permission. Invalid credentials do not fall back to browser cookies.

Choose `apply-prepared` only when the agent should apply eligible exact prepared changes within scope without another confirmation. It cannot apply a plan marked `requiresHumanReview`, including every plan from `project-plan-agent`. Chat cannot create or enlarge grants. Its workflow tool can enqueue permitted project-risk, intake-preparation and explicitly requested external analysis or planning work; it has no autonomous apply-prepared or human-approval tool. Existing routine single-action and reviewed-plan paths remain available.

## Scope, delegation and budgets

Grants specify projects, workflows and allowed actions from the six-command [prepared subset](ONTOLOGY.md#prepare-coordinated-work-changes). Scope is checked before evaluating targets. Missing and out-of-scope targets receive the same denial. Cross-project board anchors count as targets. Delegated intake excludes optional Source/Review evidence in this slice; applying an existing plan checks its evidence projects.

An explicit `POST /api/agent-runs/delegate` request accepts `{parentId,grant}`. The nested grant uses the same shape above. Children must stay within their parent's projects/workflows/actions, expire no later than the parent, fit every ancestor's remaining budget and reduce delegation depth. `maxDepth` allows 0–2 further levels. Each child gets a new secret once and shares its root budget. Delegated credential holders may delegate only their own grant and inspect only their own grant's runs.

Accepted enqueue reserves one run and its logical workflow steps in the same transaction. Every ancestor is charged. Identical request-key retries return the original run without a second debit; changed input is rejected. Cancelled or attempted work is not refunded. Refused enqueue and failed persistence leave no partial reservation. Retries reuse the original reservation and have a separate maximum of three execution attempts.

Displayed counters show each grant's subtree usage; siblings also consume their shared ancestors' limits. A child can have unused local allowance while its root is exhausted. The reservation check remains authoritative. Grant caps are 1,000 runs, 20,000 reserved steps, 100 projects and 90 days. Local prepared plans have at most 20 steps. Planning version 2 can reserve up to 44 logical work steps (turns + tools + prepared steps), with defaults unchanged at 18; its final plan still has at most 20 steps. Every run has a bounded input body. These are work-count limits. External work additionally requires `providerPolicy` and consumes shared call, request-byte and output-token allowances. `providerCalls` reports reserved calls. These limits are not a dollar-denominated spend cap. See [external provider execution](AGENT-PROVIDERS.md).

## Enqueue and inspect work

Send this to `POST /api/agent-runs` with the grant credential or current browser owner:

```json
{
  "grantId": "REPLACE_WITH_GRANT_ID",
  "workflow": "project-risk",
  "input": {"projectId": "REPLACE_WITH_PROJECT_ID"},
  "requestKey": "REPLACE_WITH_STABLE_UNIQUE_REQUEST_KEY"
}
```

Keep the same key after an uncertain response. A queued run is not proof of a saved studio change. Inspect `GET /api/agent-runs/:id` or list `GET /api/agent-runs?limit=20`. Run DTOs contain status, attempts, steps, generic events and closed outcomes; they omit raw input and historical private evidence.

For completed project-risk work, `GET /api/agent-runs/:id/context` recomputes useful project facts under current operational permissions, even for a financial Partner's grant. Financial coverage and private narrative are excluded. Its `asOfRevision` can differ from the original observation. Existing missing-data and dependency limitations still apply.

An intake request uses the same envelope with this workflow/input:

```json
{
  "workflow": "intake-prepare",
  "input": {
    "expectedRevision": 1,
    "summary": "Move the internal review date",
    "steps": [{"key":"schedule","action":"assignment.update","payload":{"id":"REPLACE_WITH_ASSIGNMENT_ID","reviewDate":"2026-12-22"}}]
  }
}
```

Include `grantId` and a stable `requestKey`; replace the revision, identity and date with current intended values. Earlier created IDs use the exact `{$ref:"stepKey.result.id"}` form. Domain rules, 15-minute plan expiry and the global revision guard remain; stale work is not automatically rebased.

At `waiting-review`, `GET /api/agent-runs/:id/plan` refreshes the saved review. Browser owners receive their authorized plan. Scoped credentials receive a generic summary, empty step payload/result objects and only the operational effect projection. Account-authored financial preimages are not exposed. An account may explicitly enqueue application of its own account plan; a delegated credential cannot adopt that principal.

To apply an eligible intake plan, use workflow `apply-prepared` with `input:{"planId":"RETURNED_PLAN_ID","digest":"EXACT_RETURNED_DIGEST"}`, the authorized grant ID and a new stable request key. The grant must include the workflow and every plan action/project. Studio changes, child/aggregate receipts, audit, existing notification intents, local effect completion and run success share one transaction. A failed effect rolls them back together. Existing work notifications retain their delivery rules; no client-send capability is added. Tool-agent, coordinator and delivery plans require the browser-only `POST /api/agent-runs/:id/approve` review path described in [AGENT-TOOLS.md](AGENT-TOOLS.md).

## Lifecycle and recovery

The worker claims queued work with a lease and increasing fence, checks current grant/workflow versions, and rechecks the fence before committing. Expired local leases can be reclaimed after restart. Old workers cannot commit after takeover. For local workflows, only recognized, rolled-back transient failures retry automatically; authority/validation failures stop and incompatible workflow versions pause.

The normal server drains bounded batches every five seconds. Scheduling defaults off in demo mode and can be disabled through `agentRunSchedule` for tests. Shutdown stops new claims. This processes queued requests; it does not schedule recurring business workflows.

`POST /api/agent-runs/:id/cancel` cancels future execution, without undoing saved effects or erasing existing previews. An already dispatched provider request cannot be unsent: cancellation leaves it uncertain and no retry can redispatch it. `POST /api/agent-runs/:id/retry` accepts only eligible stopped runs within their original attempt limit and current authority. Current browser owners retain limited metadata/control of revoked, expired or old-epoch runs; revoked bearer credentials have no fallback access.

Restore rotates the execution epoch, revokes grants, pauses unfinished local runs and clears leases. Previously dispatched external work remains uncertain and cannot be redispatched. Pending/executing effects of newly paused runs are cancelled. Already failed runs retain their historical effect status; the revoked grants and new epoch prevent execution. Completed effects, committed receipts, audits, reservations and stored evidence remain historical records. Restored previews are cleared. Resuming requires normal account recovery/reference reconciliation, a new grant, a new run and fresh review where applicable. Old effects are not redispatched.

Provider-backed project analysis is implemented through the [external execution API](AGENT-PROVIDERS.md); [tool-using planning agents](AGENT-TOOLS.md) prepare real studio changes for human review. External-service mutations, automatic reconciliation/replay, recurring triggers, financial authority, richer scenarios and dollar-denominated provider-spend budgets remain later work. Synthetic verification does not establish production or live-model quality.

See [coordinated agents and delivery preparation](AGENT-COORDINATION.md) for specialist scope, shared budgets, combined review, cancellation and structured delivery inputs. Existing grants acquire no new workflow authority.
