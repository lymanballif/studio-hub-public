# Coordinated agents and delivery preparation

This phase adds `project-coordination` and `delivery-prepare` to the existing workflow API. Both prepare exact changes and require the signed-in grant owner to approve them. They cannot use `apply-prepared`, approve artifact evidence, change memberships, issue root authority, alter commercial records or send client messages. This document describes the implementation candidate; it is not a production deployment record.

## Coordinate specialist proposals

A coordinator works on one permitted project and starts two or three specialists: `delivery`, `review`, and `scheduling`. Each specialist is a durable `project-plan-agent` run with a new, narrower child grant. Child credentials are discarded; they are never returned to chat, exposed in run DTOs or supplied to a model.

| Specialist | Possible preparation actions, intersected with the parent grant |
| --- | --- |
| `delivery` | Deliverable create/update and assignment create |
| `review` | Assignment create/update |
| `scheduling` | Project scheduling, deliverable update, assignment update/move |

These are capability subsets, not promises about a model's reasoning. Review specialists cannot approve work. Domain checks still decide which payload fields and transitions are legal. Specialists read the same pinned studio revision and do not exchange free-form messages or assume that another specialist created an identity. Dependency-linked work belongs in one specialist proposal or a delivery package.

A grant must explicitly include **both** `project-coordination` and `project-plan-agent`, allowed preparation actions, a provider policy and at least one further delegation level. Existing grants acquire no coordination authority. The Settings grant form makes the planning/depth requirement visible. Delegated credentials can start a coordinator only under their own eligible grant; they still cannot inspect sibling grants or general studio data.

Send this envelope to `POST /api/agent-runs` with the existing grant credential or its signed-in owner. Replace identifiers, model and task with permitted values:

```json
{
  "grantId": "REPLACE_WITH_GRANT_ID",
  "workflow": "project-coordination",
  "requestKey": "REPLACE_WITH_STABLE_REQUEST_KEY",
  "input": {
    "projectId": "REPLACE_WITH_PROJECT_ID",
    "model": "REPLACE_WITH_ALLOWED_MODEL",
    "task": "Prepare evidence-supported schedule corrections for review.",
    "specialists": [
      {"role":"review","task":"Inspect review ownership and review dates."},
      {"role":"scheduling","task":"Inspect due dates, blockers and forecast fields."}
    ],
    "maxTurns": 4,
    "maxToolCalls": 8,
    "maxPlanSteps": 12,
    "maxSpecialistPlanSteps": 6,
    "maxOutputTokens": 2000
  }
}
```

The coordinator reserves its combined-plan step allowance plus one run and each specialist's turn/tool/plan allowance, in one owner transaction. With the defaults and two specialists, this is **3 runs and 48 logical steps**. Three default specialists use **4 runs and 66 steps**. Refused enqueue rolls back every child grant, edge, run and reservation. Identical request-key retries recover the same tree without another debit.

Turn, tool and output limits apply to each specialist. The combined plan still has at most 20 steps. Provider calls, request bytes and maximum output tokens are reserved by the existing provider ledger before each dispatch and charged to every ancestor. Siblings can exhaust a shared ancestor allowance; child allowances are ceilings, not guaranteed allocations or dollar spending limits. Requests run through the existing bounded worker; this phase does not introduce an unbounded fan-out scheduler or promise a parallel speedup.

The parent remains queued while specialists are active; its `coordination.specialists` metadata exposes only role, run ID and status. The owner can inspect child details. A parent bearer token receives the same bounded progress through its own run but cannot use it to read a child run directly. Tasks, transcripts, raw provider observations, secrets and historical private narrative remain excluded.

Only when every child completes safely does the coordinator inspect current, unexpired proposals, recheck all child authority and combine them. Step identities and symbolic references are namespaced by specialist. Conflicting values for the same field, duplicate cross-specialist creations, overlapping board moves, excessive plans, stale inputs or a failed/uncertain child stop preparation. The coordinator never asks a model to pick a silent winner, discards an unsuccessful child, or applies a partial result. Compatible fields are combined and revalidated together through the existing domain simulator.

The combined plan requires `POST /api/agent-runs/:id/approve` with the exact `planId`, `digest` and stable `idempotencyKey`, using the signed-in owner. All current grant, domain, project, expiry, version, revision and human-review checks remain. Revoking a child also prevents a new parent approval. Child proposals cannot be approved independently. Approval commits one aggregate plan atomically; retries return its existing receipt. Applied child statuses reference the shared coordinator receipt.

Cancelling or blocking the parent stops remaining children. A provider request already dispatched remains honestly uncertain, and a late response cannot execute tools. Coordination and linked children cannot be retried independently; start a fresh explicit request after correcting scope or conflicting responsibilities. Restore revokes the grant tree and pauses unfinished local work under the existing execution epoch rules.

## Prepare a complete delivery workflow

`delivery-prepare` is a deterministic local workflow with **no provider requirement**. A grant needs the workflow and the exact creation/update actions used. The API accepts up to six work packages, each using a new or existing deliverable and one or more assignments. The total, including new deliverables and an optional project update, is at most 20 changes.

```json
{
  "grantId": "REPLACE_WITH_GRANT_ID",
  "workflow": "delivery-prepare",
  "requestKey": "REPLACE_WITH_STABLE_REQUEST_KEY",
  "input": {
    "projectId": "REPLACE_WITH_PROJECT_ID",
    "expectedRevision": 123,
    "summary": "Prepare agreed delivery work",
    "workPackages": [{
      "deliverable": {"create":{"title":"Agreed handoff","dueDate":"2026-12-22"}},
      "assignments": [{
        "title":"Prepare final handoff",
        "makerId":"REPLACE_WITH_MAKER_ID",
        "reviewerId":"REPLACE_WITH_REVIEWER_ID",
        "dueDate":"2026-12-22",
        "reviewDate":"2026-12-20",
        "estimatedHours":4,
        "remainingHours":4
      }]
    }],
    "projectUpdate":{"forecastDate":"2026-12-23"}
  }
}
```

Use `deliverable:{"existingId":"REPLACE_WITH_DELIVERABLE_ID"}` to extend an existing commitment. New assignments use exact symbolic references to earlier created deliverables. Command-owned schemas and domain simulation validate owners, project access, dates, estimates, obligations and lifecycle effects. A cross-project deliverable cannot escape scope through an otherwise permitted project ID. Optional project updates use only the existing prepared scheduling fields; financial and membership fields fail validation.

Settings provides a delivery editor for one package with multiple assignments, a new/existing deliverable and an optional forecast change. The API supports multiple packages. Both routes stop at `waiting-review`. Preparation leaves studio records and receipts unchanged; only signed-in review applies the exact plan. A global revision conflict requires preparing a fresh request, rather than silently rebasing the user's intent.

## Chat and verification boundaries

Chat discovery exposes both executable schemas and existing grant/depth limits. Starting coordination requires a direct current multi-agent coordination request; a project-risk check, one-agent plan, analysis request, record content or earlier conversation does not authorize specialist fan-out. Chat may start local delivery preparation from complete verified inputs and pins the first server revision for idempotent retries. It has no grant creation, arbitrary delegation or approval tool.

The additive `helm_agent_run_children` table persists the run tree without changing workspace schema meanings. Legacy project-plan versions 1 and 2 retain their original definitions and execution contracts. Backups include the table; restore follows the existing revoked-grant/paused-execution behavior. See [the phase acceptance record](../plans/ontology-2026-11-05/15-coordination-delivery-execution.md) for local test and browser evidence. Live model quality, production acceptance and representative studio pilot results remain separate checks.
