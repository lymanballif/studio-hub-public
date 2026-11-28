import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  agentWorkflowNames,
  type AgentProviderReservation,
  type AgentProviderUsage,
  type GrantReservation,
  type PublicGrant,
} from "../../shared/agent-runs.js";
import { preparedActionNames } from "../../shared/ontology-actions.js";
import type { Person, StudioState } from "../../shared/types.js";
import { canProject, DomainError } from "../domain.js";

const identity = z.string().trim().min(1).max(200);
const unique = <T extends z.ZodType>(item: T, maximum: number) =>
  z
    .array(item)
    .max(maximum)
    .refine(
      (values) => new Set(values).size === values.length,
      "Values must be unique",
    );
export const agentProviderPolicySchema = z
  .object({
    provider: z.literal("openrouter"),
    models: unique(identity, 10).refine((values) => values.length > 0),
    maxCalls: z.number().int().min(1).max(1_000),
    maxInputBytes: z.number().int().min(1).max(64_000_000),
    maxOutputTokens: z.number().int().min(1).max(4_000_000),
  })
  .strict();
export const agentGrantInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    projectIds: unique(identity, 100).refine((ids) => ids.length > 0),
    workflows: unique(
      z.enum(agentWorkflowNames),
      agentWorkflowNames.length,
    ).refine((values) => values.length > 0),
    allowedActions: unique(z.enum(preparedActionNames), 6).default([]),
    expiresAt: z.string().datetime({ offset: true }),
    maxRuns: z.number().int().min(1).max(1_000),
    maxSteps: z.number().int().min(1).max(20_000),
    maxDepth: z.number().int().min(0).max(2).default(0),
    providerPolicy: agentProviderPolicySchema.optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.workflows.some(
        (name) =>
          name === "project-agent" ||
          name === "project-plan-agent" ||
          name === "project-coordination",
      ) === Boolean(input.providerPolicy),
    "Project agent workflows require explicit provider authority.",
  )
  .refine(
    (input) =>
      !input.workflows.some((name) =>
        [
          "project-plan-agent",
          "project-coordination",
          "delivery-prepare",
        ].includes(name),
      ) || input.allowedActions.length > 0,
    "Planning requires explicit allowed actions.",
  )
  .refine(
    (input) =>
      !input.workflows.includes("project-coordination") ||
      (input.maxDepth > 0 && input.workflows.includes("project-plan-agent")),
    "Coordination requires explicit specialist planning authority and delegation depth.",
  );
export const createRootInputSchema = agentGrantInputSchema;
export const delegateInputSchema = agentGrantInputSchema;
export const grantReservationSchema = z
  .object({
    runId: identity,
    workflow: z.enum(agentWorkflowNames),
    projectIds: unique(identity, 100).refine((ids) => ids.length > 0),
    actions: unique(z.enum(preparedActionNames), 6),
    steps: z.number().int().min(1).max(44),
  })
  .strict()
  .refine(
    (input) => input.workflow === "project-plan-agent" || input.steps <= 20,
    "Only planning may reserve more than twenty logical steps.",
  );
const providerReservationSchema = z
  .object({
    runId: identity,
    provider: z.literal("openrouter"),
    model: identity,
    inputBytes: z.number().int().min(1).max(65_536),
    maxOutputTokens: z.number().int().min(1).max(4_000),
    callKey: z
      .string()
      .regex(/^turn:(?:[1-9]|1[0-2])$/)
      .optional(),
  })
  .strict();
export interface GrantOwner {
  userId: string;
  personId: string;
  email: string;
}
type GrantRow = {
  id: string;
  parent_id: string | null;
  root_id: string;
  user_id: string;
  person_id: string;
  email: string;
  epoch: string;
  secret_hash: string;
  body: string;
  depth: number;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  max_runs: number;
  max_steps: number;
  used_runs: number;
  used_steps: number;
};
export interface AuthorizedGrant {
  grant: PublicGrant;
  actor: Person;
  rootId: string;
  principal: string;
  owner: GrantOwner;
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const deny = (
  message = "This delegation is unavailable.",
  code = "AGENT_GRANT_UNAVAILABLE",
  status = 403,
): never => {
  throw new DomainError(status, message, code);
};
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success)
    return deny(
      "Provide a valid bounded delegation request.",
      "AGENT_GRANT_INPUT_INVALID",
      400,
    );
  return result.data;
};

/** All mutation methods require a caller-owned transaction. Root issuance must
 * be wired only to an authenticated browser request, never a model or token. */
export function createGrantStore({
  db,
  now,
  resolveOwner,
}: {
  db: DatabaseSync;
  now: () => Date;
  resolveOwner: (
    state: StudioState,
    userId: string,
    personId: string,
    email: string,
  ) => Person | null;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_execution_meta(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_grants(
      id TEXT PRIMARY KEY,parent_id TEXT,root_id TEXT NOT NULL,user_id TEXT NOT NULL,person_id TEXT NOT NULL,email TEXT NOT NULL,
      epoch TEXT NOT NULL,secret_hash TEXT NOT NULL UNIQUE,body TEXT NOT NULL,depth INTEGER NOT NULL,created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,revoked_at INTEGER,max_runs INTEGER NOT NULL,max_steps INTEGER NOT NULL,used_runs INTEGER NOT NULL DEFAULT 0,used_steps INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS agent_grant_owner ON agent_grants(user_id,created_at);
    CREATE TABLE IF NOT EXISTS agent_grant_reservations(run_id TEXT PRIMARY KEY,grant_id TEXT NOT NULL,root_id TEXT NOT NULL,fingerprint TEXT NOT NULL,steps INTEGER NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_provider_usage(grant_id TEXT PRIMARY KEY,calls INTEGER NOT NULL DEFAULT 0,input_bytes INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS agent_provider_reservations(run_id TEXT PRIMARY KEY,grant_id TEXT NOT NULL,fingerprint TEXT NOT NULL,input_bytes INTEGER NOT NULL,output_tokens INTEGER NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_provider_turn_reservations(run_id TEXT NOT NULL,call_key TEXT NOT NULL,grant_id TEXT NOT NULL,fingerprint TEXT NOT NULL,input_bytes INTEGER NOT NULL,output_tokens INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(run_id,call_key));`);
  db.prepare(
    "INSERT OR IGNORE INTO agent_execution_meta(id,epoch) VALUES(1,?)",
  ).run(randomUUID());
  // Node 22 supports this app but exposes no transaction-state accessor. The
  // owner contract applies there too; newer runtimes can additionally assert it.
  const requireTransaction = () => {
    if (db.isTransaction === false)
      throw new Error(
        "Delegation mutations require a caller-owned transaction",
      );
  };
  const epoch = () => {
    const row = db
      .prepare("SELECT epoch FROM agent_execution_meta WHERE id=1")
      .get() as { epoch: string } | undefined;
    if (!row?.epoch)
      return deny(
        "Execution security state is unavailable.",
        "AGENT_EXECUTION_EPOCH_UNAVAILABLE",
      );
    return row.epoch;
  };
  const get = (id: string) =>
    db.prepare("SELECT * FROM agent_grants WHERE id=?").get(id) as
      | GrantRow
      | undefined;
  const providerUsage = (id: string): AgentProviderUsage => {
    const row = db
      .prepare(
        "SELECT calls,input_bytes,output_tokens FROM agent_provider_usage WHERE grant_id=?",
      )
      .get(id) as
      | { calls: number; input_bytes: number; output_tokens: number }
      | undefined;
    return {
      calls: row?.calls ?? 0,
      inputBytes: row?.input_bytes ?? 0,
      outputTokens: row?.output_tokens ?? 0,
    };
  };
  const publicGrant = (row: GrantRow): PublicGrant => {
    const scope = agentGrantInputSchema.parse(JSON.parse(row.body));
    // An ancestor's revocation makes a child unusable immediately. Public
    // metadata reflects that fact without rewriting the descendant's history.
    const revoked = chain(row)
      .map((item) => item.revoked_at)
      .filter((value): value is number => value !== null);
    return {
      ...scope,
      id: row.id,
      parentId: row.parent_id,
      rootId: row.root_id,
      ownerPersonId: row.person_id,
      depth: row.depth,
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
      revokedAt: revoked.length
        ? new Date(Math.min(...revoked)).toISOString()
        : null,
      maxRuns: row.max_runs,
      maxSteps: row.max_steps,
      usedRuns: row.used_runs,
      usedSteps: row.used_steps,
      providerCalls: providerUsage(row.id).calls,
      ...(scope.providerPolicy ? { providerUsage: providerUsage(row.id) } : {}),
    };
  };
  function ownerActor(state: StudioState, owner: GrantOwner) {
    const actor = resolveOwner(
      state,
      owner.userId,
      owner.personId,
      owner.email,
    );
    if (!actor || actor.id !== owner.personId || actor.active === false)
      return deny(
        "The delegation owner no longer has active studio access.",
        "AGENT_GRANT_OWNER_INACTIVE",
        401,
      );
    return actor;
  }
  function assertProjects(state: StudioState, actor: Person, ids: string[]) {
    if (
      !ids.every(
        (id) =>
          state.projects.some((project) => project.id === id) &&
          canProject(actor, id),
      )
    )
      return deny(
        "A delegated project is unavailable.",
        "AGENT_GRANT_PROJECT_UNAVAILABLE",
      );
  }
  function chain(row: GrantRow): GrantRow[] {
    const rows: GrantRow[] = [],
      seen = new Set<string>();
    let current: GrantRow | undefined = row;
    while (current) {
      if (seen.has(current.id) || rows.length >= 3) return deny();
      seen.add(current.id);
      rows.push(current);
      if (!current.parent_id) break;
      current = get(current.parent_id);
      if (!current) return deny();
    }
    const root = rows.at(-1)!;
    if (root.id !== row.root_id || root.parent_id !== null || root.depth !== 0)
      return deny();
    for (let index = 0; index < rows.length; index++) {
      const item = rows[index]!;
      if (
        item.root_id !== root.id ||
        item.depth !== rows.length - index - 1 ||
        item.user_id !== root.user_id ||
        item.person_id !== root.person_id ||
        item.email !== root.email
      )
        return deny();
    }
    return rows;
  }
  function authorize(grantId: string, state: StudioState): AuthorizedGrant {
    const row = get(grantId);
    if (!row)
      return deny("Delegation not found.", "AGENT_GRANT_NOT_FOUND", 404);
    const owner = {
        userId: row.user_id,
        personId: row.person_id,
        email: row.email,
      },
      actor = ownerActor(state, owner),
      currentEpoch = epoch();
    for (const ancestor of chain(row)) {
      if (ancestor.epoch !== currentEpoch)
        return deny(
          "This delegation belongs to an earlier execution epoch.",
          "AGENT_GRANT_EPOCH_CHANGED",
          401,
        );
      if (ancestor.revoked_at !== null)
        return deny("This delegation was revoked.", "AGENT_GRANT_REVOKED", 401);
      if (ancestor.expires_at <= now().getTime())
        return deny("This delegation has expired.", "AGENT_GRANT_EXPIRED", 401);
    }
    const grant = publicGrant(row);
    assertProjects(state, actor, grant.projectIds);
    return {
      grant,
      actor,
      rootId: row.root_id,
      principal: `delegation:${row.root_id}`,
      owner,
    };
  }
  function authenticate(token: string, state: StudioState): AuthorizedGrant {
    if (!/^helmd_[A-Za-z0-9_-]{43}$/.test(token))
      return deny(
        "Use a valid durable delegation credential.",
        "AGENT_GRANT_TOKEN_INVALID",
        401,
      );
    const row = db
      .prepare("SELECT id FROM agent_grants WHERE secret_hash=?")
      .get(hash(token)) as { id: string } | undefined;
    if (!row)
      return deny(
        "Use a valid durable delegation credential.",
        "AGENT_GRANT_TOKEN_INVALID",
        401,
      );
    return authorize(row.id, state);
  }
  function remaining(grantId: string, state: StudioState) {
    authorize(grantId, state);
    const ancestors = chain(get(grantId)!);
    const available = ancestors.map((row) => {
      const policy = publicGrant(row).providerPolicy,
        used = providerUsage(row.id);
      return {
        runs: row.max_runs - row.used_runs,
        steps: row.max_steps - row.used_steps,
        calls: (policy?.maxCalls ?? 0) - used.calls,
        inputBytes: (policy?.maxInputBytes ?? 0) - used.inputBytes,
        outputTokens: (policy?.maxOutputTokens ?? 0) - used.outputTokens,
      };
    });
    return Object.fromEntries(
      (["runs", "steps", "calls", "inputBytes", "outputTokens"] as const).map(
        (key) => [
          key,
          Math.max(0, Math.min(...available.map((item) => item[key]))),
        ],
      ),
    ) as (typeof available)[number];
  }
  function assertScope(
    grant: PublicGrant,
    input: Omit<GrantReservation, "runId">,
  ) {
    if (
      !grant.workflows.includes(input.workflow) ||
      !input.projectIds.length ||
      !input.projectIds.every((id) => grant.projectIds.includes(id)) ||
      !input.actions.every((action) => grant.allowedActions.includes(action))
    )
      return deny(
        "The requested work is outside this delegation.",
        "AGENT_GRANT_SCOPE_DENIED",
      );
    if (
      !Number.isInteger(input.steps) ||
      input.steps < 1 ||
      input.steps > (input.workflow === "project-plan-agent" ? 44 : 20)
    )
      return deny(
        "Use a bounded supported workflow.",
        "AGENT_GRANT_SCOPE_DENIED",
      );
  }
  function assertProviderScope(
    grant: PublicGrant,
    input: Pick<AgentProviderReservation, "provider" | "model">,
  ) {
    if (
      !grant.workflows.some(
        (name) => name === "project-agent" || name === "project-plan-agent",
      ) ||
      !grant.providerPolicy ||
      grant.providerPolicy.provider !== input.provider ||
      !grant.providerPolicy.models.includes(input.model)
    )
      return deny(
        "The provider or model is outside this delegation.",
        "AGENT_PROVIDER_SCOPE_DENIED",
      );
  }
  function issue(
    state: StudioState,
    owner: GrantOwner,
    raw: unknown,
    parent?: GrantRow,
  ) {
    requireTransaction();
    const input = parse(agentGrantInputSchema, raw),
      actor = ownerActor(state, owner),
      at = now().getTime(),
      expiresAt = Date.parse(input.expiresAt);
    if (expiresAt <= at || expiresAt > at + 90 * 86400000)
      return deny(
        "Choose a future expiry within 90 days.",
        "AGENT_GRANT_EXPIRY_INVALID",
        400,
      );
    assertProjects(state, actor, input.projectIds);
    if (parent) {
      const scope = publicGrant(parent);
      if (
        !input.projectIds.every((id) => scope.projectIds.includes(id)) ||
        !input.workflows.every((workflow) =>
          scope.workflows.includes(workflow),
        ) ||
        !input.allowedActions.every((action) =>
          scope.allowedActions.includes(action),
        ) ||
        input.maxDepth > scope.maxDepth - 1 ||
        expiresAt > parent.expires_at ||
        chain(parent).some(
          (ancestor) =>
            input.maxRuns > ancestor.max_runs - ancestor.used_runs ||
            input.maxSteps > ancestor.max_steps - ancestor.used_steps,
        )
      )
        return deny(
          "A child delegation must fit its parent scope and remaining budget.",
          "AGENT_GRANT_ATTENUATION_REQUIRED",
        );
      if (input.providerPolicy) {
        const child = input.providerPolicy;
        if (
          chain(parent).some((ancestor) => {
            const policy = publicGrant(ancestor).providerPolicy,
              used = providerUsage(ancestor.id);
            return (
              !policy ||
              child.provider !== policy.provider ||
              !child.models.every((model) => policy.models.includes(model)) ||
              child.maxCalls > policy.maxCalls - used.calls ||
              child.maxInputBytes > policy.maxInputBytes - used.inputBytes ||
              child.maxOutputTokens > policy.maxOutputTokens - used.outputTokens
            );
          })
        )
          return deny(
            "A child provider policy must fit every ancestor scope and remaining budget.",
            "AGENT_GRANT_ATTENUATION_REQUIRED",
          );
      }
    }
    const id = randomUUID(),
      token = `helmd_${randomBytes(32).toString("base64url")}`,
      rootId = parent?.root_id ?? id;
    db.prepare(
      "INSERT INTO agent_grants(id,parent_id,root_id,user_id,person_id,email,epoch,secret_hash,body,depth,created_at,expires_at,max_runs,max_steps) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      parent?.id ?? null,
      rootId,
      owner.userId,
      owner.personId,
      owner.email,
      epoch(),
      hash(token),
      JSON.stringify(input),
      (parent?.depth ?? -1) + 1,
      at,
      expiresAt,
      input.maxRuns,
      input.maxSteps,
    );
    return { grant: publicGrant(get(id)!), token };
  }
  function createRoot(state: StudioState, owner: GrantOwner, input: unknown) {
    return issue(state, owner, input);
  }
  function delegate(parentId: string, state: StudioState, input: unknown) {
    const parent = authorize(parentId, state);
    return issue(state, parent.owner, input, get(parentId)!);
  }
  function list(state: StudioState, owner: GrantOwner): PublicGrant[] {
    ownerActor(state, owner);
    return (
      db
        .prepare(
          "SELECT * FROM agent_grants WHERE user_id=? AND person_id=? AND email=? ORDER BY created_at DESC,id",
        )
        .all(owner.userId, owner.personId, owner.email) as GrantRow[]
    ).map(publicGrant);
  }
  function revoke(id: string, state: StudioState, owner: GrantOwner) {
    requireTransaction();
    ownerActor(state, owner);
    const row = get(id);
    if (
      !row ||
      row.user_id !== owner.userId ||
      row.person_id !== owner.personId ||
      row.email !== owner.email
    )
      return deny("Delegation not found.", "AGENT_GRANT_NOT_FOUND", 404);
    db.prepare(
      "UPDATE agent_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?",
    ).run(now().getTime(), id);
    return publicGrant(get(id)!);
  }
  function reserve(
    grantId: string,
    state: StudioState,
    raw: GrantReservation,
  ): PublicGrant {
    requireTransaction();
    const input = parse(grantReservationSchema, raw),
      authorized = authorize(grantId, state);
    assertScope(authorized.grant, input);
    const fingerprint = hash(
      JSON.stringify({
        grantId,
        workflow: input.workflow,
        projectIds: [...input.projectIds].sort(),
        actions: [...input.actions].sort(),
        steps: input.steps,
      }),
    );
    const previous = db
      .prepare(
        "SELECT fingerprint FROM agent_grant_reservations WHERE run_id=?",
      )
      .get(input.runId) as { fingerprint: string } | undefined;
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        return deny(
          "This run already reserved a different delegation budget.",
          "AGENT_GRANT_RESERVATION_CONFLICT",
          409,
        );
      return authorized.grant;
    }
    const ancestors = chain(get(grantId)!);
    if (
      ancestors.some(
        (row) =>
          row.used_runs >= row.max_runs ||
          row.used_steps + input.steps > row.max_steps,
      )
    )
      return deny(
        "This delegation has no remaining budget for the run.",
        "AGENT_GRANT_BUDGET_EXHAUSTED",
        409,
      );
    db.exec("SAVEPOINT agent_grant_reserve");
    try {
      for (const row of ancestors) {
        const result = db
          .prepare(
            "UPDATE agent_grants SET used_runs=used_runs+1,used_steps=used_steps+? WHERE id=? AND used_runs<max_runs AND used_steps+?<=max_steps",
          )
          .run(input.steps, row.id, input.steps);
        if (result.changes !== 1)
          deny(
            "This delegation budget changed.",
            "AGENT_GRANT_BUDGET_EXHAUSTED",
            409,
          );
      }
      db.prepare(
        "INSERT INTO agent_grant_reservations(run_id,grant_id,root_id,fingerprint,steps,created_at) VALUES(?,?,?,?,?,?)",
      ).run(
        input.runId,
        grantId,
        authorized.rootId,
        fingerprint,
        input.steps,
        now().getTime(),
      );
      db.exec("RELEASE agent_grant_reserve");
    } catch (error) {
      db.exec("ROLLBACK TO agent_grant_reserve; RELEASE agent_grant_reserve");
      throw error;
    }
    return publicGrant(get(grantId)!);
  }
  /** Reserve the complete request envelope before dispatch; never refund an
   * ambiguous external outcome or use reported usage to reopen authority. */
  function reserveProvider(
    grantId: string,
    state: StudioState,
    raw: AgentProviderReservation,
  ): PublicGrant {
    requireTransaction();
    const input = parse(providerReservationSchema, raw),
      authorized = authorize(grantId, state);
    assertProviderScope(authorized.grant, input);
    const fingerprint = hash(JSON.stringify({ grantId, ...input }));
    if (
      input.callKey &&
      !authorized.grant.workflows.includes("project-plan-agent")
    )
      return deny(
        "Tool turns require planning authority.",
        "AGENT_PROVIDER_SCOPE_DENIED",
      );
    const previous = (
      input.callKey
        ? db
            .prepare(
              "SELECT fingerprint FROM agent_provider_turn_reservations WHERE run_id=? AND call_key=?",
            )
            .get(input.runId, input.callKey)
        : db
            .prepare(
              "SELECT fingerprint FROM agent_provider_reservations WHERE run_id=?",
            )
            .get(input.runId)
    ) as { fingerprint: string } | undefined;
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        return deny(
          "This run already reserved a different provider request.",
          "AGENT_PROVIDER_RESERVATION_CONFLICT",
          409,
        );
      return authorized.grant;
    }
    const ancestors = chain(get(grantId)!);
    for (const ancestor of ancestors) {
      const grant = publicGrant(ancestor),
        used = providerUsage(ancestor.id);
      assertProviderScope(grant, input);
      const policy = grant.providerPolicy!;
      if (
        used.calls + 1 > policy.maxCalls ||
        used.inputBytes + input.inputBytes > policy.maxInputBytes ||
        used.outputTokens + input.maxOutputTokens > policy.maxOutputTokens
      )
        return deny(
          "The shared provider budget is exhausted.",
          "AGENT_PROVIDER_BUDGET_EXHAUSTED",
          409,
        );
    }
    db.exec("SAVEPOINT agent_provider_reserve");
    try {
      for (const ancestor of ancestors)
        db.prepare(
          "INSERT INTO agent_provider_usage(grant_id,calls,input_bytes,output_tokens) VALUES(?,1,?,?) ON CONFLICT(grant_id) DO UPDATE SET calls=calls+1,input_bytes=input_bytes+excluded.input_bytes,output_tokens=output_tokens+excluded.output_tokens",
        ).run(ancestor.id, input.inputBytes, input.maxOutputTokens);
      if (input.callKey)
        db.prepare(
          "INSERT INTO agent_provider_turn_reservations(run_id,call_key,grant_id,fingerprint,input_bytes,output_tokens,created_at) VALUES(?,?,?,?,?,?,?)",
        ).run(
          input.runId,
          input.callKey,
          grantId,
          fingerprint,
          input.inputBytes,
          input.maxOutputTokens,
          now().getTime(),
        );
      else
        db.prepare(
          "INSERT INTO agent_provider_reservations(run_id,grant_id,fingerprint,input_bytes,output_tokens,created_at) VALUES(?,?,?,?,?,?)",
        ).run(
          input.runId,
          grantId,
          fingerprint,
          input.inputBytes,
          input.maxOutputTokens,
          now().getTime(),
        );
      db.exec("RELEASE agent_provider_reserve");
    } catch (error) {
      db.exec(
        "ROLLBACK TO agent_provider_reserve; RELEASE agent_provider_reserve",
      );
      throw error;
    }
    return publicGrant(get(grantId)!);
  }
  return {
    createRoot,
    delegate,
    list,
    revoke,
    authenticate,
    authorize,
    assertScope,
    reserve,
    remaining,
    assertProviderScope,
    reserveProvider,
    executionEpoch: epoch,
  };
}
export type GrantStore = ReturnType<typeof createGrantStore>;
