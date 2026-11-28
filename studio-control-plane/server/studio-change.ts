import { backfillOpportunityCloseDates } from "./opportunity-close-dates.js";
import { finalizeTimeImportChunk } from "./time-import.js";
import { createPreUpgradeBackup } from "./pre-upgrade-backup.js";
import { runDueGrowthPlaybooks, validateCrmGrowthState } from "./crm-growth.js";
import { canAccessFinance } from "../shared/permissions.js";
import { defaultAvatarColor } from "../shared/avatar-colors.js";
import {
  promoteStudioSchema,
  validateStudioState,
  STUDIO_SCHEMA_VERSION,
} from "./studio-data.js";
import type { CrmCaptureLookup } from "../shared/crm-capture.js";
import { attachmentBytes, attachmentInputSchema } from "./task-attachments.js";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Request } from "express";
import { z } from "zod";
import type { Person, Receipt, StudioState } from "../shared/types.js";
import type { createStudioAuth } from "./auth.js";
import { hasAuthorization } from "./agent-auth.js";
import { buzzIdentityActor } from "./nostr-auth.js";
import {
  bootstrapOptionsSchema,
  type BootstrapOptions,
} from "./auth-cli-options.js";
import { createAuditStore } from "./audit-store.js";
import {
  applyAction,
  authorizeReplay,
  DomainError,
  visibleState,
} from "./domain.js";
import { importActions, type ExternalLookup } from "./finance-domain.js";
import type { ActivityLookup } from "./connector-imports.js";
import { makeSeed } from "./seed.js";
import { makeEmptyStudio, migrateStudioState } from "./studio-data.js";
import { publishWorkflowActivity } from "./operational-review.js";
import type { PreparedChangeSet } from "../shared/ontology-actions.js";
import {
  normalizePreparedSteps,
  preparedActionVersions,
  resolvePreparedStepPayload,
} from "./ontology/actions.js";
import { ontologyVersion } from "./ontology/registry.js";
import {
  commitChangeSetSchema,
  contentDigest,
  prepareChangeSetSchema,
  simulateChangeSet,
  staleChangeSet,
  validateChangeSetEvidence,
} from "./ontology/change-sets.js";

// A write token can work on its owner's time, but it does not inherit a manager's team-wide time authority.
function authorizeAgentTime(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
) {
  if (!action.startsWith("time.") && !action.startsWith("timer.")) return;
  const key = typeof payload.id === "string" ? payload.id : "";
  const owner = action.startsWith("time.pending.")
    ? state.pendingTimeIntervals?.find((item) => item.id === key)?.timer
        .personId
    : action === "time.restore" || action === "timer.restore"
      ? state.timeTrash?.find((item) => item.record.id === key)?.record.personId
      : action.startsWith("timer.")
        ? state.timers.find((item) => item.id === key)?.personId
        : state.timeEntries.find((item) => item.id === key)?.personId;
  if (
    (action === "time.restore" || action === "timer.restore") &&
    owner &&
    owner !== actor.id
  )
    throw new DomainError(404, "This deleted record is no longer available");
  if (
    (typeof payload.personId === "string" && payload.personId !== actor.id) ||
    (owner && owner !== actor.id)
  )
    throw new DomainError(
      403,
      "Agent tokens can change only their owner’s time.",
      "AGENT_TIME_OWNER_REQUIRED",
    );
}

type Account = ReturnType<typeof createStudioAuth>;
type Session = Awaited<ReturnType<Account["sessionForRequest"]>>;
type Agent = ReturnType<Account["agents"]["authenticate"]>;
type Activation = {
  accessId: string;
  kind: "bootstrap" | "invitation";
  userId: string;
  email: string;
  personId: string | null;
  owner?: {
    name: string;
    studioName: string;
    timezone: string;
    currency: string;
  };
};
type SavedChange = {
  state: StudioState;
  receipt: Receipt;
  tag?: string | null;
  beforeVisibleState?: StudioState;
};
type ValidatedChange = {
  valid: true;
  action: string;
  expectedRevision: number;
  result: Record<string, unknown>;
};
export type AuthorizedStudioSnapshot = {
  state: StudioState;
  actor: Person | null;
  session: Session;
  agent: Agent | undefined;
};
export interface AgentRunTransaction {
  read(): StudioState;
  inspectPrepared(
    actor: Person,
    principal: string,
    id: string,
  ): PreparedChangeSet & {
    evidence: { type: "Source" | "Review"; id: string; version: number }[];
    operationalProjection: boolean;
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
  commit(actor: Person, principal: string, input: unknown): SavedChange;
  commitReviewed(actor: Person, principal: string, input: unknown): SavedChange;
}
type InternalSnapshot = AuthorizedStudioSnapshot & {
  executionPrincipal?: string;
};
export interface StudioChangeOwner {
  transactAgentRun<T>(work: (tx: AgentRunTransaction) => T): Promise<T>;
  transactAgentRequest<T>(
    request: Request,
    work: (snapshot: AuthorizedStudioSnapshot, tx: AgentRunTransaction) => T,
    write?: boolean,
  ): Promise<T>;
  setNotificationRecorder(
    recorder: (
      state: StudioState,
      before: string,
      actorId: string,
      receipt: Receipt,
    ) => void,
  ): void;
  setCrmEnrichmentRecorder(
    recorder: (state: StudioState, before: string, actorId: string) => void,
  ): void;
  setRevisionListener(listener: (revision: number) => void): void;
  writeCrmEnrichment<T>(
    actorId: string,
    work: (state: StudioState, actor: Person) => T,
  ): Promise<T>;
  read(): StudioState;
  readCached(): StudioState;
  runGrowthPlaybooks(): Promise<number>;
  readAuthorizedSnapshot(request: Request): Promise<AuthorizedStudioSnapshot>;
  readAuthorizedSnapshotWithTag(
    request: Request,
  ): Promise<AuthorizedStudioSnapshot & { tag: string | null }>;
  stateTag(request: Request): Promise<string | null>;
  change(
    request: Request,
    input: unknown,
    validateOnly?: boolean,
    compact?: boolean,
    includeBefore?: boolean,
  ): Promise<SavedChange | ValidatedChange>;
  changeTimeImport(request: Request, input: unknown): Promise<Receipt>;
  prepareChangeSet(
    request: Request,
    input: unknown,
  ): Promise<PreparedChangeSet>;
  getChangeSet(request: Request, id: string): Promise<PreparedChangeSet>;
  commitChangeSet(request: Request, input: unknown): Promise<SavedChange>;
  writeAccountSettings<T>(
    request: Request,
    work: (state: StudioState, actor: Person) => T,
  ): Promise<T>;
  assertOwnerSetupAvailable(): void;
  createBootstrapToken(
    options: BootstrapOptions,
    baseURL: string,
  ): { token: string; expiresAt: string; link: string };
  activateAccount(input: Activation): void;
}

const expectedIdentitySchema = z
  .object({
    studioId: z.string().min(1).max(200),
    personId: z.string().min(1).max(200),
    userId: z.string().min(1).max(200).nullable(),
  })
  .strict();
const envelope = z
  .object({
    action: z.string().min(1).max(80),
    payload: z.record(z.string(), z.unknown()),
    expectedRevision: z.number().int().positive(),
    idempotencyKey: z.string().min(8).max(200),
    expectedIdentity: expectedIdentitySchema.optional(),
  })
  .strict();
const validationEnvelope = envelope.extend({
  idempotencyKey: envelope.shape.idempotencyKey.optional(),
});
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const revisionIndependentActions = new Set([
  "timer.start",
  "timer.update",
  "timer.stop",
  "timer.switch",
  "timer.discard",
  "time.create",
]);
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;

/** Owns the order that makes a studio change complete: current identity and
 * records, authority, revision/replay, domain change, private consequences, and
 * one workspace/receipt/audit commit. No mutable workspace cache is retained. */
export function createStudioChanges({
  db,
  demo,
  now,
  account: currentAccount,
  external,
  activity,
  capture,
}: {
  db: DatabaseSync;
  demo: boolean;
  now: () => Date;
  account: () => Account | null;
  external?: () => ExternalLookup | undefined;
  activity?: () => ActivityLookup | undefined;
  capture?: () => CrmCaptureLookup | undefined;
}): StudioChangeOwner {
  // Keep the migration check, backup and rewrite under one SQLite writer lock.
  // In particular, do not create missing tables in an existing workspace until
  // its pre-migration snapshot has been verified.
  db.exec("BEGIN IMMEDIATE");
  try {
    const hasWorkspace = !!db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace'",
      )
      .get();
    const stored = hasWorkspace
      ? (db.prepare("SELECT body FROM workspace WHERE id=1").get() as
          | { body: string }
          | undefined)
      : undefined;
    if (hasWorkspace && !stored)
      throw new Error(
        "The existing workspace table has no studio record. Restore or inspect the database before starting Helm.",
      );
    const original = stored
      ? (JSON.parse(stored.body) as StudioState)
      : undefined;
    const migrated = original ? migrateStudioState(original) : undefined;
    if (
      migrated &&
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_log'",
        )
        .get()
    )
      backfillOpportunityCloseDates(db, migrated, original?.schemaVersion ?? 1);
    if (migrated && migrated.demo !== demo)
      throw new Error(
        "This database belongs to a different mode. Use data/studio.sqlite for real data or explicit RADISH_DEMO=true for the sample database.",
      );
    const migratedBody = migrated ? JSON.stringify(migrated) : undefined;
    if (stored && migratedBody !== stored.body)
      createPreUpgradeBackup(db, "startup migration", now());
    db.exec(`CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_attachment_blobs (id TEXT PRIMARY KEY, body BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (actor_id TEXT NOT NULL, retry_key TEXT NOT NULL, fingerprint TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(actor_id,retry_key));
    CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, before_body TEXT NOT NULL, after_body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_change_sets (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, principal TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS helm_change_sets_owner ON helm_change_sets(actor_id,status,expires_at);`);
    if (!stored) {
      const seed = demo ? makeSeed() : makeEmptyStudio({ now: now() });
      for (const offer of seed.offers)
        if (offer.artifactText) offer.artifactHash = digest(offer.artifactText);
      const initial = migrateStudioState(seed);
      db.prepare("INSERT INTO workspace (id,revision,body) VALUES (1,?,?)").run(
        initial.revision,
        JSON.stringify(initial),
      );
    } else if (migratedBody !== stored.body)
      db.prepare("UPDATE workspace SET body=? WHERE id=1").run(migratedBody!);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const auditStore = createAuditStore(db);
  const workspaceSelect = db.prepare("SELECT body FROM workspace WHERE id=1");
  let formatterTimezone = "",
    dayFormatter: Intl.DateTimeFormat | undefined;

  const revisionSelect = db.prepare(
    "SELECT revision FROM workspace WHERE id=1",
  );
  const dataVersionSelect = db.prepare("PRAGMA data_version");
  const totalChangesSelect = db.prepare("SELECT total_changes() AS n");
  const bootTag = randomUUID();
  let parsedRevision: number | undefined, parsedDataVersion: number | undefined;
  let cachedSnapshot:
    | {
        revision: number;
        dataVersion: number;
        totalChanges: number;
        rawBody: string;
        parsed: StudioState;
      }
    | undefined;
  function formatToday(timezone: string): string {
    if (!dayFormatter || formatterTimezone !== timezone) {
      formatterTimezone = timezone;
      dayFormatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: formatterTimezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
    }
    return dayFormatter.format(now());
  }
  function loadCachedSnapshot(): {
    revision: number;
    dataVersion: number;
    totalChanges: number;
    rawBody: string;
    parsed: StudioState;
  } {
    const revRow = revisionSelect.get() as { revision: number };
    const dataVersion = (dataVersionSelect.get() as { data_version: number })
      .data_version;
    const totalChanges = (totalChangesSelect.get() as { n: number }).n;
    if (
      cachedSnapshot &&
      cachedSnapshot.revision === revRow.revision &&
      cachedSnapshot.dataVersion === dataVersion &&
      cachedSnapshot.totalChanges === totalChanges
    ) {
      return cachedSnapshot;
    }
    const row = workspaceSelect.get() as { body: string };
    const parsed = JSON.parse(row.body) as StudioState;
    parsedRevision = parsed.revision;
    parsedDataVersion = dataVersion;
    cachedSnapshot = {
      revision: parsed.revision,
      dataVersion,
      totalChanges,
      rawBody: row.body,
      parsed,
    };
    return cachedSnapshot;
  }
  function readCached(): StudioState {
    const entry = loadCachedSnapshot();
    const today = formatToday(entry.parsed.studio.timezone);
    return { ...entry.parsed, studio: { ...entry.parsed.studio, today } };
  }
  function read(): StudioState {
    const entry = loadCachedSnapshot();
    const state = structuredClone(entry.parsed);
    state.studio.today = formatToday(state.studio.timezone);
    return state;
  }

  let transactionBackupTaken = false;
  function transaction<T>(write: boolean, work: () => T): T {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    transactionBackupTaken = false;
    try {
      // A promotion backup must be compared before *any* SQL side effects are staged.
      // At the current version no command can promote beyond this reader's maximum.
      if (write) {
        const row = db
          .prepare(
            "SELECT json_extract(body,'$.schemaVersion') version FROM workspace WHERE id=1",
          )
          .get() as { version: number | null };
        if ((row.version ?? 1) < STUDIO_SCHEMA_VERSION) {
          createPreUpgradeBackup(db, "schema promotion preflight", now());
          transactionBackupTaken = true;
        }
      }
      const result = work();
      db.exec("COMMIT");
      if (write && pendingCommittedRevision !== undefined) {
        const rev = pendingCommittedRevision;
        pendingCommittedRevision = undefined;
        queueMicrotask(() => {
          try {
            revisionListener?.(rev);
          } catch {
            /* Best-effort SSE hint. */
          }
        });
      }
      return result;
    } catch (error) {
      cachedSnapshot = undefined;
      pendingCommittedRevision = undefined;
      db.exec("ROLLBACK");
      throw error;
    } finally {
      transactionBackupTaken = false;
    }
  }
  function exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    const account = currentAccount();
    return account ? account.runExclusive(work) : Promise.resolve().then(work);
  }
  function shared<T>(work: () => Promise<T> | T): Promise<T> {
    const account = currentAccount();
    return account
      ? account.runExclusive.shared(work)
      : Promise.resolve().then(work);
  }
  function demoActor(request: Request, state: StudioState): Person | null {
    if (!demo) return null;
    const token = request.headers.cookie
      ?.split(";")
      .map((value) => value.trim())
      .find((value) => value.startsWith("radish_session="))
      ?.slice("radish_session=".length);
    if (!token) return null;
    const session = db
      .prepare("SELECT person_id,expires_at FROM sessions WHERE token_hash=?")
      .get(digest(token)) as
      | { person_id: string; expires_at: number }
      | undefined;
    return session && session.expires_at > now().getTime()
      ? (state.people.find(
          (person) =>
            person.id === session.person_id && person.active !== false,
        ) ?? null)
      : null;
  }
  // This must run after the framework lookup and inside the same synchronous
  // transaction as the workspace read. The framework result alone is not authority.
  function currentSnapshot(
    request: Request,
    session: Session,
    write = false,
  ): AuthorizedStudioSnapshot {
    const account = currentAccount(),
      state = write ? read() : readCached();
    const agent =
      account && hasAuthorization(request)
        ? account.agents.authenticate(request, state, write)
        : undefined;
    const actor =
      agent?.actor ??
      (demo
        ? demoActor(request, state)
        : (buzzIdentityActor(request, state, now()) ??
          account?.actorForSession(session, state) ??
          null));
    return { state, actor, session, agent };
  }
  async function sessionFor(request: Request): Promise<Session> {
    const account = currentAccount();
    if (!account && hasAuthorization(request))
      throw new DomainError(401, "Agent tokens require a real studio account");
    return account && !hasAuthorization(request)
      ? account.sessionForRequest(request)
      : null;
  }
  // A projected browser state depends only on the stored revision, the studio
  // date and the signed-in person's binding. This validator is computed without
  // parsing the workspace so an unchanged poll can answer 304. It returns null
  // whenever that cannot be established cheaply; the caller then reads in full.
  // Called only inside the same transaction as the workspace revision check.
  function tagFor(
    request: Request,
    session: Session,
    projectedToday?: string,
  ): string | null {
    if (hasAuthorization(request)) return null;
    const row = revisionSelect.get() as { revision: number } | undefined;
    if (!row || row.revision !== parsedRevision || !dayFormatter) return null;
    let identity: string;
    if (demo) {
      const token = request.headers.cookie
        ?.split(";")
        .map((value) => value.trim())
        .find((value) => value.startsWith("radish_session="))
        ?.slice("radish_session=".length);
      const stored = token
        ? (db
            .prepare(
              "SELECT person_id,expires_at FROM sessions WHERE token_hash=?",
            )
            .get(digest(token)) as
            | { person_id: string; expires_at: number }
            | undefined)
        : undefined;
      if (!stored || stored.expires_at <= now().getTime()) return null;
      identity = `demo:${stored.person_id}`;
    } else {
      if (!session) return null;
      const live = db
        .prepare("SELECT userId FROM session WHERE id=? AND expiresAt>?")
        .get(session.session.id, Date.now()) as { userId: string } | undefined;
      if (!live || live.userId !== session.user.id) return null;
      const binding = db
        .prepare(
          "SELECT person_id,email FROM radish_auth_bindings WHERE user_id=?",
        )
        .get(live.userId) as { person_id: string; email: string } | undefined;
      if (!binding) return null;
      identity = `account:${session.session.id}:${binding.person_id}:${binding.email}`;
    }
    // data_version changes when another connection (a maintenance script) commits.
    const external = (
      db.prepare("PRAGMA data_version").get() as { data_version: number }
    ).data_version;
    if (external !== parsedDataVersion) return null;
    return digest(
      JSON.stringify([
        bootTag,
        row.revision,
        external,
        projectedToday ?? dayFormatter.format(now()),
        identity,
      ]),
    );
  }
  function stateTag(request: Request): Promise<string | null> {
    if (hasAuthorization(request)) return Promise.resolve(null);
    return shared(async () => {
      const session = await sessionFor(request);
      return transaction(false, () => tagFor(request, session));
    });
  }
  function readAuthorizedSnapshot(
    request: Request,
  ): Promise<AuthorizedStudioSnapshot> {
    return shared(async () => {
      const session = await sessionFor(request);
      return transaction(false, () => currentSnapshot(request, session));
    });
  }
  function readAuthorizedSnapshotWithTag(
    request: Request,
  ): Promise<AuthorizedStudioSnapshot & { tag: string | null }> {
    return shared(async () => {
      const session = await sessionFor(request);
      return transaction(false, () => {
        const snapshot = currentSnapshot(request, session);
        // Derive the validator from the exact authorized snapshot under the same
        // transaction; a concurrent write must never tag older response data.
        const tag = snapshot.actor
          ? tagFor(request, session, snapshot.state.studio.today)
          : null;
        return { ...snapshot, tag };
      });
    });
  }
  function writeAccountSettings<T>(
    request: Request,
    work: (state: StudioState, actor: Person) => T,
  ): Promise<T> {
    if (!currentAccount())
      return Promise.reject(
        new DomainError(
          403,
          "Time intelligence is unavailable in the sample studio.",
        ),
      );
    if (hasAuthorization(request))
      return Promise.reject(
        new DomainError(
          403,
          "Use your signed-in account to manage studio settings.",
        ),
      );
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(true, () => {
        const { state, actor } = currentSnapshot(request, session);
        if (!actor) throw new DomainError(401, "Sign in to continue.");
        return work(state, actor);
      });
    });
  }

  let notificationRecorder:
    | Parameters<StudioChangeOwner["setNotificationRecorder"]>[0]
    | undefined;
  let crmEnrichmentRecorder:
    | Parameters<StudioChangeOwner["setCrmEnrichmentRecorder"]>[0]
    | undefined;
  let revisionListener: ((revision: number) => void) | undefined;
  let pendingCommittedRevision: number | undefined;
  function persist(
    state: StudioState,
    before: string,
    event: { id: string; actorId: string; action: string; createdAt: string },
    receipt?: {
      retryKey: string;
      fingerprint: string;
      body: Receipt;
      notify?: boolean;
      writeWorkspace?: boolean;
    },
  ) {
    // Reject any workspace that would fail the exact startup migration/validation path.
    migrateStudioState(state);
    const after = JSON.stringify(state);
    if (receipt?.writeWorkspace !== false && !transactionBackupTaken) {
      const current = db
        .prepare(
          "SELECT json_extract(body,'$.schemaVersion') version FROM workspace WHERE id=1",
        )
        .get() as { version: number | null };
      if ((state.schemaVersion ?? 1) > (current.version ?? 1))
        throw new Error(
          "Schema promotion requires a verified pre-upgrade snapshot. Retry after refreshing the workspace.",
        );
    }
    if (receipt?.writeWorkspace !== false) {
      db.prepare("UPDATE workspace SET revision=?,body=? WHERE id=1").run(
        state.revision,
        after,
      );
      const dataVersion = (dataVersionSelect.get() as { data_version: number })
        .data_version;
      const totalChanges = (totalChangesSelect.get() as { n: number }).n;
      parsedRevision = state.revision;
      parsedDataVersion = dataVersion;
      cachedSnapshot = {
        revision: state.revision,
        dataVersion,
        totalChanges,
        rawBody: after,
        parsed: structuredClone(state),
      };
      pendingCommittedRevision = state.revision;
    }
    if (receipt)
      db.prepare(
        "INSERT INTO receipts (actor_id,retry_key,fingerprint,body) VALUES (?,?,?,?)",
      ).run(
        event.actorId,
        receipt.retryKey,
        receipt.fingerprint,
        JSON.stringify(receipt.body),
      );
    db.prepare(
      "INSERT INTO audit_log (id,actor_id,action,revision,created_at,before_body,after_body) VALUES (?,?,?,?,?,?,?)",
    ).run(
      event.id,
      event.actorId,
      event.action,
      state.revision,
      event.createdAt,
      auditStore.encode(before),
      auditStore.encode(after, state),
    );
    if (receipt && receipt.notify !== false) {
      notificationRecorder?.(state, before, event.actorId, receipt.body);
      crmEnrichmentRecorder?.(state, before, event.actorId);
    }
  }
  function writeCrmEnrichment<T>(
    actorId: string,
    work: (state: StudioState, actor: Person) => T,
  ): Promise<T> {
    return exclusive(() =>
      transaction(true, () => {
        const state = read(),
          actor = state.people.find((person) => person.id === actorId);
        if (!actor || !canAccessFinance(actor))
          throw new DomainError(
            403,
            "Automatic enrichment needs an active Partner with financial access.",
          );
        const before = JSON.stringify(state),
          result = work(state, actor);
        if (result && typeof (result as { then?: unknown }).then === "function")
          throw new Error(
            "CRM enrichment writes must finish within their transaction.",
          );
        if (JSON.stringify(state) !== before) {
          state.revision++;
          promoteStudioSchema(state);
          const action = "crm.enrichment.auto.apply",
            createdAt = now().toISOString();
          state.activities.unshift({
            id: randomUUID(),
            projectId: null,
            actorId,
            action,
            text: "Filled missing professional contact details from a matched provider record",
            createdAt,
            audience: "finance",
          });
          validateStudioState(state);
          persist(state, before, {
            id: randomUUID(),
            actorId,
            action,
            createdAt,
          });
        }
        return result;
      }),
    );
  }
  async function runGrowthPlaybooks(): Promise<number> {
    return exclusive(() =>
      transaction(true, () => {
        const state = read();
        if (
          !state.crmGrowth?.playbooks.some(
            (job) =>
              job.enabled &&
              job.status === "Scheduled" &&
              Date.parse(job.dueAt) <= now().getTime(),
          )
        )
          return 0;
        let count = 0;
        for (const actor of state.people.filter(canAccessFinance)) {
          if (
            !state.crmGrowth.playbooks.some(
              (job) =>
                job.recordedBy === actor.id &&
                job.enabled &&
                job.status === "Scheduled" &&
                Date.parse(job.dueAt) <= now().getTime(),
            )
          )
            continue;
          const before = JSON.stringify(state),
            createdAt = now().toISOString(),
            priorGrowth = JSON.stringify(state.crmGrowth);
          const result = runDueGrowthPlaybooks(
            state,
            actor,
            createdAt,
            (message, status) => {
              throw new DomainError(status ?? 422, message);
            },
          );
          if (priorGrowth === JSON.stringify(state.crmGrowth)) continue;
          state.revision++;
          validateCrmGrowthState(state);
          promoteStudioSchema(state);
          const action = "crm.growth.playbook.scheduled";
          state.activities.unshift({
            id: randomUUID(),
            projectId: null,
            actorId: actor.id,
            action,
            text: `Prepared ${result.suggestions} scheduled CRM review suggestions`,
            createdAt,
            audience: "finance",
          });
          persist(state, before, {
            id: randomUUID(),
            actorId: actor.id,
            action,
            createdAt,
          });
          count += result.ran;
        }
        return count;
      }),
    );
  }
  function assertRosterChange(
    state: StudioState,
    actor: Person,
    action: string,
    payload: Record<string, unknown>,
  ) {
    const account = currentAccount();
    if (!account || action !== "person.update") return;
    // Authorize before consulting private account metadata to avoid probing it.
    if (actor.role !== "Partner" || actor.type === "Contractor")
      throw new DomainError(
        403,
        "Only an internal Partner can manage people and access",
      );
    if (
      typeof payload.id === "string" &&
      typeof payload.email === "string" &&
      account.accountBound(payload.id)
    ) {
      const saved = state.people.find((person) => person.id === payload.id);
      if (normalizeEmail(saved?.email ?? "") !== normalizeEmail(payload.email))
        throw new DomainError(
          409,
          "A bound account email cannot be changed through the roster. Ask the operator for identity migration.",
        );
    }
  }
  function deactivatePerson(personId: string) {
    const account = currentAccount();
    if (!account) return;
    account.revokePersonRecovery(personId);
    const binding = db
      .prepare("SELECT user_id FROM radish_auth_bindings WHERE person_id=?")
      .get(personId) as { user_id: string } | undefined;
    if (binding)
      db.prepare("DELETE FROM session WHERE userId=?").run(binding.user_id);
    db.prepare(
      "DELETE FROM radish_access_tokens WHERE person_id=? AND consumed_at IS NULL",
    ).run(personId);
  }
  function change(
    request: Request,
    raw: unknown,
    validateOnly = false,
    compact = false,
    includeBefore = false,
  ): Promise<SavedChange | ValidatedChange> {
    const parsed = (validateOnly ? validationEnvelope : envelope).safeParse(
      raw,
    );
    if (!parsed.success)
      return Promise.reject(
        new DomainError(
          400,
          validateOnly
            ? "Provide action, payload, and expectedRevision"
            : "Provide action, payload, expectedRevision, and an idempotencyKey of at least 8 characters",
        ),
      );
    const input = parsed.data;
    const fingerprint = digest(
      JSON.stringify(
        canonical({ action: input.action, payload: input.payload }),
      ),
    );
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(!validateOnly, () => {
        const {
          state,
          actor,
          agent,
          session: currentSession,
        } = currentSnapshot(request, session, true);
        if (!actor)
          throw new DomainError(
            401,
            "Sign in to continue",
            "AUTH_REQUIRED",
            "Connect with helm login --pair.",
          );
        // An offline intent is bound to the originating studio and account inside
        // the write transaction, before idempotency lookup or any mutation.
        if (input.expectedIdentity) {
          const expected = input.expectedIdentity,
            currentUserId = currentSession?.user.id ?? null;
          if (
            agent ||
            !state.studio.id ||
            expected.studioId !== state.studio.id ||
            expected.personId !== actor.id ||
            expected.userId !== currentUserId ||
            (!demo && !currentSession)
          )
            throw new DomainError(
              409,
              "The active account or studio changed. This saved action was not sent.",
              "EXPECTED_IDENTITY_MISMATCH",
            );
        }
        // Retired share controls cannot change project-wide attachment access, including on retries.
        if (input.action === "assignment.attachment.share")
          throw new DomainError(
            410,
            "Attachments are visible to everyone with access to the project.",
          );
        if (hasAuthorization(request) && input.action === "crm.capture.import")
          throw new DomainError(
            403,
            "Use your signed-in account to review captured conversations",
          );
        if (hasAuthorization(request) && importActions.has(input.action))
          throw new DomainError(
            403,
            "This action requires a signed-in browser session",
            "AGENT_ACTION_NOT_PERMITTED",
          );
        const previous = validateOnly
          ? undefined
          : (db
              .prepare(
                "SELECT fingerprint,body FROM receipts WHERE actor_id=? AND retry_key=?",
              )
              .get(actor.id, input.idempotencyKey!) as
              | { fingerprint: string; body: string }
              | undefined);
        if (previous) {
          if (
            !timingSafeEqual(
              Buffer.from(previous.fingerprint),
              Buffer.from(fingerprint),
            )
          )
            throw new DomainError(
              409,
              "This retry key was already used for a different action",
            );
          const receipt = JSON.parse(previous.body) as Receipt;
          const audit = db
            .prepare("SELECT before_body FROM audit_log WHERE id=?")
            .get(receipt.id) as { before_body: string };
          const original = JSON.parse(
            auditStore.decode(audit.before_body),
          ) as StudioState;
          if (agent)
            authorizeAgentTime(original, actor, input.action, input.payload);
          authorizeReplay(state, actor, input.action, input.payload, original);
          return {
            state: compact ? state : visibleState(state, actor),
            receipt,
          };
        }
        // P-04: an unrelated colleague's write must not reject your own timer or a new entry.
        // These actions name the timer they change (or create a record) and the domain re-checks
        // ownership, locks and overlaps against current state. Edits of existing records keep
        // the workspace revision so a stale draft cannot overwrite a newer one.
        if (
          input.expectedRevision !== state.revision &&
          (agent || !revisionIndependentActions.has(input.action))
        )
          throw new DomainError(
            409,
            "This workspace changed. Refresh and reconcile your draft before saving.",
            "REVISION_CONFLICT",
            "Read the latest state and reconcile; do not blindly retry.",
          );
        if (input.action === "agent.ping") {
          if (!validateOnly)
            throw new DomainError(
              400,
              "agent.ping is validation-only.",
              "VALIDATION_ONLY",
              "Use /api/actions/validate or helm check.",
            );
          if (Object.keys(input.payload).length)
            throw new DomainError(
              422,
              "agent.ping requires an empty payload.",
              "INVALID_PAYLOAD",
            );
          return {
            valid: true as const,
            action: input.action,
            expectedRevision: input.expectedRevision,
            result: { writeAccess: true, persisted: false },
          };
        }
        if (agent)
          authorizeAgentTime(state, actor, input.action, input.payload);
        assertRosterChange(state, actor, input.action, input.payload);
        const before = validateOnly ? "" : JSON.stringify(state);
        const beforeVisibleState =
          !validateOnly &&
          !compact &&
          includeBefore &&
          input.expectedRevision === state.revision
            ? visibleState(state, actor)
            : undefined;
        const changed = applyAction(
          state,
          actor,
          input.action,
          input.payload,
          now(),
          external?.(),
          activity?.(),
          capture?.(),
        );
        if (validateOnly)
          return {
            valid: true as const,
            action: input.action,
            expectedRevision: input.expectedRevision,
            result: changed.result,
          };
        if (
          input.action === "assignment.comment" &&
          Array.isArray(input.payload.attachments) &&
          input.payload.attachments.length
        ) {
          const comment = state.assignments
            .find((task) => task.id === changed.result.id)
            ?.comments?.find((item) => item.id === changed.result.commentId);
          if (
            !comment?.attachments ||
            comment.attachments.length !== input.payload.attachments.length
          )
            throw new Error("Attachment metadata mismatch");
          for (let index = 0; index < comment.attachments.length; index++) {
            const file = attachmentInputSchema.parse(
              input.payload.attachments[index],
            );
            db.prepare(
              "INSERT INTO task_attachment_blobs (id,body) VALUES (?,?)",
            ).run(comment.attachments[index].id, attachmentBytes(file));
          }
        }
        state.revision++;
        if (input.action === "person.update" && input.payload.active === false)
          deactivatePerson(String(input.payload.id));
        const createdAt = now().toISOString();
        const receipt: Receipt = {
          id: randomUUID(),
          action: input.action,
          revision: state.revision,
          createdAt,
          result: changed.result,
        };
        if (
          ![
            "assignment.comments.read",
            "contractor.onboarding.update",
          ].includes(input.action)
        ) {
          const entry = {
            id: randomUUID(),
            projectId: changed.projectId,
            actorId: actor.id,
            action: input.action,
            text: changed.text || "Reconciled an existing conversion",
            createdAt,
            audience: changed.audience,
          };
          state.activities.unshift(entry);
          publishWorkflowActivity(state, entry);
        }
        if (input.action === "time.import.batch")
          finalizeTimeImportChunk(state, actor, now(), changed.result);
        persist(
          state,
          before,
          {
            id: receipt.id,
            actorId: actor.id,
            action: input.action,
            createdAt,
          },
          { retryKey: input.idempotencyKey!, fingerprint, body: receipt },
        );
        if (agent) currentAccount()!.agents.touch(agent.record.id);
        const tag = tagFor(request, session, state.studio.today);
        return {
          state: compact ? state : visibleState(state, actor),
          receipt,
          tag,
          ...(beforeVisibleState ? { beforeVisibleState } : {}),
        };
      });
    });
  }

  type StoredChangeSet = {
    plan: PreparedChangeSet;
    principal: string;
    actorHash: string;
    baseHash: string;
    afterHash: string;
    seed: string;
    evidence: z.infer<typeof prepareChangeSetSchema>["evidence"];
    operationalProjection?: boolean;
    retryKey?: string;
    children?: { key: string; receipt: Receipt }[];
  };
  function principalFor(snapshot: InternalSnapshot): string {
    if (snapshot.executionPrincipal) return snapshot.executionPrincipal;
    return snapshot.agent
      ? `agent:${snapshot.agent.record.id}`
      : `account:${snapshot.session?.user.id ?? "demo"}:${snapshot.actor!.id}`;
  }
  function planDigest(stored: StoredChangeSet): string {
    const {
      digest: _digest,
      receipt: _receipt,
      status: _status,
      ...plan
    } = stored.plan;
    return contentDigest({
      plan,
      principal: stored.principal,
      actorHash: stored.actorHash,
      baseHash: stored.baseHash,
      afterHash: stored.afterHash,
      seed: stored.seed,
      evidence: stored.evidence,
      ...(stored.operationalProjection ? { operationalProjection: true } : {}),
    });
  }
  function readPrepared(
    id: string,
    snapshot: InternalSnapshot,
  ): StoredChangeSet {
    if (!snapshot.actor)
      throw new DomainError(401, "Sign in to continue.", "AUTH_REQUIRED");
    const row = db
      .prepare(
        "SELECT body FROM helm_change_sets WHERE id=? AND actor_id=? AND principal=?",
      )
      .get(id, snapshot.actor.id, principalFor(snapshot)) as
      | { body: string }
      | undefined;
    if (!row)
      throw new DomainError(
        404,
        "Prepared change not found.",
        "CHANGE_SET_NOT_FOUND",
      );
    const stored = JSON.parse(row.body) as StoredChangeSet;
    if (contentDigest(snapshot.actor) !== stored.actorHash)
      throw new DomainError(
        403,
        "Your access changed. Prepare a new change set using your current permissions.",
        "CHANGE_SET_AUTHORITY_CHANGED",
      );
    if (stored.plan.digest !== planDigest(stored)) throw staleChangeSet();
    return stored;
  }
  function simulatePrepared(
    stored: StoredChangeSet,
    snapshot: AuthorizedStudioSnapshot,
  ) {
    if (Date.parse(stored.plan.expiresAt) <= now().getTime())
      throw new DomainError(
        410,
        "This prepared change expired. Prepare and review a new change set.",
        "CHANGE_SET_EXPIRED",
      );
    if (
      stored.plan.ontologyVersion !== ontologyVersion ||
      Object.entries(stored.plan.actionVersions).some(
        ([name, version]) =>
          preparedActionVersions[
            name as keyof typeof preparedActionVersions
          ] !== version,
      )
    )
      throw staleChangeSet();
    if (
      snapshot.state.revision !== stored.plan.expectedRevision ||
      contentDigest(snapshot.state) !== stored.baseHash
    )
      throw staleChangeSet();
    validateChangeSetEvidence(snapshot.state, snapshot.actor!, stored.evidence);
    const steps = normalizePreparedSteps(
      stored.plan.steps.map(({ key, action, payload }) => ({
        key,
        action,
        payload,
      })),
    );
    const simulated = simulateChangeSet(
      snapshot.state,
      snapshot.actor!,
      steps,
      stored.seed,
      new Date(stored.plan.createdAt),
      stored.operationalProjection
        ? { ...snapshot.actor!, financeAccess: false }
        : snapshot.actor!,
    );
    if (
      contentDigest(simulated.state) !== stored.afterHash ||
      contentDigest(simulated.effects) !== contentDigest(stored.plan.effects) ||
      contentDigest(simulated.steps) !== contentDigest(stored.plan.steps)
    )
      throw staleChangeSet();
    return simulated;
  }
  function authorizePreparedReplay(
    stored: StoredChangeSet,
    snapshot: AuthorizedStudioSnapshot,
  ) {
    const results = new Map<string, Record<string, unknown>>();
    for (const step of stored.plan.steps) {
      const child = stored.children?.find((item) => item.key === step.key);
      const audit =
        child &&
        (db
          .prepare("SELECT before_body FROM audit_log WHERE id=?")
          .get(child.receipt.id) as { before_body: string } | undefined);
      if (!audit) throw staleChangeSet();
      const original = JSON.parse(
        auditStore.decode(audit.before_body),
      ) as StudioState;
      const payload = resolvePreparedStepPayload(step, results);
      authorizeReplay(
        snapshot.state,
        snapshot.actor!,
        step.action,
        payload,
        original,
      );
      results.set(step.key, step.result);
    }
  }
  function prepareInTransaction(
    snapshot: InternalSnapshot,
    raw: unknown,
    options: {
      operationalProjection?: boolean;
      requiresHumanReview?: boolean;
    } = {},
  ): PreparedChangeSet {
    const parsed = prepareChangeSetSchema.safeParse(raw);
    if (!parsed.success)
      throw new DomainError(
        400,
        "Provide expectedRevision and 1 to 20 valid steps.",
        "CHANGE_SET_INPUT_INVALID",
      );
    if (Buffer.byteLength(JSON.stringify(parsed.data)) > 256_000)
      throw new DomainError(
        422,
        "Split this request into smaller change sets.",
        "CHANGE_SET_TOO_LARGE",
      );
    const { actor, state } = snapshot;
    if (!actor)
      throw new DomainError(401, "Sign in to continue.", "AUTH_REQUIRED");
    if (state.revision !== parsed.data.expectedRevision) throw staleChangeSet();
    const at = now(),
      principal = principalFor(snapshot);
    db.prepare(
      "DELETE FROM helm_change_sets WHERE status='prepared' AND expires_at<?",
    ).run(at.getTime() - 7 * 86400000);
    const count = db
      .prepare(
        "SELECT COUNT(*) AS n FROM helm_change_sets WHERE actor_id=? AND status='prepared' AND expires_at>?",
      )
      .get(actor.id, at.getTime()) as { n: number };
    if (count.n >= 100)
      throw new DomainError(
        429,
        "Too many pending change sets. Apply a prepared change or let older previews expire.",
        "CHANGE_SET_LIMIT",
      );
    const steps = normalizePreparedSteps(parsed.data.steps),
      seed = randomBytes(32).toString("hex");
    validateChangeSetEvidence(state, actor, parsed.data.evidence);
    const simulated = simulateChangeSet(
      state,
      actor,
      steps,
      seed,
      at,
      options.operationalProjection
        ? { ...actor, financeAccess: false }
        : actor,
    );
    const plan: PreparedChangeSet = {
      id: randomUUID(),
      digest: "",
      status: "prepared",
      summary: parsed.data.summary,
      createdAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + 15 * 60000).toISOString(),
      expectedRevision: state.revision,
      steps: simulated.steps,
      effects: simulated.effects,
      ontologyVersion,
      actionVersions: Object.fromEntries(
        steps.map((step) => [step.action, preparedActionVersions[step.action]]),
      ),
      ...(options.requiresHumanReview ? { requiresHumanReview: true } : {}),
    };
    const stored: StoredChangeSet = {
      plan,
      principal,
      actorHash: contentDigest(actor),
      baseHash: contentDigest(state),
      afterHash: contentDigest(simulated.state),
      seed,
      evidence: parsed.data.evidence,
      ...(options.operationalProjection ? { operationalProjection: true } : {}),
    };
    plan.digest = planDigest(stored);
    db.prepare(
      "INSERT INTO helm_change_sets (id,actor_id,principal,expires_at,status,body) VALUES (?,?,?,?,?,?)",
    ).run(
      plan.id,
      actor.id,
      principal,
      Date.parse(plan.expiresAt),
      plan.status,
      JSON.stringify(stored),
    );
    return plan;
  }
  function prepareChangeSet(
    request: Request,
    raw: unknown,
  ): Promise<PreparedChangeSet> {
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(true, () =>
        prepareInTransaction(currentSnapshot(request, session, true), raw),
      );
    });
  }
  function getPreparedInTransaction(
    snapshot: InternalSnapshot,
    id: string,
  ): PreparedChangeSet {
    const stored = readPrepared(id, snapshot);
    if (stored.plan.status === "applied")
      authorizePreparedReplay(stored, snapshot);
    else simulatePrepared(stored, snapshot);
    return stored.plan;
  }
  function getChangeSet(
    request: Request,
    id: string,
  ): Promise<PreparedChangeSet> {
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(false, () =>
        getPreparedInTransaction(currentSnapshot(request, session, true), id),
      );
    });
  }
  function commitInTransaction(
    snapshot: InternalSnapshot,
    raw: unknown,
    reviewedActorId?: string,
  ): SavedChange {
    const parsed = commitChangeSetSchema.safeParse(raw);
    if (!parsed.success)
      throw new DomainError(
        400,
        "Commit requires only the prepared id, digest, and a stable idempotencyKey.",
        "CHANGE_SET_INPUT_INVALID",
      );
    const input = parsed.data,
      fingerprint = contentDigest({ id: input.id, digest: input.digest });
    const stored = readPrepared(input.id, snapshot),
      actor = snapshot.actor!;
    if (stored.plan.requiresHumanReview && reviewedActorId !== actor.id)
      throw new DomainError(
        403,
        "A signed-in person must review and approve this agent plan.",
        "CHANGE_SET_HUMAN_REVIEW_REQUIRED",
      );
    if (input.digest !== stored.plan.digest)
      throw new DomainError(
        409,
        "The reviewed content does not match this prepared change.",
        "CHANGE_SET_DIGEST_MISMATCH",
      );
    const previous = db
      .prepare(
        "SELECT fingerprint,body FROM receipts WHERE actor_id=? AND retry_key=?",
      )
      .get(actor.id, input.idempotencyKey) as
      | { fingerprint: string; body: string }
      | undefined;
    if (previous && previous.fingerprint !== fingerprint)
      throw new DomainError(
        409,
        "This retry key was already used for a different change.",
        "IDEMPOTENCY_CONFLICT",
      );
    if (stored.plan.status === "applied") {
      if (
        stored.retryKey !== input.idempotencyKey ||
        !previous ||
        !stored.plan.receipt
      )
        throw new DomainError(
          409,
          "This change set was already applied. Use its original retry key to recover the receipt.",
          "CHANGE_SET_ALREADY_APPLIED",
        );
      authorizePreparedReplay(stored, snapshot);
      return {
        state: visibleState(snapshot.state, actor),
        receipt: stored.plan.receipt,
      };
    }
    if (previous) throw staleChangeSet();
    const simulated = simulatePrepared(stored, snapshot),
      state = simulated.state,
      before = JSON.stringify(snapshot.state),
      createdAt = now().toISOString();
    if (simulated.outcome === "applied") state.revision++;
    const children: { key: string; receipt: Receipt }[] = [];
    for (const child of simulated.children) {
      const receipt: Receipt = {
        id: randomUUID(),
        action: child.action,
        revision: state.revision,
        createdAt,
        result: {
          ...child.changed.result,
          outcome: child.outcome,
          changeSetId: input.id,
          stepKey: child.key,
        },
      };
      children.push({ key: child.key, receipt });
      const childBefore = JSON.stringify(child.before),
        childAfter = JSON.stringify({
          ...child.after,
          revision: state.revision,
        });
      db.prepare(
        "INSERT INTO receipts (actor_id,retry_key,fingerprint,body) VALUES (?,?,?,?)",
      ).run(
        actor.id,
        `change-set:${input.id}:${child.key}`,
        contentDigest({ action: child.action, payload: child.payload }),
        JSON.stringify(receipt),
      );
      db.prepare(
        "INSERT INTO audit_log (id,actor_id,action,revision,created_at,before_body,after_body) VALUES (?,?,?,?,?,?,?)",
      ).run(
        receipt.id,
        actor.id,
        child.action,
        state.revision,
        createdAt,
        auditStore.encode(childBefore),
        auditStore.encode(childAfter),
      );
      if (child.outcome === "applied") {
        const entry = {
          id: randomUUID(),
          projectId: child.changed.projectId,
          actorId: actor.id,
          action: child.action,
          text: child.changed.text || "Applied a prepared work change",
          createdAt,
          audience: child.changed.audience,
        };
        state.activities.unshift(entry);
        publishWorkflowActivity(state, entry);
        notificationRecorder?.(child.after, childBefore, actor.id, receipt);
      }
    }
    validateStudioState(state);
    const receipt: Receipt = {
      id: randomUUID(),
      action: "change-set.commit",
      revision: state.revision,
      createdAt,
      result: {
        changeSetId: input.id,
        digest: input.digest,
        outcome: simulated.outcome,
        children,
      },
    };
    persist(
      state,
      before,
      { id: receipt.id, actorId: actor.id, action: receipt.action, createdAt },
      {
        retryKey: input.idempotencyKey,
        fingerprint,
        body: receipt,
        notify: false,
        writeWorkspace: simulated.outcome === "applied",
      },
    );
    if (simulated.outcome === "applied")
      crmEnrichmentRecorder?.(state, before, actor.id);
    stored.plan.status = "applied";
    stored.plan.receipt = receipt;
    stored.retryKey = input.idempotencyKey;
    stored.children = children;
    db.prepare(
      "UPDATE helm_change_sets SET status='applied',body=? WHERE id=?",
    ).run(JSON.stringify(stored), input.id);
    if (snapshot.agent)
      currentAccount()!.agents.touch(snapshot.agent.record.id);
    return { state: visibleState(state, actor), receipt };
  }
  function commitChangeSet(
    request: Request,
    raw: unknown,
  ): Promise<SavedChange> {
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(true, () => {
        const result = commitInTransaction(
          currentSnapshot(request, session, true),
          raw,
        );
        return {
          ...result,
          tag: tagFor(request, session, result.state.studio.today),
        };
      });
    });
  }

  // Only the trusted run coordinator receives this synchronous transaction
  // capability. Its scope checks and effect/run acknowledgements share the
  // domain commit; no HTTP credential can call this boundary directly.
  function withAgentTransaction<T>(
    work: (tx: AgentRunTransaction) => T,
    reviewerId?: string,
  ): T {
    let active = true;
    const assertActive = () => {
      if (!active) throw new Error("Agent transaction capability expired.");
    };
    const snapshot = (actor: Person, principal: string): InternalSnapshot => {
      assertActive();
      const state = read(),
        current = state.people.find(
          (person) => person.id === actor.id && person.active !== false,
        );
      if (
        !current ||
        contentDigest(current) !== contentDigest(actor) ||
        !/^(delegation|account|agent):.{1,300}$/.test(principal)
      )
        throw new DomainError(
          403,
          "Agent execution identity changed.",
          "AGENT_AUTHORITY_CHANGED",
        );
      return {
        state,
        actor: current,
        session: null,
        agent: undefined,
        executionPrincipal: principal,
      };
    };
    const tx: AgentRunTransaction = {
      read: () => {
        assertActive();
        return read();
      },
      inspectPrepared: (actor, principal, id) => {
        snapshot(actor, principal);
        const row = db
          .prepare(
            "SELECT body FROM helm_change_sets WHERE id=? AND actor_id=? AND principal=?",
          )
          .get(id, actor.id, principal) as { body: string } | undefined;
        if (!row)
          throw new DomainError(
            403,
            "The prepared work is unavailable in this scope.",
            "AGENT_GRANT_SCOPE_DENIED",
          );
        const stored = JSON.parse(row.body) as StoredChangeSet;
        return {
          ...stored.plan,
          evidence: stored.evidence,
          operationalProjection: stored.operationalProjection === true,
        };
      },
      prepare: (actor, principal, input, options) =>
        prepareInTransaction(snapshot(actor, principal), input, options),
      getPrepared: (actor, principal, id) =>
        getPreparedInTransaction(snapshot(actor, principal), id),
      commit: (actor, principal, input) =>
        commitInTransaction(snapshot(actor, principal), input),
      commitReviewed: (actor, principal, input) => {
        assertActive();
        if (!reviewerId || reviewerId !== actor.id)
          throw new DomainError(
            403,
            "A signed-in person must review and approve this agent plan.",
            "CHANGE_SET_HUMAN_REVIEW_REQUIRED",
          );
        return commitInTransaction(
          snapshot(actor, principal),
          input,
          reviewerId,
        );
      },
    };
    try {
      const result = work(tx);
      if (result && typeof (result as { then?: unknown }).then === "function")
        throw new Error("Agent transaction work must be synchronous.");
      return result;
    } finally {
      active = false;
    }
  }
  function transactAgentRun<T>(
    work: (tx: AgentRunTransaction) => T,
  ): Promise<T> {
    return exclusive(() => transaction(true, () => withAgentTransaction(work)));
  }
  function transactAgentRequest<T>(
    request: Request,
    work: (snapshot: AuthorizedStudioSnapshot, tx: AgentRunTransaction) => T,
    write = true,
  ): Promise<T> {
    return exclusive(async () => {
      const session = await sessionFor(request);
      return transaction(true, () => {
        const snapshot = currentSnapshot(request, session, write);
        const reviewerId =
          write && !hasAuthorization(request) && !snapshot.agent
            ? snapshot.actor?.id
            : undefined;
        return withAgentTransaction((tx) => work(snapshot, tx), reviewerId);
      });
    });
  }

  function assertOwnerSetupAvailable() {
    const state = read();
    if (
      state.people.length ||
      db.prepare("SELECT user_id FROM radish_auth_bindings LIMIT 1").get() ||
      db.prepare("SELECT id FROM user LIMIT 1").get()
    )
      throw new DomainError(409, "This studio is already set up");
    if (
      Object.values(state).some(
        (value) => Array.isArray(value) && value.length > 0,
      )
    )
      throw new DomainError(
        409,
        "Owner setup requires an empty studio. Existing records must be preserved.",
      );
  }
  function createBootstrapToken(options: BootstrapOptions, baseURL: string) {
    const input = bootstrapOptionsSchema.parse(options);
    return transaction(true, () => {
      assertOwnerSetupAvailable();
      const state = read();
      if (input.studioName && input.studioName !== state.studio.name) {
        const before = JSON.stringify(state);
        state.studio.name = input.studioName;
        state.revision++;
        persist(state, before, {
          id: randomUUID(),
          actorId: "operator",
          action: "access.bootstrap.configure",
          createdAt: now().toISOString(),
        });
      }
      db.prepare(
        "DELETE FROM radish_access_tokens WHERE kind='bootstrap'",
      ).run();
      const token = randomBytes(32).toString("base64url"),
        tokenId = randomUUID(),
        expiresAt = now().getTime() + 3600000;
      db.prepare(
        "INSERT INTO radish_access_tokens(id,token_hash,kind,email,expires_at) VALUES(?,?,?,?,?)",
      ).run(
        tokenId,
        digest(token),
        "bootstrap",
        input.ownerEmail ?? null,
        expiresAt,
      );
      const link = new URL("/", baseURL);
      link.searchParams.set("setupToken", token);
      if (input.studioName)
        link.searchParams.set("studioName", input.studioName);
      if (input.ownerName) link.searchParams.set("name", input.ownerName);
      if (input.ownerEmail) link.searchParams.set("email", input.ownerEmail);
      return {
        token,
        expiresAt: new Date(expiresAt).toISOString(),
        link: link.toString(),
      };
    });
  }
  function activateAccount(input: Activation) {
    transaction(true, () => {
      const state = read(),
        before = JSON.stringify(state);
      const current = db
        .prepare(
          "SELECT consumed_at,expires_at FROM radish_access_tokens WHERE id=?",
        )
        .get(input.accessId) as
        | { consumed_at: number | null; expires_at: number }
        | undefined;
      if (
        !current ||
        current.consumed_at !== null ||
        current.expires_at <= now().getTime()
      )
        throw new DomainError(
          409,
          "This access link changed while it was being used",
        );
      let target: Person;
      if (input.kind === "bootstrap") {
        if (state.people.length)
          throw new DomainError(409, "This studio is already set up");
        const owner = input.owner!;
        target = {
          id: randomUUID(),
          name: owner.name,
          initials: owner.name
            .split(/\s+/)
            .map((value) => value[0])
            .slice(0, 2)
            .join("")
            .toUpperCase(),
          title: "Studio owner",
          email: input.email,
          active: true,
          revision: 1,
          role: "Partner",
          financeAccess: true,
          type: "Employee",
          color: defaultAvatarColor(owner.name),
          weeklyCapacity: null,
          costRateCents: null,
          projectIds: [],
        };
        state.people.push(target);
        Object.assign(state.studio, {
          name: owner.studioName,
          timezone: owner.timezone,
          currency: owner.currency,
        });
      } else {
        const found = state.people.find(
          (person) =>
            person.id === input.personId &&
            person.active !== false &&
            normalizeEmail(person.email ?? "") === input.email,
        );
        if (!found)
          throw new DomainError(
            409,
            "Studio access changed while this invitation was being accepted",
          );
        target = found;
      }
      db.prepare(
        "INSERT INTO radish_auth_bindings(user_id,person_id,email) VALUES(?,?,?)",
      ).run(input.userId, target.id, input.email);
      db.prepare(
        "UPDATE radish_access_tokens SET consumed_at=? WHERE id=?",
      ).run(now().getTime(), input.accessId);
      state.revision++;
      const action =
          input.kind === "bootstrap"
            ? "access.bootstrap"
            : "access.invitation.accept",
        createdAt = now().toISOString();
      state.activities.unshift({
        id: randomUUID(),
        projectId: null,
        actorId: target.id,
        action,
        text:
          input.kind === "bootstrap"
            ? "Set up the studio"
            : "Activated their invited account",
        createdAt,
        audience: "studio",
      });
      persist(state, before, {
        id: randomUUID(),
        actorId: target.id,
        action,
        createdAt,
      });
    });
  }
  return {
    changeTimeImport: async (request, input) => {
      if ((input as { action?: string })?.action !== "time.import.batch")
        throw new DomainError(
          422,
          "Use this endpoint only for reviewed time imports.",
        );
      const result = await change(request, input, false, true);
      if (!("receipt" in result)) throw new Error("Import receipt missing");
      return result.receipt;
    },
    setNotificationRecorder: (recorder) => {
      notificationRecorder = recorder;
    },
    setCrmEnrichmentRecorder: (recorder) => {
      crmEnrichmentRecorder = recorder;
    },
    setRevisionListener: (listener) => {
      revisionListener = listener;
    },
    writeCrmEnrichment,
    read,
    readCached,
    readAuthorizedSnapshot,
    readAuthorizedSnapshotWithTag,
    stateTag,
    transactAgentRun,
    transactAgentRequest,
    change,
    prepareChangeSet,
    getChangeSet,
    commitChangeSet,
    runGrowthPlaybooks,
    writeAccountSettings,
    assertOwnerSetupAvailable,
    createBootstrapToken,
    activateAccount,
  };
}
