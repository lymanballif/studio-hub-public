import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  agentWorkflowNames,
  type AgentSpecialistRole,
  type AgentRun,
  type AgentRunDetail,
  type AgentRunError,
  type AgentRunInput,
  type AgentRunOutcome,
  type AgentRunReport,
  type AgentRunStatus,
  type AgentWorkflowName,
  type GrantReservation,
} from "../../shared/agent-runs.js";
import type { PreparedChangeSet } from "../../shared/ontology-actions.js";
import type { Person, Receipt, StudioState } from "../../shared/types.js";
import { canProject, DomainError } from "../domain.js";
import {
  normalizePreparedSteps,
  preparedActionVersions,
  preparedStepInputSchema,
} from "../ontology/actions.js";
import {
  contentDigest,
  prepareChangeSetSchema,
  simulateChangeSet,
} from "../ontology/change-sets.js";
import { projectContext } from "../ontology/project-context.js";
import { ontologyVersion } from "../ontology/registry.js";
import type { AuthorizedGrant, GrantStore } from "./grants.js";
import { preparedInputScope, preparedPlanScope } from "./scope.js";
import {
  AgentProviderError,
  type AgentProvider,
  type PreparedProviderRequest,
  type ProviderResponse,
  type PreparedToolProviderRequest,
  type ToolProviderMessage,
  type ToolProviderResponse,
} from "./provider.js";
import { agentPlanningTools, executePlanningTool } from "./tool-executor.js";
import { transitionAgentRun } from "./run-state.js";
import {
  dispatchTransition,
  effectTransition,
  type EffectState,
} from "./ledger-state.js";
import {
  coordinationInputSchema,
  mergeSpecialistPlans,
  specialistActions,
  specialistTask,
} from "./coordination.js";
import { deliveryInputSchema, deliverySteps } from "./studio-workflows.js";

export interface AgentRunTransaction {
  read(): StudioState;
  inspectPrepared(
    actor: Person,
    principal: string,
    id: string,
  ): PreparedChangeSet & {
    evidence: { type: "Source" | "Review"; id: string; version: number }[];
    operationalProjection: boolean;
    requiresHumanReview?: boolean;
  };
  prepare(
    actor: Person,
    principal: string,
    input: unknown,
    options?: {
      operationalProjection?: boolean;
      requiresHumanReview?: boolean;
    },
  ): PreparedChangeSet;
  getPrepared(actor: Person, principal: string, id: string): PreparedChangeSet;
  commit(
    actor: Person,
    principal: string,
    input: unknown,
  ): { state: StudioState; receipt: Receipt };
  commitReviewed?(
    actor: Person,
    principal: string,
    input: unknown,
  ): { state: StudioState; receipt: Receipt };
}
export interface AgentRunOwner {
  transactAgentRun<T>(work: (tx: AgentRunTransaction) => T): Promise<T>;
}
/** The HTTP boundary constructs this inside its current authenticated transaction. */
export interface AgentRunRequester {
  ownerUserId: string;
  actorId: string;
  grantId?: string;
  preparedPrincipal?: string;
}
const riskSchema = z
  .object({ projectId: z.string().trim().min(1).max(200) })
  .strict();
const intakeSchema = prepareChangeSetSchema.extend({
  steps: z.array(preparedStepInputSchema).min(1).max(20),
  evidence: prepareChangeSetSchema.shape.evidence.unwrap().max(0).default([]),
});
const applySchema = z
  .object({
    planId: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const projectAgentSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    task: z.string().trim().min(1).max(2000),
    model: z.string().trim().min(1).max(200),
    maxOutputTokens: z.number().int().min(1).max(4000).default(1500),
  })
  .strict();
const projectPlanAgentV1Schema = projectAgentSchema.extend({
  maxOutputTokens: z.number().int().min(1).max(4000).default(2000),
  maxTurns: z.number().int().min(1).max(4).default(4),
  maxToolCalls: z.number().int().min(1).max(8).default(8),
  maxPlanSteps: z.number().int().min(1).max(6).default(6),
});
const projectPlanAgentSchema = projectPlanAgentV1Schema.extend({
  maxTurns: z.number().int().min(1).max(12).default(4),
  maxToolCalls: z.number().int().min(1).max(12).default(8),
  maxPlanSteps: z.number().int().min(1).max(20).default(6),
});
const planningSchemaFor = (version: number) =>
  version === 1 ? projectPlanAgentV1Schema : projectPlanAgentSchema;
const approveSchema = z
  .object({
    planId: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: z.string().min(8).max(200),
  })
  .strict();
/** Discovery serializes the executable validators; per-action payload details
 * remain in the canonical ontology action catalog and normalizer. */
export const agentWorkflowInputSchemas = {
  "project-risk": riskSchema,
  "intake-prepare": intakeSchema,
  "apply-prepared": applySchema,
  "project-agent": projectAgentSchema,
  "project-plan-agent": projectPlanAgentSchema,
  "project-coordination": coordinationInputSchema,
  "delivery-prepare": deliveryInputSchema,
};
const definition = (
  name: AgentWorkflowName,
  description: string,
  effect: string,
) => ({
  name,
  version: 1,
  description,
  effect,
  providerCalls: 0 as const,
  recurrence: false as const,
  inputSchema: z.toJSONSchema(agentWorkflowInputSchemas[name], {
    io: "input",
    unrepresentable: "any",
  }),
  result: {
    kind:
      name === "intake-prepare"
        ? "prepared"
        : name === "apply-prepared"
          ? "applied"
          : "project-risk",
    status: name === "intake-prepare" ? "waiting-review" : "succeeded",
    studioChanges: name === "apply-prepared",
  },
});
export const agentWorkflowDefinitions: Array<{
  name: AgentWorkflowName;
  version: number;
  description: string;
  effect: string;
  providerCalls: number;
  recurrence: false;
  inputSchema: ReturnType<typeof definition>["inputSchema"];
  result: { kind: string; status: string; studioChanges: boolean };
}> = [
  definition(
    "project-risk",
    "Evaluate current permission-filtered project context.",
    "Read only; no external model or network calls.",
  ),
  definition(
    "intake-prepare",
    "Prepare a bounded internal work plan for review.",
    "Stores a preview; never applies its changes.",
  ),
  definition(
    "apply-prepared",
    "Apply exactly one already prepared plan under a scoped standing grant.",
    "Atomic local changes; existing notification preferences still apply.",
  ),
  {
    name: "project-agent" as const,
    version: 1,
    description:
      "Analyze current operational project context with a bounded external provider call.",
    effect: "Returns structured recommendations; never applies studio changes.",
    providerCalls: 1 as const,
    recurrence: false as const,
    inputSchema: z.toJSONSchema(projectAgentSchema, {
      io: "input",
      unrepresentable: "any",
    }),
    result: {
      kind: "project-agent",
      status: "succeeded",
      studioChanges: false,
    },
  },
];
// Preserve the serialized v1 definition so queued runs, checkpoints and saved
// reviews remain executable under their original contract after this upgrade.
const legacyPlanningDefinition: (typeof agentWorkflowDefinitions)[number] = {
  name: "project-plan-agent",
  version: 1,
  description:
    "Use bounded project tools to prepare exact changes for signed-in human review.",
  effect:
    "Reads one project and stores a review-only plan; the model cannot apply changes.",
  providerCalls: 4,
  recurrence: false,
  inputSchema: z.toJSONSchema(projectPlanAgentV1Schema, {
    io: "input",
    unrepresentable: "any",
  }),
  result: { kind: "prepared", status: "waiting-review", studioChanges: false },
};
agentWorkflowDefinitions.push({
  name: "project-plan-agent",
  version: 2,
  description:
    "Search the permitted project and prepare bounded changes for signed-in human review.",
  effect:
    "Searches one project and stores a review-only plan; the model cannot apply changes.",
  providerCalls: 12,
  recurrence: false,
  inputSchema: z.toJSONSchema(projectPlanAgentSchema, {
    io: "input",
    unrepresentable: "any",
  }),
  result: { kind: "prepared", status: "waiting-review", studioChanges: false },
});
agentWorkflowDefinitions.push(
  {
    name: "project-coordination",
    version: 1,
    description:
      "Coordinate two or three scoped planning specialists and combine their proposals for human review.",
    effect:
      "Atomically reserves child work, rejects conflicts and prepares one review-only plan. No specialist may approve its own work.",
    providerCalls: 36,
    recurrence: false,
    inputSchema: z.toJSONSchema(coordinationInputSchema, {
      io: "input",
      unrepresentable: "any",
    }),
    result: {
      kind: "prepared",
      status: "waiting-review",
      studioChanges: false,
    },
  },
  {
    name: "delivery-prepare",
    version: 1,
    description:
      "Prepare linked delivery packages, assignments, review dates and optional project scheduling.",
    effect:
      "Prepares up to twenty domain-validated changes for signed-in human review; never applies them.",
    providerCalls: 0,
    recurrence: false,
    inputSchema: z.toJSONSchema(deliveryInputSchema, {
      io: "input",
      unrepresentable: "any",
    }),
    result: {
      kind: "prepared",
      status: "waiting-review",
      studioChanges: false,
    },
  },
);
const registryKey = (name: AgentWorkflowName, version: number) =>
  `${name}:${version}`;
const registry = new Map(
  [...agentWorkflowDefinitions, legacyPlanningDefinition].map((item) => [
    registryKey(item.name, item.version),
    {
      ...item,
      digest: contentDigest({
        ...item,
        ontologyVersion,
        actionVersions: preparedActionVersions,
      }),
    },
  ]),
);
const activeRegistry = new Map(
  agentWorkflowDefinitions.map((item) => [
    item.name,
    registry.get(registryKey(item.name, item.version))!,
  ]),
);
const inputSchema = z
  .object({
    grantId: z.string().uuid(),
    workflow: z.enum(agentWorkflowNames),
    input: z.unknown(),
    requestKey: z.string().trim().min(8).max(200),
  })
  .strict();
const bounded = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new DomainError(
      400,
      "Provide valid bounded workflow input.",
      "AGENT_RUN_INPUT_INVALID",
    );
  return result.data;
};
type Scope = Omit<GrantReservation, "runId" | "workflow">;
type Body = {
  input: unknown;
  scope: Scope;
  planPrincipal?: string;
  outcome?: AgentRunOutcome;
  error?: AgentRunError;
  startedAt?: string;
  finishedAt?: string;
  evidence?: unknown;
  planning?: {
    revision: number;
    actorHash: string;
    asOfDate: string;
    timezone: string;
    toolCalls: number;
    cursorSecret?: string;
  };
  coordination?: {
    revision: number;
    actorHash: string;
    asOfDate: string;
    timezone: string;
  };
  approvalKey?: string;
};
type Row = {
  id: string;
  grant_id: string;
  owner_user_id: string;
  owner_person_id: string;
  root_id: string;
  workflow: AgentWorkflowName;
  workflow_version: number;
  definition_digest: string;
  epoch: string;
  status: AgentRunStatus;
  request_key: string;
  payload_digest: string;
  body: string;
  created_at: number;
  updated_at: number;
  attempts: number;
  max_attempts: number;
  next_attempt_at: number;
  lease_owner: string | null;
  lease_until: number | null;
  fence: number;
};
type Claim = { id: string; fence: number; owner: string };
type ChildLink = {
  parent_run_id: string;
  child_run_id: string;
  role: AgentSpecialistRole;
  child_index: number;
};
type DispatchRow = {
  id: string;
  run_id: string;
  status: "dispatching" | "completed" | "uncertain" | "late";
  provider: "openrouter";
  model: string;
  epoch: string;
  actor_hash: string;
  as_of_revision: number;
  request_digest: string;
  request_body: string;
  response_body: string | null;
  started_at: number;
  completed_at: number | null;
  error_code: string | null;
};
type Dispatch = { id: string; claim: Claim; prepared: PreparedProviderRequest };
type ToolTurnRow = Omit<DispatchRow, "request_body"> & {
  turn_index: number;
  request_body: string;
  tool_result_body: string | null;
};
type ToolDispatch = {
  id: string;
  claim: Claim;
  prepared: PreparedToolProviderRequest;
};
class LeaseLost extends Error {}
/** Explicitly safe only because every effect transaction has rolled back. */
export class RetryableAgentRunError extends Error {}
const iso = (at: number) => new Date(at).toISOString();
const unavailable = (): never => {
  throw new DomainError(404, "Agent run unavailable.", "AGENT_RUN_UNAVAILABLE");
};

/** Durable worker. Claiming and executing are separate transactions;
 * all studio changes, their receipts, effect completion and terminal run state
 * share one synchronous transaction. Provider analysis uses a separate durable
 * send marker and never repeats an ambiguous external dispatch. */
export function createAgentRuns({
  db,
  owner,
  grants,
  provider,
  now = () => new Date(),
  workerId = randomUUID(),
  leaseMs = 30_000,
  providerLeaseMs = 90_000,
  testHooks,
}: {
  db: DatabaseSync;
  owner: AgentRunOwner;
  grants: GrantStore;
  now?: () => Date;
  workerId?: string;
  leaseMs?: number;
  provider?: AgentProvider;
  providerLeaseMs?: number;
  testHooks?: {
    afterClaim?: (claim: Readonly<Claim>) => Promise<void> | void;
    afterEffect?: (runId: string) => void;
    afterProviderDispatch?: (id: string) => Promise<void> | void;
    afterPlanningRound?: (runId: string) => Promise<void> | void;
  };
}) {
  let closed = false;
  if (!Number.isInteger(leaseMs) || leaseMs < 100 || leaseMs > 300_000)
    throw new Error("Invalid worker lease duration");
  if (
    !Number.isInteger(providerLeaseMs) ||
    providerLeaseMs < 100 ||
    providerLeaseMs > 300_000
  )
    throw new Error("Invalid provider lease duration");
  db.exec(`CREATE TABLE IF NOT EXISTS helm_agent_workflow_definitions(name TEXT NOT NULL,version INTEGER NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(name,version));
    CREATE TABLE IF NOT EXISTS helm_agent_runs(id TEXT PRIMARY KEY,grant_id TEXT NOT NULL,owner_user_id TEXT NOT NULL,owner_person_id TEXT NOT NULL,root_id TEXT NOT NULL,workflow TEXT NOT NULL,workflow_version INTEGER NOT NULL,definition_digest TEXT NOT NULL,epoch TEXT NOT NULL,status TEXT NOT NULL,request_key TEXT NOT NULL,payload_digest TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,max_attempts INTEGER NOT NULL DEFAULT 3,next_attempt_at INTEGER NOT NULL,lease_owner TEXT,lease_until INTEGER,fence INTEGER NOT NULL DEFAULT 0,UNIQUE(grant_id,request_key));
    CREATE INDEX IF NOT EXISTS helm_agent_run_due ON helm_agent_runs(status,next_attempt_at,lease_until);
    CREATE INDEX IF NOT EXISTS helm_agent_run_owner ON helm_agent_runs(owner_user_id,created_at);
    CREATE TABLE IF NOT EXISTS helm_agent_run_steps(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,step_key TEXT NOT NULL,step_index INTEGER NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,started_at TEXT,finished_at TEXT,error TEXT,UNIQUE(run_id,step_key));
    CREATE TABLE IF NOT EXISTS helm_agent_run_events(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,created_at INTEGER NOT NULL,type TEXT NOT NULL,message TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS helm_agent_run_event_order ON helm_agent_run_events(run_id,created_at);
    CREATE TABLE IF NOT EXISTS helm_agent_effects(id TEXT PRIMARY KEY,run_id TEXT NOT NULL UNIQUE,step_key TEXT NOT NULL,status TEXT NOT NULL,idempotency_key TEXT NOT NULL UNIQUE,receipt_id TEXT,body TEXT NOT NULL,created_at INTEGER NOT NULL,completed_at INTEGER);
    CREATE TABLE IF NOT EXISTS helm_agent_provider_dispatches(id TEXT PRIMARY KEY,run_id TEXT NOT NULL UNIQUE,status TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,epoch TEXT NOT NULL,actor_hash TEXT NOT NULL,as_of_revision INTEGER NOT NULL,request_digest TEXT NOT NULL,request_body TEXT NOT NULL,response_body TEXT,started_at INTEGER NOT NULL,completed_at INTEGER,error_code TEXT);
    CREATE TABLE IF NOT EXISTS helm_agent_tool_turns(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,turn_index INTEGER NOT NULL,status TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,epoch TEXT NOT NULL,actor_hash TEXT NOT NULL,as_of_revision INTEGER NOT NULL,request_digest TEXT NOT NULL,request_body TEXT NOT NULL,response_body TEXT,tool_result_body TEXT,started_at INTEGER NOT NULL,completed_at INTEGER,error_code TEXT,UNIQUE(run_id,turn_index));
    CREATE TABLE IF NOT EXISTS helm_agent_run_children(parent_run_id TEXT NOT NULL,child_run_id TEXT NOT NULL UNIQUE,role TEXT NOT NULL,child_index INTEGER NOT NULL,PRIMARY KEY(parent_run_id,role));`);
  for (const item of registry.values())
    db.prepare(
      "INSERT OR IGNORE INTO helm_agent_workflow_definitions(name,version,digest,body) VALUES(?,?,?,?)",
    ).run(item.name, item.version, item.digest, JSON.stringify(item));
  const transactionRequired = () => {
    if (db.isTransaction === false)
      throw new Error("Agent run operation requires owner transaction");
  };
  const epoch = () => grants.executionEpoch();
  const read = (id: string) =>
    db.prepare("SELECT * FROM helm_agent_runs WHERE id=?").get(id) as
      | Row
      | undefined;
  const dispatchFor = (id: string) =>
    db
      .prepare("SELECT * FROM helm_agent_provider_dispatches WHERE run_id=?")
      .get(id) as DispatchRow | undefined;
  const toolTurns = (id: string) =>
    db
      .prepare(
        "SELECT * FROM helm_agent_tool_turns WHERE run_id=? ORDER BY turn_index",
      )
      .all(id) as ToolTurnRow[];
  const children = (id: string) =>
    db
      .prepare(
        "SELECT * FROM helm_agent_run_children WHERE parent_run_id=? ORDER BY child_index",
      )
      .all(id) as ChildLink[];
  const parentOf = (id: string) =>
    (
      db
        .prepare(
          "SELECT parent_run_id FROM helm_agent_run_children WHERE child_run_id=?",
        )
        .get(id) as { parent_run_id: string } | undefined
    )?.parent_run_id;
  const event = (id: string, type: string, message: string) =>
    db
      .prepare(
        "INSERT INTO helm_agent_run_events(id,run_id,created_at,type,message) VALUES(?,?,?,?,?)",
      )
      .run(randomUUID(), id, now().getTime(), type, message);
  const publicRun = (row: Row): AgentRun => {
    const body = JSON.parse(row.body) as Body;
    return {
      ...(parentOf(row.id) ? { parentRunId: parentOf(row.id) } : {}),
      ...(row.workflow === "project-coordination"
        ? {
            coordination: {
              specialists: children(row.id).map((child) => ({
                runId: child.child_run_id,
                role: child.role,
                status: read(child.child_run_id)?.status ?? "blocked",
              })),
              maxPlanSteps: bounded(coordinationInputSchema, body.input)
                .maxPlanSteps,
            },
          }
        : {}),
      id: row.id,
      grantId: row.grant_id,
      workflow: row.workflow,
      workflowVersion: row.workflow_version,
      status: row.status,
      projectIds: body.scope.projectIds,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextAttemptAt: iso(row.next_attempt_at),
      ...(body.startedAt ? { startedAt: body.startedAt } : {}),
      ...(body.finishedAt ? { finishedAt: body.finishedAt } : {}),
      ...(body.error ? { error: body.error } : {}),
      ...(body.outcome ? { outcome: body.outcome } : {}),
      ...(row.workflow === "project-plan-agent"
        ? {
            toolProgress: {
              turns: toolTurns(row.id).length,
              maxTurns: bounded(
                planningSchemaFor(row.workflow_version),
                body.input,
              ).maxTurns,
              toolCalls: body.planning?.toolCalls ?? 0,
              maxToolCalls: bounded(
                planningSchemaFor(row.workflow_version),
                body.input,
              ).maxToolCalls,
              maxPlanSteps: bounded(
                planningSchemaFor(row.workflow_version),
                body.input,
              ).maxPlanSteps,
            },
          }
        : {}),
    };
  };
  function authorizeRequester(
    requester: AgentRunRequester,
    grant: AuthorizedGrant,
  ) {
    if (
      requester.ownerUserId !== grant.owner.userId ||
      requester.actorId !== grant.actor.id ||
      (requester.grantId && requester.grantId !== grant.grant.id)
    )
      return unavailable();
  }
  function authorizeRow(
    tx: AgentRunTransaction,
    row: Row,
    requester?: AgentRunRequester,
  ) {
    if (
      requester &&
      (row.owner_user_id !== requester.ownerUserId ||
        row.owner_person_id !== requester.actorId ||
        (requester.grantId && requester.grantId !== row.grant_id))
    )
      return unavailable();
    if (row.epoch !== epoch())
      throw new DomainError(
        409,
        "Execution epoch changed. Create a new delegation and run.",
        "AGENT_RUN_EPOCH_CHANGED",
      );
    const authorized = grants.authorize(row.grant_id, tx.read());
    if (
      authorized.owner.userId !== row.owner_user_id ||
      authorized.actor.id !== row.owner_person_id ||
      authorized.rootId !== row.root_id
    )
      return unavailable();
    if (requester) authorizeRequester(requester, authorized);
    const body = JSON.parse(row.body) as Body;
    grants.assertScope(authorized.grant, {
      workflow: row.workflow,
      ...body.scope,
    });
    return authorized;
  }
  function assertDefinition(row: Row) {
    const executable = registry.get(
        registryKey(row.workflow, row.workflow_version),
      ),
      stored = db
        .prepare(
          "SELECT digest FROM helm_agent_workflow_definitions WHERE name=? AND version=?",
        )
        .get(row.workflow, row.workflow_version) as
        | { digest: string }
        | undefined;
    if (
      !executable ||
      executable.version !== row.workflow_version ||
      executable.digest !== row.definition_digest ||
      stored?.digest !== row.definition_digest
    )
      throw new DomainError(
        409,
        "This workflow version is unavailable. Execution is paused.",
        "AGENT_RUN_VERSION_UNAVAILABLE",
      );
  }
  function authorizeReadRow(
    tx: AgentRunTransaction,
    row: Row,
    requester: AgentRunRequester,
  ): boolean {
    try {
      authorizeRow(tx, row, requester);
      return true;
    } catch (error) {
      // A currently authenticated account owner retains operational control of
      // its stopped runs. A revoked bearer credential never gets this fallback.
      if (
        requester.grantId ||
        !(error instanceof DomainError) ||
        ![
          "AGENT_GRANT_REVOKED",
          "AGENT_GRANT_EXPIRED",
          "AGENT_GRANT_EPOCH_CHANGED",
          "AGENT_RUN_EPOCH_CHANGED",
        ].includes(error.code ?? "")
      )
        throw error;
      if (
        row.owner_user_id !== requester.ownerUserId ||
        row.owner_person_id !== requester.actorId
      )
        return unavailable();
      const state = tx.read(),
        actor = state.people.find(
          (item) => item.id === requester.actorId && item.active !== false,
        ),
        body = JSON.parse(row.body) as Body;
      if (
        !actor ||
        !body.scope.projectIds.every(
          (id) =>
            state.projects.some((project) => project.id === id) &&
            canProject(actor, id),
        )
      )
        return unavailable();
      return false;
    }
  }
  function scopeForPlan(
    state: StudioState,
    plan: Pick<PreparedChangeSet, "steps"> & {
      evidence?: { type: "Source" | "Review"; id: string }[];
    },
    allowedProjectIds: readonly string[],
  ): Scope {
    return preparedPlanScope(state, plan, allowedProjectIds);
  }
  function inspectPlan(
    tx: AgentRunTransaction,
    actor: Person,
    principal: string,
    id: string,
  ) {
    try {
      return tx.inspectPrepared(actor, principal, id);
    } catch (error) {
      if (error instanceof DomainError)
        throw new DomainError(
          404,
          "Prepared plan unavailable for this run.",
          "AGENT_RUN_PLAN_UNAVAILABLE",
        );
      throw error;
    }
  }
  function details(row: Row, includeOutcome = true): AgentRunDetail {
    const steps = db
      .prepare(
        "SELECT * FROM helm_agent_run_steps WHERE run_id=? ORDER BY step_index,id",
      )
      .all(row.id) as {
      id: string;
      step_key: string;
      step_index: number;
      status: AgentRunStatus;
      attempts: number;
      started_at: string | null;
      finished_at: string | null;
      error: string | null;
    }[];
    const events = db
      .prepare(
        "SELECT * FROM helm_agent_run_events WHERE run_id=? ORDER BY created_at,rowid LIMIT 100",
      )
      .all(row.id) as {
      id: string;
      type: string;
      created_at: number;
      message: string;
    }[];
    const result = publicRun(row);
    if (!includeOutcome) delete result.outcome;
    return {
      ...result,
      steps: steps.map((step) => ({
        id: step.id,
        key: step.step_key,
        index: step.step_index,
        status: step.status,
        attempts: step.attempts,
        ...(step.started_at ? { startedAt: step.started_at } : {}),
        ...(step.finished_at ? { finishedAt: step.finished_at } : {}),
        ...(step.error
          ? { error: JSON.parse(step.error) as AgentRunError }
          : {}),
      })),
      events: events.map((item) => ({
        id: item.id,
        type: item.type,
        createdAt: iso(item.created_at),
        message: item.message,
      })),
    };
  }
  function getTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    id: string,
  ) {
    transactionRequired();
    const row = read(id);
    if (!row) return unavailable();
    return details(row, authorizeReadRow(tx, row, requester));
  }
  function listTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    filter: { grantId?: string; limit?: number } = {},
  ): AgentRun[] {
    transactionRequired();
    const limit = Math.min(100, Math.max(1, Math.trunc(filter.limit ?? 50)));
    if (!Number.isFinite(limit))
      throw new DomainError(400, "Invalid run limit.");
    const grantId = requester.grantId ?? filter.grantId;
    if (
      requester.grantId &&
      filter.grantId &&
      requester.grantId !== filter.grantId
    )
      return [];
    const rows = db
      .prepare(
        `SELECT * FROM helm_agent_runs WHERE owner_user_id=? AND owner_person_id=?${grantId ? " AND grant_id=?" : ""} ORDER BY created_at DESC,id DESC LIMIT ?`,
      )
      .all(
        requester.ownerUserId,
        requester.actorId,
        ...(grantId ? [grantId] : []),
        limit,
      ) as Row[];
    return rows.flatMap((row) => {
      try {
        const includeOutcome = authorizeReadRow(tx, row, requester),
          result = publicRun(row);
        if (!includeOutcome) delete result.outcome;
        return [result];
      } catch (error) {
        if (error instanceof DomainError) return [];
        throw error;
      }
    });
  }
  function enqueueTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    raw: AgentRunInput | unknown,
  ): AgentRunDetail {
    transactionRequired();
    const input = bounded(inputSchema, raw),
      state = tx.read(),
      authorized = grants.authorize(input.grantId, state);
    authorizeRequester(requester, authorized);
    if (Buffer.byteLength(JSON.stringify(input)) > 128_000)
      throw new DomainError(413, "Workflow input is too large.");
    const payloadDigest = contentDigest({
      workflow: input.workflow,
      input: input.input,
    });
    const existing = db
      .prepare(
        "SELECT * FROM helm_agent_runs WHERE grant_id=? AND request_key=?",
      )
      .get(input.grantId, input.requestKey) as Row | undefined;
    if (existing) {
      authorizeRow(tx, existing, requester);
      if (existing.payload_digest !== payloadDigest)
        throw new DomainError(
          409,
          "This request key already identifies another run.",
          "AGENT_RUN_IDEMPOTENCY_CONFLICT",
        );
      return details(existing);
    }
    const id = randomUUID(),
      at = now().getTime(),
      executable = activeRegistry.get(input.workflow)!;
    let normalized: unknown,
      scope: Scope,
      principal: string | undefined,
      keys: string[];
    if (input.workflow === "project-coordination") {
      const candidate = bounded(coordinationInputSchema, input.input);
      scope = {
        projectIds: [candidate.projectId],
        actions: [...authorized.grant.allowedActions].sort(),
        steps: candidate.maxPlanSteps,
      };
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...scope,
      });
      grants.assertProviderScope(authorized.grant, {
        provider: "openrouter",
        model: candidate.model,
      });
      if (
        !authorized.grant.workflows.includes("project-plan-agent") ||
        authorized.grant.maxDepth < 1 ||
        candidate.specialists.some(
          (item) =>
            !specialistActions[item.role].some((action) =>
              scope.actions.includes(action),
            ),
        )
      )
        throw new DomainError(
          403,
          "Coordination requires explicitly delegated specialist actions and depth.",
          "AGENT_COORDINATION_SCOPE_DENIED",
        );
      normalized = candidate;
      principal = authorized.principal;
      keys = ["combine-specialists"];
    } else if (input.workflow === "delivery-prepare") {
      const candidate = bounded(deliveryInputSchema, input.input),
        steps = deliverySteps(candidate);
      scope = preparedInputScope(state, steps, authorized.grant.projectIds);
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...scope,
      });
      if (candidate.expectedRevision !== state.revision)
        throw new DomainError(
          409,
          "Read the current studio revision before preparing delivery work.",
          "AGENT_RUN_STALE_INPUT",
        );
      const simulation = simulateChangeSet(
        state,
        authorized.actor,
        steps,
        id,
        now(),
      );
      scope = scopeForPlan(
        simulation.state,
        { steps: simulation.steps },
        authorized.grant.projectIds,
      );
      normalized = candidate;
      principal = authorized.principal;
      keys = steps.map((step) => step.key);
    } else if (input.workflow === "project-plan-agent") {
      const candidate = bounded(projectPlanAgentSchema, input.input);
      scope = {
        projectIds: [candidate.projectId],
        actions: [...authorized.grant.allowedActions].sort(),
        steps:
          candidate.maxTurns + candidate.maxToolCalls + candidate.maxPlanSteps,
      };
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...scope,
      });
      if (!scope.actions.length)
        throw new DomainError(
          403,
          "Planning requires explicit action scope.",
          "AGENT_GRANT_SCOPE_DENIED",
        );
      grants.assertProviderScope(authorized.grant, {
        provider: "openrouter",
        model: candidate.model,
      });
      const availability = provider?.availability();
      if (
        !availability?.enabled ||
        !availability.models.includes(candidate.model) ||
        !provider?.prepareTools ||
        !provider.executeTools
      )
        throw new DomainError(
          503,
          "The configured planning provider is unavailable.",
          "AGENT_PROVIDER_UNAVAILABLE",
        );
      projectContext(
        state,
        { ...authorized.actor, financeAccess: false },
        candidate.projectId,
        { selfIdentity: false, limit: 1 },
      );
      normalized = candidate;
      principal = authorized.principal;
      keys = ["project-planning"];
    } else if (input.workflow === "project-agent") {
      const candidate = bounded(projectAgentSchema, input.input);
      scope = { projectIds: [candidate.projectId], actions: [], steps: 1 };
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...scope,
      });
      grants.assertProviderScope(authorized.grant, {
        provider: "openrouter",
        model: candidate.model,
      });
      const availability = provider?.availability();
      if (
        !availability?.enabled ||
        !availability.models.includes(candidate.model)
      )
        throw new DomainError(
          503,
          "The configured analysis provider or model is unavailable.",
          "AGENT_PROVIDER_UNAVAILABLE",
        );
      projectContext(
        state,
        { ...authorized.actor, financeAccess: false },
        candidate.projectId,
        { selfIdentity: false, limit: 1 },
      );
      normalized = candidate;
      keys = ["provider-analysis"];
    } else if (input.workflow === "project-risk") {
      normalized = bounded(riskSchema, input.input);
      const projectId = (normalized as z.infer<typeof riskSchema>).projectId;
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        projectIds: [projectId],
        actions: [],
        steps: 1,
      });
      projectContext(
        state,
        { ...authorized.actor, financeAccess: false },
        projectId,
        { selfIdentity: false, limit: 1 },
      );
      scope = { projectIds: [projectId], actions: [], steps: 1 };
      keys = ["project-context"];
    } else if (input.workflow === "intake-prepare") {
      const candidate = bounded(intakeSchema, input.input),
        steps = normalizePreparedSteps(candidate.steps);
      const preflight = preparedInputScope(
        state,
        steps,
        authorized.grant.projectIds,
      );
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...preflight,
      });
      if (candidate.expectedRevision !== state.revision)
        throw new DomainError(
          409,
          "Read the current studio revision before starting a plan.",
          "AGENT_RUN_STALE_INPUT",
        );
      const simulation = simulateChangeSet(
        state,
        authorized.actor,
        steps,
        id,
        now(),
      );
      scope = scopeForPlan(
        simulation.state,
        { steps: simulation.steps },
        authorized.grant.projectIds,
      );
      normalized = { ...candidate, steps };
      keys = steps.map((step) => step.key);
      principal = authorized.principal;
    } else {
      const candidate = bounded(applySchema, input.input);
      let inspection: ReturnType<AgentRunTransaction["inspectPrepared"]>;
      principal = authorized.principal;
      try {
        inspection = inspectPlan(
          tx,
          authorized.actor,
          principal,
          candidate.planId,
        );
      } catch (error) {
        if (
          !(error instanceof DomainError) ||
          error.status !== 404 ||
          requester.grantId ||
          !requester.preparedPrincipal
        )
          throw error;
        principal = requester.preparedPrincipal;
        inspection = inspectPlan(
          tx,
          authorized.actor,
          principal,
          candidate.planId,
        );
      }
      if (inspection.requiresHumanReview)
        throw new DomainError(
          403,
          "This plan requires its signed-in review action.",
          "CHANGE_SET_HUMAN_REVIEW_REQUIRED",
        );
      scope = scopeForPlan(state, inspection, authorized.grant.projectIds);
      grants.assertScope(authorized.grant, {
        workflow: input.workflow,
        ...scope,
      });
      const plan = tx.getPrepared(
        authorized.actor,
        principal,
        candidate.planId,
      );
      if (plan.digest !== candidate.digest)
        throw new DomainError(
          409,
          "The prepared plan no longer matches this request.",
          "AGENT_RUN_PLAN_CHANGED",
        );
      normalized = candidate;
      keys = plan.steps.map((step) => step.key);
    }
    grants.assertScope(authorized.grant, {
      workflow: input.workflow,
      ...scope,
    });
    grants.reserve(input.grantId, state, {
      runId: id,
      workflow: input.workflow,
      ...scope,
    });
    const body: Body = {
      input: normalized,
      scope,
      ...(principal ? { planPrincipal: principal } : {}),
      ...(input.workflow === "project-coordination"
        ? {
            coordination: {
              revision: state.revision,
              actorHash: contentDigest(authorized.actor),
              asOfDate: state.studio.today,
              timezone: state.studio.timezone,
            },
          }
        : {}),
      ...(input.workflow === "project-plan-agent"
        ? {
            planning: {
              revision: state.revision,
              actorHash: contentDigest(authorized.actor),
              asOfDate: state.studio.today,
              timezone: state.studio.timezone,
              toolCalls: 0,
              cursorSecret: randomBytes(32).toString("hex"),
            },
          }
        : {}),
    };
    db.prepare(
      "INSERT INTO helm_agent_runs(id,grant_id,owner_user_id,owner_person_id,root_id,workflow,workflow_version,definition_digest,epoch,status,request_key,payload_digest,body,created_at,updated_at,next_attempt_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      input.grantId,
      authorized.owner.userId,
      authorized.actor.id,
      authorized.rootId,
      input.workflow,
      executable.version,
      executable.digest,
      epoch(),
      "queued",
      input.requestKey,
      payloadDigest,
      JSON.stringify(body),
      at,
      at,
      at,
    );
    keys.forEach((key, index) =>
      db
        .prepare(
          "INSERT INTO helm_agent_run_steps(id,run_id,step_key,step_index,status) VALUES(?,?,?,?,?)",
        )
        .run(randomUUID(), id, key, index + 1, "queued"),
    );
    if (
      [
        "intake-prepare",
        "apply-prepared",
        "delivery-prepare",
        "project-coordination",
      ].includes(input.workflow)
    )
      db.prepare(
        "INSERT INTO helm_agent_effects(id,run_id,step_key,status,idempotency_key,body,created_at) VALUES(?,?,?,?,?,?,?)",
      ).run(
        randomUUID(),
        id,
        input.workflow,
        "pending",
        `agent-run:${id}`,
        JSON.stringify({ workflow: input.workflow }),
        at,
      );
    if (input.workflow === "project-coordination") {
      const candidate = bounded(coordinationInputSchema, normalized);
      for (const [index, specialist] of candidate.specialists.entries()) {
        const allowance = grants.remaining(input.grantId, state),
          maxPlanSteps = Math.min(
            candidate.maxSpecialistPlanSteps,
            candidate.maxPlanSteps,
          ),
          logicalSteps =
            candidate.maxTurns + candidate.maxToolCalls + maxPlanSteps;
        if (
          allowance.calls < 1 ||
          allowance.inputBytes < 1 ||
          allowance.outputTokens < candidate.maxOutputTokens
        )
          throw new DomainError(
            409,
            "The shared provider budget cannot start specialist work.",
            "AGENT_PROVIDER_BUDGET_EXHAUSTED",
          );
        const child = grants.delegate(input.grantId, state, {
          name: `${specialist.role} specialist`,
          projectIds: [candidate.projectId],
          workflows: ["project-plan-agent"],
          allowedActions: specialistActions[specialist.role].filter((action) =>
            authorized.grant.allowedActions.includes(action),
          ),
          expiresAt: authorized.grant.expiresAt,
          maxRuns: 1,
          maxSteps: logicalSteps,
          maxDepth: 0,
          providerPolicy: {
            provider: "openrouter",
            models: [candidate.model],
            maxCalls: Math.min(candidate.maxTurns, allowance.calls),
            maxInputBytes: Math.min(
              candidate.maxTurns * 64_000,
              allowance.inputBytes,
            ),
            maxOutputTokens: Math.min(
              candidate.maxTurns * candidate.maxOutputTokens,
              allowance.outputTokens,
            ),
          },
        });
        const run = enqueueTx(
          tx,
          {
            ownerUserId: requester.ownerUserId,
            actorId: requester.actorId,
            grantId: child.grant.id,
          },
          {
            grantId: child.grant.id,
            workflow: "project-plan-agent",
            requestKey: `coordination:${id}:${specialist.role}`,
            input: {
              projectId: candidate.projectId,
              task: specialistTask(
                candidate.task,
                specialist.role,
                specialist.task,
              ),
              model: candidate.model,
              maxTurns: candidate.maxTurns,
              maxToolCalls: candidate.maxToolCalls,
              maxPlanSteps,
              maxOutputTokens: candidate.maxOutputTokens,
            },
          },
        );
        // Child credentials are deliberately discarded. Only this immutable edge
        // binds specialist output to its coordinator; raw task text is private.
        db.prepare(
          "INSERT INTO helm_agent_run_children(parent_run_id,child_run_id,role,child_index) VALUES(?,?,?,?)",
        ).run(id, run.id, specialist.role, index + 1);
      }
      event(
        id,
        "specialists-queued",
        "Narrow specialist delegations and all run/step budgets were reserved atomically.",
      );
    }
    event(id, "queued", "Run queued with reserved delegation budgets.");
    return details(read(id)!);
  }
  function finish(
    row: Row,
    target: Exclude<AgentRunStatus, "queued" | "running">,
    body: Body,
    message: string,
    eventType: string = target,
  ) {
    const status = transitionAgentRun(row.status, {
      type: "finish",
      status: target,
    });
    const at = now().getTime();
    if (
      [
        "succeeded",
        "failed",
        "cancelled",
        "waiting-review",
        "uncertain",
      ].includes(status)
    )
      body.finishedAt = iso(at);
    db.prepare(
      "UPDATE helm_agent_runs SET status=?,body=?,updated_at=?,lease_owner=NULL,lease_until=NULL WHERE id=?",
    ).run(status, JSON.stringify(body), at, row.id);
    db.prepare(
      "UPDATE helm_agent_run_steps SET status=?,finished_at=?,error=? WHERE run_id=?",
    ).run(
      status,
      body.finishedAt ?? null,
      body.error ? JSON.stringify(body.error) : null,
      row.id,
    );
    event(row.id, eventType, message);
    if (
      row.workflow === "project-coordination" &&
      ["failed", "blocked", "paused", "uncertain", "cancelled"].includes(status)
    )
      stopChildren(row);
  }
  function cancelTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    id: string,
  ) {
    transactionRequired();
    const row = read(id);
    if (!row) return unavailable();
    const includeOutcome = authorizeReadRow(tx, row, requester);
    if (row.status === "cancelled") return details(row, includeOutcome);
    if (row.status === "succeeded")
      throw new DomainError(
        409,
        "This run has finished. Cancellation does not undo saved changes.",
        "AGENT_RUN_FINISHED",
      );
    return cancelRow(row, includeOutcome);
  }
  function stopChildren(row: Row) {
    for (const link of children(row.id)) {
      const child = read(link.child_run_id);
      if (
        child &&
        [
          "queued",
          "running",
          "waiting-review",
          "paused",
          "blocked",
          "failed",
        ].includes(child.status)
      )
        cancelRow(child);
    }
  }
  function cancelRow(row: Row, includeOutcome = true) {
    const id = row.id;
    if (
      dispatchFor(id) ||
      toolTurns(id).some((turn) => turn.status === "dispatching")
    ) {
      const body = JSON.parse(row.body) as Body;
      body.error = {
        code: "AGENT_PROVIDER_CANCELLED",
        message:
          "Stopped waiting. The provider request may have completed or incurred usage.",
      };
      finish(
        row,
        "uncertain",
        body,
        "Stopped waiting for a dispatched provider request; its outcome remains uncertain.",
      );
      db.prepare(
        "UPDATE helm_agent_provider_dispatches SET status=?,error_code='AGENT_PROVIDER_CANCELLED' WHERE run_id=? AND status='dispatching'",
      ).run(dispatchTransition("dispatching", { type: "interrupt" }), id);
      db.prepare(
        "UPDATE helm_agent_tool_turns SET status=?,error_code='AGENT_PROVIDER_CANCELLED' WHERE run_id=? AND status='dispatching'",
      ).run(dispatchTransition("dispatching", { type: "interrupt" }), id);
      return details(read(id)!, includeOutcome);
    }
    finish(
      row,
      "cancelled",
      JSON.parse(row.body),
      "Cancelled future execution. Existing prepared plans and saved effects remain.",
    );
    db.prepare(
      "UPDATE helm_agent_effects SET status=? WHERE run_id=? AND status='pending'",
    ).run(effectTransition("pending", "cancel"), id);
    return details(read(id)!, includeOutcome);
  }
  function retryTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    id: string,
  ) {
    transactionRequired();
    const row = read(id);
    if (!row) return unavailable();
    authorizeRow(tx, row, requester);
    assertDefinition(row);
    if (children(id).length || parentOf(id))
      throw new DomainError(
        409,
        "Start a fresh coordination request; linked specialist work cannot be retried separately.",
        "AGENT_COORDINATION_RETRY_UNAVAILABLE",
      );
    if (dispatchFor(id) || toolTurns(id).length)
      throw new DomainError(
        409,
        "A provider request was already dispatched. It cannot be sent again by retrying this run.",
        "AGENT_PROVIDER_RETRY_UNAVAILABLE",
      );
    if (
      !["failed", "blocked", "paused"].includes(row.status) ||
      row.attempts >= row.max_attempts
    )
      throw new DomainError(
        409,
        "This run cannot be retried. Start a newly reviewed request if appropriate.",
        "AGENT_RUN_RETRY_UNAVAILABLE",
      );
    const body = JSON.parse(row.body) as Body;
    delete body.error;
    delete body.finishedAt;
    const nextStatus = transitionAgentRun(row.status, { type: "retry" });
    db.prepare(
      "UPDATE helm_agent_runs SET status=?,body=?,updated_at=?,next_attempt_at=?,lease_owner=NULL,lease_until=NULL WHERE id=?",
    ).run(
      nextStatus,
      JSON.stringify(body),
      now().getTime(),
      now().getTime(),
      id,
    );
    db.prepare(
      "UPDATE helm_agent_run_steps SET status='queued',finished_at=NULL,error=NULL WHERE run_id=?",
    ).run(id);
    event(
      id,
      "queued",
      "Retry queued within the original attempt and delegation budgets.",
    );
    return details(read(id)!);
  }
  function errorResult(error: unknown): {
    status: "blocked" | "paused" | "failed";
    error: AgentRunError;
    retry: boolean;
  } {
    if (error instanceof DomainError)
      return {
        status:
          error.code === "AGENT_RUN_VERSION_UNAVAILABLE" ||
          error.code === "AGENT_RUN_EPOCH_CHANGED"
            ? "paused"
            : "blocked",
        error: {
          code: error.code ?? "AGENT_RUN_VALIDATION_FAILED",
          message:
            error.code === "AGENT_PLANNING_LIMIT_REACHED"
              ? "The bounded planning context is full. Start a new request with narrower searches."
              : "Run cannot proceed with its current authority or reviewed inputs.",
        },
        retry: false,
      };
    const retry =
      error instanceof RetryableAgentRunError ||
      (error instanceof Error &&
        /SQLITE_BUSY|SQLITE_LOCKED/.test(
          String((error as Error & { code?: string }).code),
        ));
    return {
      status: "failed",
      error: {
        code: retry ? "AGENT_RUN_TRANSIENT" : "AGENT_RUN_FAILED",
        message: retry
          ? "A local transaction was interrupted and rolled back."
          : "The local run failed without committing its effect.",
      },
      retry,
    };
  }
  function claimTx(tx: AgentRunTransaction): Claim | "skipped" | null {
    transactionRequired();
    if (closed) return null;
    const at = now().getTime();
    const row = db
      .prepare(`SELECT r.* FROM helm_agent_runs r WHERE ((r.status='queued' AND r.next_attempt_at<=?) OR (r.status='running' AND r.lease_until<=?))
      AND (r.workflow<>'project-coordination'
        OR NOT EXISTS (SELECT 1 FROM helm_agent_run_children c JOIN helm_agent_runs child ON child.id=c.child_run_id WHERE c.parent_run_id=r.id AND child.status NOT IN ('waiting-review','succeeded'))
        OR EXISTS (SELECT 1 FROM helm_agent_run_children c JOIN helm_agent_runs child ON child.id=c.child_run_id WHERE c.parent_run_id=r.id AND child.status IN ('failed','blocked','paused','uncertain','cancelled')))
      ORDER BY r.created_at,r.id LIMIT 1`)
      .get(at, at) as Row | undefined;
    if (!row) return null;
    const body = JSON.parse(row.body) as Body;
    if (
      row.workflow === "project-plan-agent" &&
      toolTurns(row.id).some((turn) => turn.status !== "completed")
    ) {
      body.error = {
        code: "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
        message: "An unfinished model turn will not be sent again.",
      };
      finish(
        row,
        "uncertain",
        body,
        "Unsettled planning turn requires reconciliation.",
      );
      db.prepare(
        "UPDATE helm_agent_tool_turns SET status=?,error_code='AGENT_PROVIDER_OUTCOME_UNCERTAIN' WHERE run_id=? AND status='dispatching'",
      ).run(dispatchTransition("dispatching", { type: "interrupt" }), row.id);
      return "skipped";
    }
    if (row.workflow === "project-agent" && dispatchFor(row.id)) {
      body.error = {
        code: "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
        message:
          "A dispatched provider request lost its worker lease. It will not be sent again.",
      };
      finish(
        row,
        "uncertain",
        body,
        "Provider dispatch requires reconciliation; expired leases never resend it.",
      );
      db.prepare(
        "UPDATE helm_agent_provider_dispatches SET status=?,error_code='AGENT_PROVIDER_OUTCOME_UNCERTAIN' WHERE run_id=? AND status='dispatching'",
      ).run(dispatchTransition("dispatching", { type: "interrupt" }), row.id);
      return "skipped";
    }
    try {
      authorizeRow(tx, row);
      assertDefinition(row);
    } catch (error) {
      const issue = errorResult(error);
      body.error = issue.error;
      finish(
        row,
        issue.status,
        body,
        "Execution stopped after current authorization or version checks.",
      );
      return "skipped";
    }
    if (row.attempts >= row.max_attempts) {
      body.error = {
        code: "AGENT_RUN_ATTEMPTS_EXHAUSTED",
        message: "The run reached its bounded attempt limit.",
      };
      finish(row, "failed", body, "Attempt limit reached.");
      return "skipped";
    }
    body.startedAt ??= iso(at);
    delete body.error;
    const nextStatus = transitionAgentRun(row.status, { type: "claim" });
    db.prepare(
      "UPDATE helm_agent_runs SET status=?,attempts=attempts+1,fence=fence+1,lease_owner=?,lease_until=?,body=?,updated_at=? WHERE id=?",
    ).run(nextStatus, workerId, at + leaseMs, JSON.stringify(body), at, row.id);
    db.prepare(
      "UPDATE helm_agent_run_steps SET status='running',attempts=attempts+1,started_at=COALESCE(started_at,?),finished_at=NULL,error=NULL WHERE run_id=?",
    ).run(iso(at), row.id);
    event(
      row.id,
      "running",
      row.status === "running"
        ? "Expired local lease reclaimed with a new fence."
        : "Worker claimed the run.",
    );
    return { id: row.id, owner: workerId, fence: row.fence + 1 };
  }
  function fenced(claim: Claim): Row {
    const row = read(claim.id);
    if (
      !row ||
      row.status !== "running" ||
      row.lease_owner !== claim.owner ||
      row.fence !== claim.fence ||
      (row.lease_until ?? 0) <= now().getTime()
    )
      throw new LeaseLost();
    return row;
  }
  function evidenceIds(value: unknown): string[] {
    const ids = new Set<string>();
    const visit = (item: unknown) => {
      if (!item || typeof item !== "object") return;
      if (Array.isArray(item)) {
        item.forEach(visit);
        return;
      }
      const object = item as Record<string, unknown>;
      if (
        typeof object.studioId === "string" &&
        typeof object.type === "string" &&
        typeof object.id === "string"
      )
        ids.add(`${object.type}:${object.id}`);
      Object.values(object).forEach(visit);
    };
    visit(value);
    return [...ids].sort();
  }
  function beginProviderTx(tx: AgentRunTransaction, claim: Claim): Dispatch {
    const row = fenced(claim),
      authorized = authorizeRow(tx, row),
      body = JSON.parse(row.body) as Body,
      state = tx.read(),
      input = bounded(projectAgentSchema, body.input);
    assertDefinition(row);
    if (row.workflow !== "project-agent" || dispatchFor(row.id))
      throw new DomainError(
        409,
        "Provider dispatch already exists.",
        "AGENT_PROVIDER_RETRY_UNAVAILABLE",
      );
    grants.assertScope(authorized.grant, {
      workflow: row.workflow,
      projectIds: [input.projectId],
      actions: [],
      steps: 1,
    });
    grants.assertProviderScope(authorized.grant, {
      provider: "openrouter",
      model: input.model,
    });
    if (
      contentDigest(body.scope) !==
      contentDigest({ projectIds: [input.projectId], actions: [], steps: 1 })
    )
      throw new DomainError(
        409,
        "Workflow scope changed.",
        "AGENT_RUN_SCOPE_CHANGED",
      );
    if (!provider?.availability().enabled)
      throw new DomainError(
        503,
        "The configured analysis provider is unavailable.",
        "AGENT_PROVIDER_UNAVAILABLE",
      );
    const context = projectContext(
      state,
      { ...authorized.actor, financeAccess: false },
      input.projectId,
      { selfIdentity: false, limit: 20 },
    );
    const prepared = provider.prepare({
      model: input.model,
      task: input.task,
      context,
      evidenceIds: evidenceIds(context),
      maxOutputTokens: input.maxOutputTokens,
    });
    if (
      prepared.provider !== "openrouter" ||
      prepared.model !== input.model ||
      prepared.maxOutputTokens !== input.maxOutputTokens ||
      prepared.inputBytes !== Buffer.byteLength(prepared.body)
    )
      throw new DomainError(
        503,
        "Provider request preparation failed.",
        "AGENT_PROVIDER_UNAVAILABLE",
      );
    grants.reserveProvider(row.grant_id, state, {
      runId: row.id,
      provider: prepared.provider,
      model: prepared.model,
      inputBytes: prepared.inputBytes,
      maxOutputTokens: prepared.maxOutputTokens,
    });
    const id = randomUUID(),
      at = now().getTime();
    fenced(claim);
    db.prepare(
      "INSERT INTO helm_agent_provider_dispatches(id,run_id,status,provider,model,epoch,actor_hash,as_of_revision,request_digest,request_body,started_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      row.id,
      "dispatching",
      prepared.provider,
      prepared.model,
      row.epoch,
      contentDigest(authorized.actor),
      state.revision,
      contentDigest(prepared),
      JSON.stringify(prepared),
      at,
    );
    db.prepare(
      "UPDATE helm_agent_runs SET lease_until=?,updated_at=? WHERE id=?",
    ).run(at + providerLeaseMs, at, row.id);
    event(
      row.id,
      "provider-dispatched",
      "A bounded provider request was reserved for dispatch. It will never be automatically sent again.",
    );
    return { id, claim, prepared };
  }
  function settleProviderTx(
    tx: AgentRunTransaction,
    dispatch: Dispatch,
    response?: ProviderResponse,
  ) {
    const stored = dispatchFor(dispatch.claim.id),
      row = read(dispatch.claim.id);
    if (
      !stored ||
      stored.id !== dispatch.id ||
      !row ||
      stored.status === "completed"
    )
      return;
    let accepted = false;
    if (response && stored.status === "dispatching" && !closed) {
      try {
        fenced(dispatch.claim);
        const authorized = authorizeRow(tx, row),
          state = tx.read();
        assertDefinition(row);
        grants.assertProviderScope(authorized.grant, {
          provider: stored.provider,
          model: stored.model,
        });
        if (
          state.revision === stored.as_of_revision &&
          stored.epoch === epoch() &&
          stored.actor_hash === contentDigest(authorized.actor) &&
          stored.request_digest === contentDigest(dispatch.prepared)
        )
          accepted = true;
      } catch {
        /* A late observation is recorded privately, never used as authority. */
      }
    }
    const at = now().getTime();
    const nextStatus = dispatchTransition(stored.status, {
      type: "settle",
      accepted,
      response: !!response,
    });
    if (!nextStatus) throw new Error("Invalid provider dispatch transition");
    db.prepare(
      "UPDATE helm_agent_provider_dispatches SET status=?,response_body=?,completed_at=?,error_code=? WHERE id=?",
    ).run(
      nextStatus,
      response ? JSON.stringify(response) : null,
      at,
      accepted ? null : "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
      stored.id,
    );
    const body = JSON.parse(row.body) as Body;
    if (accepted) {
      const input = bounded(projectAgentSchema, body.input);
      body.outcome = {
        kind: "project-agent",
        summary:
          "Provider analysis is ready. Recommendations have not changed studio records.",
        projectId: input.projectId,
        asOfRevision: stored.as_of_revision,
      };
      delete body.error;
      finish(
        row,
        "succeeded",
        body,
        "Provider analysis completed and its scoped report was saved.",
      );
    } else if (row.status === "running") {
      body.error = {
        code: "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
        message:
          "The provider outcome could not be safely accepted. The request will not be sent again.",
      };
      finish(
        row,
        "uncertain",
        body,
        response
          ? "Late provider response retained privately; no studio changes were applied."
          : "Provider outcome is uncertain; no automatic retry will be made.",
      );
    } else
      event(
        row.id,
        "provider-observation",
        response
          ? "Late provider response retained privately."
          : "Provider outcome remains uncertain.",
      );
  }
  function canSendProviderTx(tx: AgentRunTransaction, dispatch: Dispatch) {
    const row = fenced(dispatch.claim),
      authorized = authorizeRow(tx, row),
      stored = dispatchFor(row.id);
    assertDefinition(row);
    if (
      !stored ||
      stored.id !== dispatch.id ||
      stored.status !== "dispatching" ||
      stored.request_digest !== contentDigest(dispatch.prepared) ||
      tx.read().revision !== stored.as_of_revision ||
      stored.actor_hash !== contentDigest(authorized.actor)
    )
      throw new DomainError(
        409,
        "Provider dispatch context changed.",
        "AGENT_PROVIDER_CONTEXT_CHANGED",
      );
    grants.assertProviderScope(authorized.grant, {
      provider: stored.provider,
      model: stored.model,
    });
  }
  function getReportTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    id: string,
  ): AgentRunReport {
    transactionRequired();
    const row = read(id);
    if (!row) return unavailable();
    const authorized = authorizeRow(tx, row, requester),
      stored = dispatchFor(id);
    assertDefinition(row);
    if (
      row.workflow !== "project-agent" ||
      row.status !== "succeeded" ||
      !stored ||
      stored.status !== "completed" ||
      !stored.response_body
    )
      throw new DomainError(
        404,
        "Provider report unavailable.",
        "AGENT_PROVIDER_REPORT_UNAVAILABLE",
      );
    const state = tx.read(),
      input = bounded(projectAgentSchema, (JSON.parse(row.body) as Body).input);
    grants.assertScope(authorized.grant, {
      workflow: row.workflow,
      projectIds: [input.projectId],
      actions: [],
      steps: 1,
    });
    grants.assertProviderScope(authorized.grant, {
      provider: stored.provider,
      model: stored.model,
    });
    if (
      state.revision !== stored.as_of_revision ||
      stored.actor_hash !== contentDigest(authorized.actor) ||
      stored.epoch !== epoch()
    )
      throw new DomainError(
        409,
        "Studio context changed. Start a fresh analysis for a current report.",
        "AGENT_PROVIDER_REPORT_STALE",
      );
    const response = JSON.parse(stored.response_body) as ProviderResponse;
    return {
      runId: id,
      projectId: input.projectId,
      asOfRevision: stored.as_of_revision,
      provider: stored.provider,
      model: stored.model,
      report: response.report,
      ...(response.usage ? { usage: response.usage } : {}),
    };
  }
  function executeTx(tx: AgentRunTransaction, claim: Claim) {
    const row = fenced(claim),
      authorized = authorizeRow(tx, row),
      body = JSON.parse(row.body) as Body,
      state = tx.read();
    assertDefinition(row);
    let outcome: AgentRunOutcome,
      status: "succeeded" | "waiting-review" = "succeeded";
    if (row.workflow === "project-risk") {
      const input = bounded(riskSchema, body.input);
      grants.assertScope(authorized.grant, {
        workflow: row.workflow,
        projectIds: [input.projectId],
        actions: [],
        steps: 1,
      });
      if (
        contentDigest(body.scope) !==
        contentDigest({ projectIds: [input.projectId], actions: [], steps: 1 })
      )
        throw new DomainError(
          409,
          "Workflow scope changed.",
          "AGENT_RUN_SCOPE_CHANGED",
        );
      const context = projectContext(
        state,
        { ...authorized.actor, financeAccess: false },
        input.projectId,
        { selfIdentity: false, limit: 20 },
      );
      // Historical numeric facts remain internal. Public result contains only an
      // authorized project reference; clients fetch current projected context.
      body.evidence = {
        asOfRevision: context.asOfRevision,
        readiness: context.readiness,
        remainingEffort: context.remainingEffort,
      };
      outcome = {
        kind: "project-risk",
        summary:
          "Project context evaluated. Read current project context for operational signals.",
        projectId: input.projectId,
        asOfRevision: context.asOfRevision,
      };
    } else {
      const effect = db
        .prepare("SELECT * FROM helm_agent_effects WHERE run_id=?")
        .get(row.id) as
        | { status: EffectState; idempotency_key: string }
        | undefined;
      if (!effect || effect.status !== "pending")
        throw new DomainError(
          409,
          "Local effect ledger requires review.",
          "AGENT_RUN_EFFECT_UNAVAILABLE",
        );
      db.prepare("UPDATE helm_agent_effects SET status=? WHERE run_id=?").run(
        effectTransition(effect.status, "begin"),
        row.id,
      );
      if (row.workflow === "project-coordination") {
        const input = bounded(coordinationInputSchema, body.input),
          snapshot = body.coordination,
          links = children(row.id);
        if (
          !snapshot ||
          snapshot.revision !== state.revision ||
          snapshot.actorHash !== contentDigest(authorized.actor) ||
          snapshot.asOfDate !== state.studio.today ||
          snapshot.timezone !== state.studio.timezone
        )
          throw new DomainError(
            409,
            "The project changed during specialist work. Start a fresh coordination request.",
            "AGENT_COORDINATION_CONTEXT_CHANGED",
          );
        if (links.length !== input.specialists.length)
          throw new DomainError(
            409,
            "Specialist work is incomplete.",
            "AGENT_COORDINATION_INCOMPLETE",
          );
        const plans: PreparedChangeSet[] = [];
        for (const [index, link] of links.entries()) {
          const child = read(link.child_run_id);
          if (
            !child ||
            link.role !== input.specialists[index]!.role ||
            !["waiting-review", "succeeded"].includes(child.status)
          )
            throw new DomainError(
              409,
              "A specialist did not finish safely. No partial proposal will be applied.",
              "AGENT_COORDINATION_INCOMPLETE",
            );
          const childGrant = authorizeRow(tx, child),
            childBody = JSON.parse(child.body) as Body;
          assertDefinition(child);
          if (
            childGrant.grant.parentId !== row.grant_id ||
            child.workflow !== "project-plan-agent" ||
            childBody.planning?.revision !== snapshot.revision ||
            childBody.planning.actorHash !== snapshot.actorHash
          )
            throw new DomainError(
              409,
              "Specialist scope changed.",
              "AGENT_COORDINATION_INCOMPLETE",
            );
          if (!childBody.outcome?.planId) {
            if (child.status !== "succeeded")
              throw new DomainError(
                409,
                "A specialist proposal is unavailable.",
                "AGENT_COORDINATION_INCOMPLETE",
              );
            continue;
          }
          const plan = tx.getPrepared(
            childGrant.actor,
            childGrant.principal,
            childBody.outcome.planId,
          );
          if (
            plan.requiresHumanReview !== true ||
            plan.digest !== childBody.outcome.digest ||
            plan.status !== "prepared" ||
            plan.expectedRevision !== snapshot.revision
          )
            throw new DomainError(
              409,
              "A specialist proposal is no longer current.",
              "AGENT_COORDINATION_PLAN_CHANGED",
            );
          const childScope = scopeForPlan(state, plan, [input.projectId]);
          grants.assertScope(childGrant.grant, {
            workflow: child.workflow,
            ...childScope,
          });
          plans.push(plan);
        }
        if (!plans.length) {
          outcome = {
            kind: "prepared",
            summary: "Specialists completed without proposing studio changes.",
            projectId: input.projectId,
            asOfRevision: state.revision,
          };
        } else {
          const steps = mergeSpecialistPlans(plans, input.maxPlanSteps),
            plan = tx.prepare(
              authorized.actor,
              authorized.principal,
              {
                expectedRevision: snapshot.revision,
                summary: "Coordinated project work",
                steps,
              },
              { operationalProjection: true, requiresHumanReview: true },
            );
          const scope = scopeForPlan(state, plan, [input.projectId]);
          grants.assertScope(authorized.grant, {
            workflow: row.workflow,
            ...scope,
          });
          if (scope.steps > input.maxPlanSteps)
            throw new DomainError(
              409,
              "Combined plan limit exceeded.",
              "AGENT_COORDINATION_PLAN_LIMIT",
            );
          outcome = {
            kind: "prepared",
            summary:
              "The combined specialist plan is ready for signed-in human review. No changes have been applied.",
            projectId: input.projectId,
            planId: plan.id,
            digest: plan.digest,
            asOfRevision: plan.expectedRevision,
          };
          status = "waiting-review";
        }
      } else if (
        row.workflow === "intake-prepare" ||
        row.workflow === "delivery-prepare"
      ) {
        const humanReview = row.workflow === "delivery-prepare";
        const input = humanReview
          ? bounded(deliveryInputSchema, body.input)
          : bounded(intakeSchema, body.input);
        const preparedInput = humanReview
          ? {
              expectedRevision: input.expectedRevision,
              summary: input.summary,
              steps: deliverySteps(
                input as z.infer<typeof deliveryInputSchema>,
              ),
            }
          : input;
        const plan = tx.prepare(
          authorized.actor,
          authorized.principal,
          preparedInput,
          {
            operationalProjection: true,
            ...(humanReview ? { requiresHumanReview: true } : {}),
          },
        );
        const scope = scopeForPlan(
          tx.read(),
          plan,
          authorized.grant.projectIds,
        );
        grants.assertScope(authorized.grant, {
          workflow: row.workflow,
          ...scope,
        });
        if (contentDigest(scope) !== contentDigest(body.scope))
          throw new DomainError(
            409,
            "Prepared scope changed.",
            "AGENT_RUN_SCOPE_CHANGED",
          );
        outcome = {
          kind: "prepared",
          summary:
            "Prepared work plan is waiting for review. No studio changes were applied.",
          ...(humanReview
            ? {
                projectId: (input as z.infer<typeof deliveryInputSchema>)
                  .projectId,
              }
            : {}),
          planId: plan.id,
          digest: plan.digest,
          asOfRevision: plan.expectedRevision,
        };
        status = "waiting-review";
      } else {
        const input = bounded(applySchema, body.input),
          principal = body.planPrincipal ?? authorized.principal,
          inspection = inspectPlan(
            tx,
            authorized.actor,
            principal,
            input.planId,
          );
        if (inspection.requiresHumanReview)
          throw new DomainError(
            403,
            "This plan requires its signed-in review action.",
            "CHANGE_SET_HUMAN_REVIEW_REQUIRED",
          );
        const scope = scopeForPlan(
          state,
          inspection,
          authorized.grant.projectIds,
        );
        grants.assertScope(authorized.grant, {
          workflow: row.workflow,
          ...scope,
        });
        const plan = tx.getPrepared(authorized.actor, principal, input.planId);
        if (plan.digest !== input.digest)
          throw new DomainError(
            409,
            "Prepared plan changed.",
            "AGENT_RUN_PLAN_CHANGED",
          );
        if (contentDigest(scope) !== contentDigest(body.scope))
          throw new DomainError(
            409,
            "Prepared scope changed.",
            "AGENT_RUN_SCOPE_CHANGED",
          );
        const saved = tx.commit(authorized.actor, principal, {
          id: plan.id,
          digest: plan.digest,
          idempotencyKey: effect.idempotency_key,
        });
        outcome = {
          kind: "applied",
          summary: "The exact prepared plan was saved atomically.",
          planId: plan.id,
          digest: plan.digest,
          receiptId: saved.receipt.id,
          revision: saved.receipt.revision,
        };
        db.prepare(
          "UPDATE helm_agent_effects SET receipt_id=? WHERE run_id=?",
        ).run(saved.receipt.id, row.id);
        const preparations = db
          .prepare(
            "SELECT * FROM helm_agent_runs WHERE owner_user_id=? AND owner_person_id=? AND root_id=? AND workflow='intake-prepare' AND status='waiting-review'",
          )
          .all(row.owner_user_id, row.owner_person_id, row.root_id) as Row[];
        for (const preparation of preparations) {
          const preparedBody = JSON.parse(preparation.body) as Body;
          if (
            preparedBody.outcome?.kind !== "prepared" ||
            preparedBody.outcome.planId !== plan.id ||
            preparedBody.outcome.digest !== plan.digest
          )
            continue;
          preparedBody.outcome = {
            ...preparedBody.outcome,
            summary: "Prepared work was applied.",
            receiptId: saved.receipt.id,
            revision: saved.receipt.revision,
          };
          finish(
            preparation,
            "succeeded",
            preparedBody,
            "Prepared work was applied.",
            "review-applied",
          );
        }
      }
      // A fault here must roll back studio data and receipts as well as ledger.
      testHooks?.afterEffect?.(row.id);
      fenced(claim);
      db.prepare(
        "UPDATE helm_agent_effects SET status=?,body=?,completed_at=? WHERE run_id=?",
      ).run(
        effectTransition("executing", "complete"),
        JSON.stringify(outcome),
        now().getTime(),
        row.id,
      );
    }
    fenced(claim);
    body.outcome = outcome;
    delete body.error;
    finish(
      row,
      status,
      body,
      status === "waiting-review"
        ? "Prepared preview saved; execution stopped for review."
        : "Local workflow completed.",
    );
  }
  function planningAuthority(tx: AgentRunTransaction, row: Row) {
    const authorized = authorizeRow(tx, row),
      body = JSON.parse(row.body) as Body,
      input = bounded(planningSchemaFor(row.workflow_version), body.input);
    assertDefinition(row);
    const state = tx.read();
    if (
      row.workflow !== "project-plan-agent" ||
      !body.planning ||
      (row.workflow_version === 2 &&
        !/^[a-f0-9]{64}$/.test(body.planning.cursorSecret ?? "")) ||
      body.planning.revision !== state.revision ||
      body.planning.actorHash !== contentDigest(authorized.actor) ||
      body.planning.asOfDate !== state.studio.today ||
      body.planning.timezone !== state.studio.timezone
    )
      throw new DomainError(
        409,
        "Planning context changed. Start a new request.",
        "AGENT_PLANNING_CONTEXT_CHANGED",
      );
    const expected = {
      projectIds: [input.projectId],
      actions: [...authorized.grant.allowedActions].sort(),
      steps: input.maxTurns + input.maxToolCalls + input.maxPlanSteps,
    };
    if (contentDigest(expected) !== contentDigest(body.scope))
      throw new DomainError(
        403,
        "Planning scope changed.",
        "AGENT_RUN_SCOPE_CHANGED",
      );
    grants.assertProviderScope(authorized.grant, {
      provider: "openrouter",
      model: input.model,
    });
    return { authorized, body, input };
  }
  function beginPlanningTurnTx(
    tx: AgentRunTransaction,
    claim: Claim,
  ): ToolDispatch | null {
    const row = fenced(claim),
      { authorized, body, input } = planningAuthority(tx, row),
      turns = toolTurns(row.id);
    if (turns.some((turn) => turn.status !== "completed"))
      throw new DomainError(
        409,
        "A model turn is unresolved.",
        "AGENT_PROVIDER_RETRY_UNAVAILABLE",
      );
    if (
      turns.length >= input.maxTurns ||
      body.planning!.toolCalls >= input.maxToolCalls
    ) {
      body.error = {
        code: "AGENT_PLANNING_LIMIT_REACHED",
        message:
          "The bounded planning limit was reached without a prepared plan.",
      };
      finish(row, "blocked", body, "Planning stopped at its approved limit.");
      return null;
    }
    const availability = provider?.availability();
    if (
      !availability?.enabled ||
      !availability.models.includes(input.model) ||
      !provider?.prepareTools ||
      !provider.executeTools
    )
      throw new DomainError(
        503,
        "The planning provider is unavailable.",
        "AGENT_PROVIDER_UNAVAILABLE",
      );
    const messages: ToolProviderMessage[] = [];
    for (const turn of turns) {
      if (!turn.response_body || !turn.tool_result_body)
        throw new DomainError(
          409,
          "The recorded planning checkpoint is unavailable.",
          "AGENT_PLANNING_CHECKPOINT_INVALID",
        );
      messages.push(
        (JSON.parse(turn.response_body) as ToolProviderResponse).message,
        JSON.parse(turn.tool_result_body) as ToolProviderMessage,
      );
    }
    if (Buffer.byteLength(JSON.stringify(messages)) > 48_000)
      throw new DomainError(
        413,
        "The bounded planning transcript is full.",
        "AGENT_PLANNING_LIMIT_REACHED",
      );
    const projectedContext = projectContext(
      tx.read(),
      { ...authorized.actor, financeAccess: false },
      input.projectId,
      { selfIdentity: false, limit: row.workflow_version === 1 ? 20 : 5 },
    );
    const context =
      row.workflow_version === 1
        ? projectedContext
        : {
            ...projectedContext,
            planningLimits: {
              remainingTurns: input.maxTurns - turns.length,
              remainingToolCalls: input.maxToolCalls - body.planning!.toolCalls,
              maxPlanSteps: input.maxPlanSteps,
              contextIsExcerpt: true,
              projectSearchAvailable: true,
            },
          };
    let prepared: PreparedToolProviderRequest;
    try {
      prepared = provider.prepareTools({
        model: input.model,
        task: input.task,
        context,
        tools: agentPlanningTools(
          authorized.grant,
          input.maxPlanSteps,
          row.workflow_version,
        ),
        messages,
        maxOutputTokens: input.maxOutputTokens,
      });
    } catch (error) {
      if (
        row.workflow_version === 2 &&
        error instanceof AgentProviderError &&
        error.code === "AGENT_PROVIDER_CONTEXT_LIMIT"
      )
        throw new DomainError(
          413,
          "The bounded planning context is full.",
          "AGENT_PLANNING_LIMIT_REACHED",
        );
      throw error;
    }
    if (row.workflow_version === 2 && prepared.inputBytes > 64_000)
      throw new DomainError(
        413,
        "The bounded planning context is full.",
        "AGENT_PLANNING_LIMIT_REACHED",
      );
    if (
      prepared.provider !== "openrouter" ||
      prepared.model !== input.model ||
      prepared.maxOutputTokens !== input.maxOutputTokens ||
      prepared.inputBytes !== Buffer.byteLength(prepared.body) ||
      prepared.inputBytes > 64_000
    )
      throw new DomainError(
        503,
        "Planning request preparation failed.",
        "AGENT_PROVIDER_UNAVAILABLE",
      );
    const turnIndex = turns.length + 1,
      id = randomUUID(),
      at = now().getTime();
    grants.reserveProvider(row.grant_id, tx.read(), {
      runId: row.id,
      callKey: `turn:${turnIndex}`,
      provider: prepared.provider,
      model: prepared.model,
      inputBytes: prepared.inputBytes,
      maxOutputTokens: prepared.maxOutputTokens,
    });
    fenced(claim);
    db.prepare(
      "INSERT INTO helm_agent_tool_turns(id,run_id,turn_index,status,provider,model,epoch,actor_hash,as_of_revision,request_digest,request_body,started_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      row.id,
      turnIndex,
      "dispatching",
      prepared.provider,
      prepared.model,
      row.epoch,
      body.planning!.actorHash,
      body.planning!.revision,
      contentDigest(prepared),
      JSON.stringify(prepared),
      at,
    );
    db.prepare(
      "UPDATE helm_agent_runs SET lease_until=?,updated_at=? WHERE id=?",
    ).run(at + providerLeaseMs, at, row.id);
    event(
      row.id,
      "planning-turn-dispatched",
      `Planning turn ${turnIndex} was reserved for dispatch.`,
    );
    return { id, claim, prepared };
  }
  function canSendPlanningTurnTx(
    tx: AgentRunTransaction,
    dispatch: ToolDispatch,
  ) {
    const row = fenced(dispatch.claim);
    planningAuthority(tx, row);
    const turn = toolTurns(row.id).find((item) => item.id === dispatch.id);
    if (
      !turn ||
      turn.status !== "dispatching" ||
      turn.request_digest !== contentDigest(dispatch.prepared)
    )
      throw new DomainError(
        409,
        "Planning dispatch changed.",
        "AGENT_PROVIDER_CONTEXT_CHANGED",
      );
  }
  function settlePlanningTurnTx(
    tx: AgentRunTransaction,
    dispatch: ToolDispatch,
    response?: ToolProviderResponse,
  ) {
    const row = read(dispatch.claim.id),
      turn = toolTurns(dispatch.claim.id).find(
        (item) => item.id === dispatch.id,
      );
    if (!row || !turn || turn.status === "completed") return;
    let authority: ReturnType<typeof planningAuthority> | undefined;
    if (response && turn.status === "dispatching" && !closed) {
      try {
        canSendPlanningTurnTx(tx, dispatch);
        authority = planningAuthority(tx, row);
      } catch {
        /* Late responses are retained privately and never execute tools. */
      }
    }
    if (!authority || !response) {
      const nextStatus = dispatchTransition(turn.status, {
        type: "settle",
        accepted: false,
        response: !!response,
      });
      if (!nextStatus) throw new Error("Invalid tool dispatch transition");
      db.prepare(
        "UPDATE helm_agent_tool_turns SET status=?,response_body=?,completed_at=?,error_code=? WHERE id=?",
      ).run(
        nextStatus,
        response ? JSON.stringify(response) : null,
        now().getTime(),
        "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
        turn.id,
      );
      if (row.status === "running") {
        const body = JSON.parse(row.body) as Body;
        body.error = {
          code: "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
          message:
            "A model turn could not be safely accepted. It will not be sent again.",
        };
        finish(
          row,
          "uncertain",
          body,
          "Planning response retained without executing studio tools.",
        );
      }
      return;
    }
    const { authorized, body, input } = authority,
      calls = response.message.tool_calls ?? [];
    // The transport validates this too. Keep the execution boundary closed for
    // injected adapters and for any future transport implementation.
    const priorCallIds = new Set(
      toolTurns(row.id)
        .filter((item) => item.status === "completed" && item.response_body)
        .flatMap(
          (item) =>
            (
              JSON.parse(item.response_body!) as ToolProviderResponse
            ).message.tool_calls?.map((call) => call.id) ?? [],
        ),
    );
    if (
      calls.length > 1 ||
      calls.some((call) => !call.id || priorCallIds.has(call.id)) ||
      Buffer.byteLength(JSON.stringify(response)) > 256_000
    )
      throw new DomainError(
        422,
        "The provider returned an invalid bounded turn.",
        "AGENT_PLANNING_RESPONSE_INVALID",
      );
    let toolMessage: ToolProviderMessage | undefined,
      plan: PreparedChangeSet | undefined;
    if (calls.length) {
      if (body.planning!.toolCalls >= input.maxToolCalls)
        throw new DomainError(
          409,
          "Tool limit reached.",
          "AGENT_PLANNING_LIMIT_REACHED",
        );
      body.planning!.toolCalls++;
      db.exec("SAVEPOINT planning_tool");
      try {
        const result = executePlanningTool({
          tx,
          authorized,
          projectId: input.projectId,
          maxPlanSteps: input.maxPlanSteps,
          expectedRevision: body.planning!.revision,
          workflowVersion: row.workflow_version,
          runId: row.id,
          cursorSecret: body.planning!.cursorSecret,
          call: calls[0]!,
        });
        if (result.kind === "prepared") {
          plan = result.plan;
          if (plan.requiresHumanReview !== true)
            throw new DomainError(
              403,
              "The prepared plan requires a human review gate.",
              "CHANGE_SET_HUMAN_REVIEW_REQUIRED",
            );
          const scope = scopeForPlan(tx.read(), plan, [input.projectId]);
          grants.assertScope(authorized.grant, {
            workflow: row.workflow,
            ...scope,
          });
          if (
            scope.steps > input.maxPlanSteps ||
            scope.actions.some((action) => !body.scope.actions.includes(action))
          )
            throw new DomainError(
              403,
              "Prepared work exceeded the reserved scope.",
              "AGENT_RUN_SCOPE_CHANGED",
            );
        } else {
          const content = JSON.stringify(result.output);
          if (Buffer.byteLength(content) > 32_000)
            throw new DomainError(
              413,
              "The bounded tool result is too large.",
              "AGENT_PLANNING_LIMIT_REACHED",
            );
          toolMessage = { role: "tool", tool_call_id: calls[0]!.id, content };
        }
        fenced(dispatch.claim);
        planningAuthority(tx, row);
        db.exec("RELEASE planning_tool");
      } catch (error) {
        db.exec("ROLLBACK TO planning_tool; RELEASE planning_tool");
        plan = undefined;
        if (!(error instanceof DomainError)) throw error;
        body.error = {
          code: "AGENT_PLANNING_TOOL_REJECTED",
          message:
            "A studio tool could not complete within the approved inputs and permissions.",
        };
        toolMessage = {
          role: "tool",
          tool_call_id: calls[0]!.id,
          content: JSON.stringify({ error: "Tool request was not accepted." }),
        };
      }
    }
    fenced(dispatch.claim);
    const nextStatus = dispatchTransition(turn.status, {
      type: "settle",
      accepted: true,
      response: true,
    });
    if (!nextStatus) throw new Error("Invalid tool dispatch transition");
    db.prepare(
      "UPDATE helm_agent_tool_turns SET status=?,response_body=?,tool_result_body=?,completed_at=?,error_code=? WHERE id=?",
    ).run(
      nextStatus,
      JSON.stringify(response),
      toolMessage ? JSON.stringify(toolMessage) : null,
      now().getTime(),
      body.error?.code ?? null,
      turn.id,
    );
    if (plan) {
      body.outcome = {
        kind: "prepared",
        summary:
          "Prepared studio changes are ready for signed-in review. No changes have been applied.",
        projectId: input.projectId,
        planId: plan.id,
        digest: plan.digest,
        asOfRevision: plan.expectedRevision,
      };
      db.prepare(
        "INSERT INTO helm_agent_effects(id,run_id,step_key,status,idempotency_key,body,created_at,completed_at) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        randomUUID(),
        row.id,
        "human-review-plan",
        "completed",
        `agent-review:${row.id}`,
        JSON.stringify({ planId: plan.id, digest: plan.digest }),
        now().getTime(),
        now().getTime(),
      );
      testHooks?.afterEffect?.(row.id);
      fenced(dispatch.claim);
      finish(
        row,
        "waiting-review",
        body,
        "Exact changes prepared. The model has no application capability.",
      );
    } else if (body.error) {
      finish(
        row,
        "blocked",
        body,
        "A studio tool was rejected; no changes were applied.",
      );
    } else if (!calls.length) {
      body.outcome = {
        kind: "prepared",
        summary: "The agent finished without preparing studio changes.",
        projectId: input.projectId,
        asOfRevision: body.planning!.revision,
      };
      finish(
        row,
        "succeeded",
        body,
        "Planning completed without a change set.",
      );
    } else {
      fenced(dispatch.claim);
      db.prepare(
        "UPDATE helm_agent_runs SET body=?,updated_at=?,lease_until=? WHERE id=?",
      ).run(
        JSON.stringify(body),
        now().getTime(),
        now().getTime() + providerLeaseMs,
        row.id,
      );
      event(
        row.id,
        "planning-tool-completed",
        "A scoped studio read completed and was checkpointed.",
      );
    }
  }
  function approveTx(
    tx: AgentRunTransaction,
    requester: AgentRunRequester,
    id: string,
    raw: unknown,
  ) {
    transactionRequired();
    const row = read(id);
    if (!row) return unavailable();
    if (requester.grantId || !tx.commitReviewed)
      throw new DomainError(
        403,
        "Use the signed-in review action.",
        "AGENT_RUN_HUMAN_REVIEW_REQUIRED",
      );
    const authorized = authorizeRow(tx, row, requester);
    assertDefinition(row);
    if (parentOf(id))
      throw new DomainError(
        403,
        "Review the combined coordinator plan; specialist proposals cannot be applied separately.",
        "AGENT_COORDINATION_PARENT_REVIEW_REQUIRED",
      );
    const input = bounded(approveSchema, raw),
      body = JSON.parse(row.body) as Body;
    if (
      ![
        "project-plan-agent",
        "project-coordination",
        "delivery-prepare",
      ].includes(row.workflow) ||
      !["waiting-review", "succeeded"].includes(row.status) ||
      body.outcome?.planId !== input.planId ||
      body.outcome.digest !== input.digest
    )
      throw new DomainError(
        409,
        "This exact plan is not awaiting approval.",
        "AGENT_RUN_REVIEW_UNAVAILABLE",
      );
    const workflowInput =
      row.workflow === "project-coordination"
        ? bounded(coordinationInputSchema, body.input)
        : row.workflow === "delivery-prepare"
          ? { ...bounded(deliveryInputSchema, body.input), maxPlanSteps: 20 }
          : bounded(planningSchemaFor(row.workflow_version), body.input);
    if (body.approvalKey && body.approvalKey !== input.idempotencyKey)
      throw new DomainError(
        409,
        "This review was already saved with another retry key.",
        "AGENT_RUN_IDEMPOTENCY_CONFLICT",
      );
    const inspection = inspectPlan(
      tx,
      authorized.actor,
      authorized.principal,
      input.planId,
    );
    if (
      inspection.requiresHumanReview !== true ||
      inspection.digest !== input.digest
    )
      throw new DomainError(
        409,
        "The reviewed plan changed.",
        "AGENT_RUN_PLAN_CHANGED",
      );
    const scope = scopeForPlan(tx.read(), inspection, [
      workflowInput.projectId,
    ]);
    grants.assertScope(authorized.grant, { workflow: row.workflow, ...scope });
    if (
      scope.steps > workflowInput.maxPlanSteps ||
      scope.actions.some((action) => !body.scope.actions.includes(action))
    )
      throw new DomainError(
        403,
        "Prepared work exceeded the reserved scope.",
        "AGENT_RUN_SCOPE_CHANGED",
      );
    if (row.workflow === "project-coordination")
      for (const link of children(id)) {
        const child = read(link.child_run_id);
        if (!child)
          throw new DomainError(
            409,
            "Specialist work is unavailable.",
            "AGENT_COORDINATION_INCOMPLETE",
          );
        const current = authorizeRow(tx, child);
        assertDefinition(child);
        if (
          current.grant.parentId !== row.grant_id ||
          !["waiting-review", "succeeded"].includes(child.status)
        )
          throw new DomainError(
            409,
            "Specialist work changed.",
            "AGENT_COORDINATION_INCOMPLETE",
          );
        const childBody = JSON.parse(child.body) as Body;
        if (row.status !== "succeeded" && childBody.outcome?.planId)
          tx.getPrepared(
            current.actor,
            current.principal,
            childBody.outcome.planId,
          );
      }
    const saved = tx.commitReviewed(authorized.actor, authorized.principal, {
      id: input.planId,
      digest: input.digest,
      idempotencyKey: input.idempotencyKey,
    });
    body.approvalKey = input.idempotencyKey;
    body.outcome = {
      ...body.outcome,
      summary: "Reviewed studio changes were applied.",
      receiptId: saved.receipt.id,
      revision: saved.receipt.revision,
    };
    db.prepare(
      "UPDATE helm_agent_effects SET receipt_id=?,body=? WHERE run_id=?",
    ).run(saved.receipt.id, JSON.stringify(body.outcome), row.id);
    testHooks?.afterEffect?.(row.id);
    if (row.status !== "succeeded")
      finish(
        row,
        "succeeded",
        body,
        "The signed-in reviewer applied the exact prepared changes.",
        "review-applied",
      );
    if (row.workflow === "project-coordination")
      for (const link of children(id)) {
        const child = read(link.child_run_id)!;
        if (child.status !== "waiting-review") continue;
        const childBody = JSON.parse(child.body) as Body;
        childBody.outcome = {
          ...childBody.outcome!,
          summary:
            "Specialist work was included in the signed-in review of the combined plan.",
          receiptId: saved.receipt.id,
          revision: saved.receipt.revision,
        };
        finish(
          child,
          "succeeded",
          childBody,
          "Included in the reviewed coordinator plan.",
          "coordinator-applied",
        );
      }
    return details(read(id)!);
  }
  async function tick({ limit = 5 }: { limit?: number } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new DomainError(400, "Worker batch limit must be from 1 to 20.");
    let claimed = 0,
      completed = 0;
    for (let index = 0; index < limit; index++) {
      if (closed) break;
      const claim = await owner.transactAgentRun((tx) => claimTx(tx));
      if (!claim) break;
      if (claim === "skipped") continue;
      claimed++;
      // A crash here leaves only a lease, reclaimed after its deadline.
      await testHooks?.afterClaim?.(claim);
      if (closed) break;
      try {
        const row = read(claim.id);
        if (row?.workflow === "project-plan-agent") {
          while (read(claim.id)?.status === "running" && !closed) {
            const dispatch = await owner.transactAgentRun((tx) =>
              beginPlanningTurnTx(tx, claim),
            );
            if (!dispatch) break;
            if (testHooks?.afterProviderDispatch) {
              try {
                await testHooks.afterProviderDispatch(dispatch.id);
              } catch {
                return { claimed, completed };
              }
            }
            if (closed) {
              await owner.transactAgentRun((tx) =>
                settlePlanningTurnTx(tx, dispatch),
              );
              break;
            }
            try {
              await owner.transactAgentRun((tx) =>
                canSendPlanningTurnTx(tx, dispatch),
              );
            } catch {
              await owner.transactAgentRun((tx) =>
                settlePlanningTurnTx(tx, dispatch),
              );
              break;
            }
            let response: ToolProviderResponse | undefined;
            try {
              response = await provider!.executeTools!(dispatch.prepared);
            } catch {
              /* Ambiguous external outcome: no resend. */
            }
            await owner.transactAgentRun((tx) =>
              settlePlanningTurnTx(tx, dispatch, response),
            );
            if (testHooks?.afterPlanningRound) {
              try {
                await testHooks.afterPlanningRound(claim.id);
              } catch {
                return { claimed, completed };
              }
            }
          }
          if (
            ["waiting-review", "succeeded"].includes(
              read(claim.id)?.status ?? "",
            )
          )
            completed++;
        } else if (row?.workflow === "project-agent") {
          const dispatch = await owner.transactAgentRun((tx) =>
            beginProviderTx(tx, claim),
          );
          // This test hook models process death after the durable send marker.
          if (testHooks?.afterProviderDispatch) {
            try {
              await testHooks.afterProviderDispatch(dispatch.id);
            } catch {
              return { claimed, completed };
            }
          }
          if (closed) {
            await owner.transactAgentRun((tx) =>
              settleProviderTx(tx, dispatch),
            );
            continue;
          }
          try {
            await owner.transactAgentRun((tx) =>
              canSendProviderTx(tx, dispatch),
            );
          } catch {
            await owner.transactAgentRun((tx) =>
              settleProviderTx(tx, dispatch),
            );
            continue;
          }
          let response: ProviderResponse | undefined;
          try {
            response = await provider!.execute(dispatch.prepared);
          } catch {
            /* Every post-dispatch fault is ambiguous, including provider rejection. */
          }
          await owner.transactAgentRun((tx) =>
            settleProviderTx(tx, dispatch, response),
          );
          if (read(claim.id)?.status === "succeeded") completed++;
        } else {
          await owner.transactAgentRun((tx) => executeTx(tx, claim));
          completed++;
        }
      } catch (error) {
        if (error instanceof LeaseLost) continue;
        await owner.transactAgentRun(() => {
          let row: Row;
          try {
            row = fenced(claim);
          } catch {
            return;
          }
          if (
            dispatchFor(row.id) ||
            toolTurns(row.id).some((turn) => turn.status !== "completed")
          ) {
            const body = JSON.parse(row.body) as Body;
            body.error = {
              code: "AGENT_PROVIDER_OUTCOME_UNCERTAIN",
              message:
                "A provider request may have completed. This run will not dispatch again.",
            };
            finish(
              row,
              "uncertain",
              body,
              "Provider result persistence was interrupted; dispatch will not repeat.",
            );
            db.prepare(
              "UPDATE helm_agent_provider_dispatches SET status=?,error_code='AGENT_PROVIDER_OUTCOME_UNCERTAIN' WHERE run_id=? AND status='dispatching'",
            ).run(
              dispatchTransition("dispatching", { type: "interrupt" }),
              row.id,
            );
            db.prepare(
              "UPDATE helm_agent_tool_turns SET status=?,error_code='AGENT_PROVIDER_OUTCOME_UNCERTAIN' WHERE run_id=? AND status='dispatching'",
            ).run(
              dispatchTransition("dispatching", { type: "interrupt" }),
              row.id,
            );
            return;
          }
          const body = JSON.parse(row.body) as Body,
            issue = errorResult(error);
          body.error = issue.error;
          if (
            issue.retry &&
            row.attempts < row.max_attempts &&
            !toolTurns(row.id).length
          ) {
            const delay = 1000 * 2 ** (row.attempts - 1),
              nextStatus = transitionAgentRun(row.status, { type: "retry" });
            db.prepare(
              "UPDATE helm_agent_runs SET status=?,body=?,updated_at=?,next_attempt_at=?,lease_owner=NULL,lease_until=NULL WHERE id=?",
            ).run(
              nextStatus,
              JSON.stringify(body),
              now().getTime(),
              now().getTime() + delay,
              row.id,
            );
            db.prepare(
              "UPDATE helm_agent_run_steps SET status='queued',error=? WHERE run_id=?",
            ).run(JSON.stringify(issue.error), row.id);
            event(
              row.id,
              "retry-scheduled",
              "Rolled-back local effect scheduled for bounded retry.",
            );
          } else
            finish(
              row,
              issue.status,
              body,
              "Run stopped without committing its local effect.",
            );
        });
      }
    }
    return { claimed, completed };
  }
  return {
    enqueueTx,
    getTx,
    listTx,
    cancelTx,
    retryTx,
    getReportTx,
    approveTx,
    tick,
    close: () => {
      closed = true;
    },
    getReport: (requester: AgentRunRequester, id: string) =>
      owner.transactAgentRun((tx) => getReportTx(tx, requester, id)),
    enqueue: (requester: AgentRunRequester, input: AgentRunInput | unknown) =>
      owner.transactAgentRun((tx) => enqueueTx(tx, requester, input)),
    get: (requester: AgentRunRequester, id: string) =>
      owner.transactAgentRun((tx) => getTx(tx, requester, id)),
    list: (
      requester: AgentRunRequester,
      filter?: { grantId?: string; limit?: number },
    ) => owner.transactAgentRun((tx) => listTx(tx, requester, filter)),
    cancel: (requester: AgentRunRequester, id: string) =>
      owner.transactAgentRun((tx) => cancelTx(tx, requester, id)),
    retry: (requester: AgentRunRequester, id: string) =>
      owner.transactAgentRun((tx) => retryTx(tx, requester, id)),
  };
}
export type AgentRuns = ReturnType<typeof createAgentRuns>;
