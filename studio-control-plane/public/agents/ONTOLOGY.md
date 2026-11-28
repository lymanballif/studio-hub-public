# Helm ontology and prepared changes

Helm exposes the existing studio model through a shared typed registry, bounded queries and a deterministic project-context function. A bounded prepared-change API can now coordinate existing work commands in one local transaction. Ask Helm uses the same definitions, calculations and command owners as the API; preparation does not create an independent mutation path.

## Available objects

`GET /api/ontology` returns the current actor's type definitions, relationships, action metadata, query JSON Schema and function input schemas. Definitions are versioned as ontology `1.0.0`; this version is separate from the stored studio schema and existing action API.

| Type | Meaning |
| --- | --- |
| Project | Current project status, identity, ownership and distinct agreed/forecast dates |
| Deliverable | A project's output package |
| Assignment | Assigned work, maker, reviewer, dates and remaining effort |
| StudioPerson | Visible workforce identity and nominal weekly capacity; no account/contact credentials or rates |
| TimeOffRequest | Permitted leave dates and status; no personal notes; unavailable to contractors |
| AgreementCoverage | Financially restricted work-to-agreement coverage |
| Review | Exact recorded submission version and review status |
| Source | Permitted evidence identity, version and observation metadata; no source-history dump |

Each object has `{studioId,type,id}` identity and a closed `properties` object. Legacy studios without a stored studio ID use `local-studio` only as a local namespace; never use that fallback to merge studios. Related records use explicit named links. Hidden targets are omitted or represented as null; absent links do not establish that no such record exists outside the caller's access.

## Query objects

`POST /api/objects/query` is a read operation and accepts read or write agent credentials. Browser requests retain normal session and origin checks. It never changes studio records or revisions. The normal agent last-used metadata can still update.

```json
{
  "type": "Assignment",
  "select": ["id", "title", "status", "remainingHours", "dueDate"],
  "filter": [
    {"property": "projectId", "op": "eq", "value": "REPLACE_WITH_PERMITTED_PROJECT_ID"}
  ],
  "orderBy": [{"property": "dueDate", "direction": "asc"}],
  "include": [{"link": "maker", "select": ["name"], "limit": 1}],
  "limit": 20
}
```

Use discovery for permitted properties and link names. Filters support typed `eq`, `in`, `lt`, `lte`, `gt`, `gte` and `contains`. Filters combine with AND; string containment is case-sensitive. Array containment checks membership. Nulls sort last, and ID breaks equal-sort ties. Unknown properties and unavailable capabilities return the same nondisclosing error. Unsupported query fields are rejected rather than ignored.

Limits: at most 100 primary objects, 20 predicates, three sort fields, and three one-hop link expansions with at most 20 related objects each. No raw SQL, arbitrary expressions, recursive traversal or aggregation endpoint is exposed in this release.

Results contain `data`, `nextCursor`, `truncated`, `asOfRevision`, `ontologyVersion` and `coverage`. Expanded links have their own truncation indicator. Only visible objects contribute to the answer. A response is not a studio-wide completeness claim.

For another page, repeat the identical query with `cursor` set to `nextCursor`. Cursors bind the query, projected snapshot, studio and current principal policy. Changed data/access/query returns `409 ONTOLOGY_CURSOR_STALE`; start again rather than silently skipping records. Malformed cursors return `400`. A cursor is an offset hint, not a credential or durable snapshot.

## Explain a project

`POST /api/functions/project.context` accepts:

```json
{"projectId":"REPLACE_WITH_PERMITTED_PROJECT_ID","limit":20}
```

The response connects the project's permitted narrative, owners, deliverables, assignments, current reviews, blockers, overdue work, unmet obligations, source versions, remaining effort and visible recorded time. Authorized financial Partners also receive effective agreement coverage. It returns exact visible totals with bounded lists and text truncation indicators. An inaccessible and nonexistent project produce the same `404` response.

Missing effort and missing planning remain unresolved. Recorded health is not a newly inferred risk score. Time totals cover the caller's visible saved entries across all dates, excluding running/pending time; they do not establish total studio effort, revenue or available capacity. The dependency graph and resource reservations are incomplete, so this function does not claim complete schedule feasibility. Agreement dates and forecast dates retain different meanings. External artifact links do not prove immutable artifact versions or successful external access.

The list limit defaults to 20 and allows 1–100. Lists report their visible total, returned count and truncation. This summary function has no cursor pagination; use object queries for paginated detail or inspect the source record.

## Ask Helm

The assistant has three new read tools:

- `ontology_schema`: a compact type directory or the permitted fields/links for one type.
- `query_objects`: typed queries with the same policy and cursor semantics as HTTP, bounded to 20 primary objects for chat.
- `project_context`: connected project facts and evidence, with up to ten entries per list in chat.

The “this project” lookup now uses connected project context. Work results retain native navigable assignment links. Tool responses exceeding the chat budget produce an actionable request to narrow the query, not a clipped invalid JSON result. Existing routine writes and reviewed action forms retain their current behavior. For a coordinated plan, `prepare_change_set` saves one review card for up to 20 steps; only the person confirms that card. The model receives the preparation status and step count, not the UI-visible effect bodies.

## Implementation boundary

The public query/function entry points project raw state through the existing `visibleState` policy exactly once. The assistant already owns a provider-safe projection; it calls trusted internal projection helpers. Those helpers are never a request-controlled permission bypass. All adapters use closed property lists rather than spreading source records. A user's ability to view information in the UI does not expand model-provider context.

Registry changes must validate identities, properties, interfaces and inverse links, preserve current projections, and add semantic regression cases. Read routes use a fresh authenticated snapshot; revoked/expired credentials and inactive accounts retain existing enforcement. Read-only tokens cannot execute or validate write actions.

The bounded prepared-change slice adds a separate SQLite preview table and local atomic coordination without changing the stored studio schema. The [durable workflow API](AGENT-RUNS.md) builds on it with persisted local runs and explicitly scoped delegation. External writes, a scenario engine and a database replacement remain outside the implemented scope.


## Prepare coordinated work changes

Preparation is available for this explicit subset. It retains each command's executable validation, current authority and business rules. The catalog describes support; it does not authorize a target.

| Action | Accepted fields |
| --- | --- |
| `assignment.create` | `projectId`, `deliverableId`, `title`, `description`, `makerId`, `reviewerId`, `dueDate`, `reviewDate`, `estimatedHours`, `remainingHours`, `blocker` |
| `assignment.update` | `id`, `title`, `description`, `makerId`, `reviewerId`, `dueDate`, `reviewDate`, `estimatedHours`, `remainingHours`, `blocker`, `status`, `supersedeVersion` |
| `assignment.move` | `id`, `status`, `beforeId`, `afterId`, `makerId`, `blocker` |
| `deliverable.create` | `projectId`, `title`, `description`, `dueDate`, `obligations` |
| `deliverable.update` | `id`, `title`, `description`, `dueDate`, `reason` |
| `project.update` | `id`, `phase`, `health`, `startDate`, `forecastDate` |

Use discovery for required fields, nullable values and defaults. Assignment status follows the existing board command semantics, including In review and Done; moving a card does not record an artifact approval. Versioned submission and review remain separate commands. Reassignment retains the existing planner and active-project-access checks. Project membership, project owners, agreed dates, financial values, account permissions, arbitrary property updates and external operations are outside this prepared subset. Deliverable obligation changes are permitted on creation; editing an existing obligation list is excluded.

Versioned action discovery includes command-owned input schemas, the restricted preparation schemas, verified result shapes, target/effect descriptions and review policy. Completed projects must be reopened through their existing workflow before planning new work. A permitted command can still be ineligible for this batch when its state-dependent consequences fall outside the supported work preview; `CHANGE_SET_UNMODELED_EFFECT` directs the caller to the dedicated workflow.

`POST /api/change-sets/prepare` accepts the current workspace revision and one to 20 uniquely keyed steps. Steps can refer to the `result.id` of an earlier step through an exact `{"$ref":"stepKey.result.id"}` object in a supported identity field. Plain text is never interpolated. Forward, self, unknown, extra-property or non-identity references fail. Updates need at least one supported change field.

This example prepares a deliverable and a task linked to its returned identity. Replace the project/maker IDs and revision with current permitted records:

```json
{
  "expectedRevision": 1,
  "summary": "Plan the next design review",
  "steps": [
    {
      "key": "deliverable",
      "action": "deliverable.create",
      "payload": {
        "projectId": "REPLACE_WITH_PERMITTED_PROJECT_ID",
        "title": "Design review package",
        "dueDate": "2026-11-20"
      }
    },
    {
      "key": "assignment",
      "action": "assignment.create",
      "payload": {
        "projectId": "REPLACE_WITH_PERMITTED_PROJECT_ID",
        "deliverableId": {"$ref": "deliverable.result.id"},
        "title": "Prepare the review package",
        "makerId": "REPLACE_WITH_PERMITTED_PERSON_ID",
        "reviewerId": null,
        "dueDate": "2026-11-19",
        "estimatedHours": 4,
        "remainingHours": 4
      }
    }
  ]
}
```

An optional `evidence` array pins visible Source or Review IDs and their positive integer versions: `[{"type":"Source","id":"PERMITTED_SOURCE_ID","version":2}]`. Referencing evidence does not establish commercial authorization or reviewer approval.

The response contains a saved `id`, content `digest`, `status`, `summary`, `createdAt`, `expiresAt`, `expectedRevision`, normalized steps with preview results, permission-projected effects, ontology version and action versions. Review the effects, not merely the supplied summary. Preparation writes its preview record only: it does not commit studio records, increment their revision, create action receipts, enqueue notifications or reserve work references. Preview-generated identities are not usable saved records until commit succeeds.

Effects are ordered by step and identify the producing step. If a later step reverses an earlier change, both appear in review because the child receipts, activities and applicable notifications retain those real operations. Effects include explicit `OperationalPublication` changes when saving text publishes or withdraws its reviewed form for project members. This can be a real change even when a financial reader already sees the same original text. Private replacement text remains excluded from nonfinancial projections. Other effects include supported record changes and related review/commitment changes, with closed field lists.

A plan expires 15 minutes after preparation. Its `createdAt` is also the frozen evaluation time used when preview and commit calculate domain timestamps such as remaining-effort freshness. Action and audit receipts use the actual commit time. This distinction preserves deterministic preview semantics without claiming that the mutation was committed earlier.

## Inspect and commit

`GET /api/change-sets/:id` inspects a saved plan. Prepared plans are revalidated against current data and authority; stale or expired plans must be prepared again. Applied plans return their stored receipt only after current replay authorization. Browser plans belong to the same account principal. Agent plans belong to the exact token identity that prepared them; another token belonging to the same person cannot take them over. Preparation, inspection and commit require write-scoped agent credentials and current domain authority.

After reviewing the returned effects, send only these fields to `POST /api/change-sets/commit`:

```json
{
  "id": "REPLACE_WITH_RETURNED_PLAN_ID",
  "digest": "REPLACE_WITH_RETURNED_DIGEST",
  "idempotencyKey": "REPLACE_WITH_A_STABLE_UNIQUE_RETRY_KEY"
}
```

In chat, the review card's explicit confirmation is the only commit path; the model has no batch-commit tool. API clients commit under their caller's existing write authority. The API does not claim to enforce an additional universal human-approval prerequisite.

Do not send replacement steps, payloads or a fresh revision. The server checks principal identity, actor state, global workspace revision, state fingerprint, expiry, evidence, versions and the stored digest; it reruns the same domain commands and compares their results and effects with the reviewed plan. A change anywhere in the workspace can make the plan stale. Refreshing the revision alone cannot authorize an old preview.

A successful local batch commits all selected commands, child receipts, aggregate receipt, audit records and applicable notification intents in one database transaction. Failure rolls back the whole commit. The response uses the ordinary `{state,receipt}` shape, with current permission-projected state. A semantic no-op has outcome `unchanged`, retains a receipt/audit record and leaves the business revision unchanged; it does not create work notifications.

Keep the same key for an uncertain response. The same plan/digest/key recovers the original authorized receipt; a different key for an already-applied plan is rejected. A network timeout is not proof that nothing saved. Inspect the plan before creating another, then retry the original request when necessary. Applied-receipt recovery remains subject to current authority even after the original preview expiry.

Current limits are 20 steps, a 256 KB preparation body, 200 review effects, a 256 KB serialized effect set and 100 unexpired prepared plans per actor. These bounds are review and runtime limits, not scheduling guarantees. No background workflow resumes or commits a plan automatically. Existing notifications follow their established preferences and delivery service after the local transaction; this batch mechanism adds no new client-send or provider-write capability.

Database backup includes the preview table. Restore invalidates saved change sets together with credentials and access artifacts; it does not revive prepared authority. Existing committed receipts and audits remain historical evidence. Authenticate, read the restored state and prepare a new plan after the normal restore/reconciliation procedure.
