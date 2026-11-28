import express, {
  type Express,
  type Request,
  type RequestHandler,
} from "express";
import type { DatabaseSync } from "node:sqlite";
import {
  captureAutoSyncState,
  captureImportState,
  captureOAuthState,
  captureOperationTransition,
  captureSuppressionPatch,
} from "../shared/capture-state.js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import { canAccessFinance } from "../shared/permissions.js";
import type { Person, StudioState } from "../shared/types.js";
import {
  captureMatches,
  DEFAULT_CAPTURE_SELECTION,
  type CrmCaptureRecord,
  type CrmCaptureLookup,
  type CrmCaptureSelection,
  type CrmCaptureStatus,
} from "../shared/crm-capture.js";
import { DomainError } from "./domain.js";
import { hasAuthorization } from "./agent-auth.js";
import {
  captureIntakeSchema,
  captureSelectionSchema,
  captureTriageSchema,
  type CaptureIntakeInput,
} from "./crm-capture-schemas.js";
import {
  CaptureProviderError,
  captureScopes,
  createGoogleCaptureClient,
  exchangeCaptureCode,
  googleCaptureAuthorization,
  googleCaptureConfiguration,
  refreshCaptureTokens,
  type CaptureCursor,
  type GoogleCaptureTokens,
} from "./crm-capture-providers.js";
export type { CrmCaptureLookup } from "../shared/crm-capture.js";
export { captureImportSchema } from "./crm-capture-schemas.js";
type Snapshot = (
  req: Request,
) => Promise<{ state: StudioState; actor: Person | null }>;
type Exclusive = <T>(work: () => Promise<T> | T) => Promise<T>;
type Connection = {
  generation: string;
  credentials: string | null;
  selection: string;
  account_email: string;
  connected_by: string | null;
  last_success_at: string | null;
  last_error: string;
  retry_at: number;
  next_sync_at: number;
  cursor: string;
  choices: string;
};
type Stored = { body: string; revision: number; suppressed: number };
function captureVault(secret: string) {
  const key = Buffer.from(
    hkdfSync("sha256", secret, "helm-crm-capture", "credentials-v1", 32),
  );
  return {
    seal(value: unknown) {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([
        cipher.update(JSON.stringify(value), "utf8"),
        cipher.final(),
      ]);
      return [
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        bytes.toString("base64url"),
      ].join(".");
    },
    open<T>(value: string): T {
      try {
        const [iv, tag, data] = value.split(".");
        const cipher = createDecipheriv(
          "aes-256-gcm",
          key,
          Buffer.from(iv!, "base64url"),
        );
        cipher.setAuthTag(Buffer.from(tag!, "base64url"));
        return JSON.parse(
          Buffer.concat([
            cipher.update(Buffer.from(data!, "base64url")),
            cipher.final(),
          ]).toString("utf8"),
        );
      } catch {
        throw new DomainError(
          409,
          "Stored Google access could not be opened. Disconnect and reconnect.",
        );
      }
    },
  };
}
export function verifyCaptureSignature(
  raw: Buffer,
  secret: string,
  timestamp: string,
  signature: string,
  now: Date,
) {
  if (
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(now.getTime() - Number(timestamp) * 1000) > 300_000 ||
    !/^sha256=[a-f0-9]{64}$/i.test(signature)
  )
    return false;
  const expected = createHmac("sha256", secret)
    .update(timestamp)
    .update(".")
    .update(raw)
    .digest();
  const actual = Buffer.from(signature.slice(7), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
function normalizedIntake(
  source: "website" | "calcom",
  input: CaptureIntakeInput,
  now: Date,
): CrmCaptureRecord {
  return {
    id: `capture-${createHash("sha256").update(`${source}:${input.externalId}`).digest("hex")}`,
    revision: 1,
    provider: source,
    externalId: input.externalId,
    sourceEventId: input.eventId,
    kind: source === "website" ? "inquiry" : "meeting",
    subject:
      input.subject ||
      (source === "website" ? "Website inquiry" : "Discovery booking"),
    content: input.content,
    email: input.email,
    name: input.name,
    company: input.company,
    participants: [...new Set([input.email, ...input.participants])],
    occurredAt: input.occurredAt,
    receivedAt: now.toISOString(),
    direction: "inbound",
    meetingStatus:
      source === "website"
        ? null
        : input.type === "booking.cancelled"
          ? "cancelled"
          : input.type === "booking.completed"
            ? "completed"
            : "scheduled",
    meetingStartsAt: input.meetingStartsAt,
    meetingEndsAt: input.meetingEndsAt,
    sourceUrl: input.sourceUrl,
    referrer: input.referrer,
    campaign: input.campaign,
    ownerId: input.ownerId,
    responseDueAt: input.responseDueAt,
    visibility: "body",
    suppressed: false,
    suppressionReason: "",
  };
}
export function createCrmCapture({
  db,
  secret,
  baseURL,
  now,
  read,
  env = process.env,
  fetchImpl = fetch,
  readAuthorizedSnapshot: initialSnapshot,
  ready = Promise.resolve(),
  schedule = false,
}: {
  db: DatabaseSync;
  secret: string | null;
  baseURL: string;
  now: () => Date;
  read: () => StudioState;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  readAuthorizedSnapshot?: Snapshot;
  ready?: Promise<void>;
  schedule?: boolean;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS helm_crm_capture_connection(id INTEGER PRIMARY KEY CHECK(id=1),generation TEXT NOT NULL,credentials TEXT,selection TEXT NOT NULL,account_email TEXT NOT NULL DEFAULT '',connected_by TEXT,last_success_at TEXT,last_error TEXT NOT NULL DEFAULT '',retry_at INTEGER NOT NULL DEFAULT 0,cursor TEXT NOT NULL DEFAULT '{}',choices TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS helm_crm_capture_oauth(state_hash TEXT PRIMARY KEY,generation TEXT NOT NULL,person_id TEXT NOT NULL,verifier TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_crm_capture_records(id TEXT PRIMARY KEY,provider TEXT NOT NULL,external_id TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,suppressed INTEGER NOT NULL DEFAULT 0,received_at TEXT NOT NULL,UNIQUE(provider,external_id));
    CREATE TABLE IF NOT EXISTS helm_crm_capture_seen(scan_id TEXT NOT NULL,record_id TEXT NOT NULL,PRIMARY KEY(scan_id,record_id));
    CREATE TABLE IF NOT EXISTS helm_crm_capture_events(source TEXT NOT NULL,event_id TEXT NOT NULL,payload_hash TEXT NOT NULL,received_at TEXT NOT NULL,PRIMARY KEY(source,event_id));
    CREATE TABLE IF NOT EXISTS helm_crm_capture_intake_status(id INTEGER PRIMARY KEY CHECK(id=1),last_received_at TEXT,last_error TEXT NOT NULL DEFAULT '');
    INSERT OR IGNORE INTO helm_crm_capture_intake_status(id) VALUES(1);`);
  if (
    !(
      db.prepare("PRAGMA table_info(helm_crm_capture_connection)").all() as {
        name: string;
      }[]
    ).some((column) => column.name === "next_sync_at")
  )
    db.exec(
      "ALTER TABLE helm_crm_capture_connection ADD COLUMN next_sync_at INTEGER NOT NULL DEFAULT 0",
    );
  db.prepare(
    "INSERT OR IGNORE INTO helm_crm_capture_connection(id,generation,selection) VALUES(1,?,?)",
  ).run(randomUUID(), JSON.stringify(DEFAULT_CAPTURE_SELECTION));
  const vault = secret ? captureVault(secret) : null;
  const config = googleCaptureConfiguration(env, baseURL);
  const connection = () =>
    db
      .prepare("SELECT * FROM helm_crm_capture_connection WHERE id=1")
      .get() as unknown as Connection;
  let stopped = false;
  let exclusive: Exclusive = async (work) => work();
  let timer: ReturnType<typeof setInterval> | undefined;
  let active: {
    generation: string;
    kind: "connect" | "sync";
    controller: AbortController;
  } | null = null;
  const changed = () =>
    new DomainError(
      409,
      "The Google connection changed. Review its current settings and try again.",
    );
  const checkOpen = () => {
    if (stopped)
      throw new DomainError(503, "Capture is restarting. Try again shortly.");
  };
  const transaction = <T>(work: () => T) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const rawLookup = (id: string) => {
    const row = db
      .prepare(
        "SELECT body,revision,suppressed FROM helm_crm_capture_records WHERE id=?",
      )
      .get(id) as Stored | undefined;
    return row
      ? {
          ...(JSON.parse(row.body) as CrmCaptureRecord),
          revision: row.revision,
          suppressed: !!row.suppressed,
        }
      : undefined;
  };
  const lookup: CrmCaptureLookup = (id) => {
    const row = rawLookup(id);
    if (
      row &&
      (row.provider === "gmail" || row.provider === "google-calendar") &&
      !connection().credentials
    )
      return undefined;
    return row;
  };
  const upsert = (incoming: CrmCaptureRecord) => {
    const previous = rawLookup(incoming.id);
    if (
      previous &&
      Date.parse(previous.occurredAt) > Date.parse(incoming.occurredAt)
    )
      return previous;
    const record = {
      ...incoming,
      ownerId: previous?.ownerId ?? incoming.ownerId,
      responseDueAt: previous?.responseDueAt ?? incoming.responseDueAt,
      suppressed: previous?.suppressed ?? incoming.suppressed,
      suppressionReason:
        previous?.suppressionReason ?? incoming.suppressionReason,
      receivedAt: previous?.receivedAt ?? incoming.receivedAt,
      revision: previous?.revision ?? 1,
    };
    if (previous) {
      const { revision: _, receivedAt: __, ...old } = previous;
      const { revision: ___, receivedAt: ____, ...next } = record;
      if (JSON.stringify(old) === JSON.stringify(next)) return previous;
      record.revision = previous.revision + 1;
    }
    db.prepare(
      "INSERT INTO helm_crm_capture_records(id,provider,external_id,revision,body,suppressed,received_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,body=excluded.body,suppressed=excluded.suppressed,received_at=excluded.received_at",
    ).run(
      record.id,
      record.provider,
      record.externalId,
      record.revision,
      JSON.stringify(record),
      record.suppressed ? 1 : 0,
      now().toISOString(),
    );
    return record;
  };
  const prune = () => {
    const cutoff = new Date(now().getTime() - 90 * 86400000).toISOString();
    db.prepare("DELETE FROM helm_crm_capture_records WHERE received_at<?").run(
      cutoff,
    );
    db.prepare("DELETE FROM helm_crm_capture_events WHERE received_at<?").run(
      cutoff,
    );
    db.prepare("DELETE FROM helm_crm_capture_oauth WHERE expires_at<=?").run(
      now().getTime(),
    );
  };
  const isImported = (state: StudioState, id: string) =>
    captureImportState(
      false,
      rawLookup(id)?.revision ?? 1,
      state.sources
        .filter(
          (source) =>
            String(source.provider) === "crm-capture" &&
            source.externalId === id,
        )
        .map((source) => source.version ?? 1),
    ) === "recorded";
  function status(): CrmCaptureStatus {
    const saved = connection(),
      selection = JSON.parse(saved.selection) as CrmCaptureSelection,
      autoSyncState: CrmCaptureStatus["autoSyncState"] = captureAutoSyncState({
        enabled: !!selection.autoSync,
        connected: !!saved.credentials,
        serverEnabled: schedule,
        ownerAuthorized:
          !!selection.autoSync &&
          !!saved.credentials &&
          schedule &&
          canAccessFinance(
            read().people.find((person) => person.id === saved.connected_by),
          ),
      }),
      choices = JSON.parse(saved.choices),
      intake = db
        .prepare("SELECT * FROM helm_crm_capture_intake_status WHERE id=1")
        .get() as { last_received_at: string | null; last_error: string };
    return {
      configured: !!config && !!vault,
      connected: !!saved.credentials,
      connecting: active?.kind === "connect",
      syncing: active?.kind === "sync",
      accountEmail: saved.account_email,
      selection,
      nextSyncAt:
        autoSyncState === "scheduled"
          ? new Date(
              Math.max(saved.next_sync_at || now().getTime(), saved.retry_at),
            ).toISOString()
          : null,
      autoSyncState,
      lastSuccessAt: saved.last_success_at,
      lastError: saved.last_error,
      nextRetryAt:
        saved.retry_at > now().getTime()
          ? new Date(saved.retry_at).toISOString()
          : null,
      hasMore: Object.keys(JSON.parse(saved.cursor)).length > 0,
      canManage: true,
      redirectURI:
        config?.redirectURI ?? `${baseURL}/api/crm/capture/google/callback`,
      labels: choices.labels ?? [],
      calendars: choices.calendars ?? [],
      intake: {
        website: (env.HELM_CRM_WEBSITE_SIGNING_SECRET?.length ?? 0) >= 32,
        calcom: (env.HELM_CRM_CALCOM_SIGNING_SECRET?.length ?? 0) >= 32,
        lastReceivedAt: intake.last_received_at,
        lastError: intake.last_error,
      },
    };
  }
  function start(
    kind: "connect" | "sync",
    generation = connection().generation,
  ) {
    checkOpen();
    if (captureOperationTransition(active?.kind ?? null, kind) === "busy")
      throw new DomainError(409, "A Google request is already running.");
    active?.controller.abort(changed());
    const run = { kind, generation, controller: new AbortController() };
    active = run;
    return run;
  }
  const guard = (run: NonNullable<typeof active>) => {
    checkOpen();
    if (
      active !== run ||
      run.controller.signal.aborted ||
      connection().generation !== run.generation
    )
      throw changed();
  };
  async function owned<T>(
    run: NonNullable<typeof active>,
    work: () => Promise<T>,
  ) {
    let abort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(run.controller.signal.reason ?? changed());
      run.controller.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([work(), cancelled]);
    } finally {
      run.controller.signal.removeEventListener("abort", abort);
      if (active === run) active = null;
    }
  }
  function failure(run: NonNullable<typeof active>, error: unknown) {
    if (
      stopped ||
      active !== run ||
      run.controller.signal.aborted ||
      connection().generation !== run.generation
    )
      return;
    const message =
      error instanceof CaptureProviderError
        ? error.message
        : "The Google request could not finish. Try again.";
    db.prepare(
      "UPDATE helm_crm_capture_connection SET last_error=?,retry_at=? WHERE id=1",
    ).run(
      message,
      error instanceof CaptureProviderError && error.retryAfterSeconds
        ? now().getTime() + error.retryAfterSeconds * 1000
        : 0,
    );
  }
  async function sync(checkAccess: () => Promise<Person>) {
    const prepared = await exclusive(async () => {
      const actor = await checkAccess(),
        saved = connection();
      if (!config || !vault || !saved.credentials)
        throw new DomainError(409, "Connect a Google mailbox before syncing.");
      if (saved.retry_at > now().getTime())
        throw new DomainError(
          429,
          "Google asked us to wait. Try after the retry time in settings.",
        );
      const run = start("sync");
      db.prepare(
        "UPDATE helm_crm_capture_connection SET next_sync_at=? WHERE id=1",
      ).run(
        JSON.parse(saved.selection).autoSync ? now().getTime() + 300000 : 0,
      );
      return {
        actor,
        run,
        tokens: vault.open<GoogleCaptureTokens>(saved.credentials),
        selection: JSON.parse(saved.selection) as CrmCaptureSelection,
        cursor: {
          scanId: randomUUID(),
          ...JSON.parse(saved.cursor),
        } as CaptureCursor,
      };
    });
    await owned(prepared.run, async () => {
      try {
        const tokens = await refreshCaptureTokens(
          config!,
          prepared.tokens,
          fetchImpl,
          now().getTime(),
          prepared.run.controller.signal,
        );
        guard(prepared.run);
        const result = await createGoogleCaptureClient(
          fetchImpl,
          tokens,
          prepared.run.controller.signal,
        ).scan(prepared.selection, prepared.cursor, now());
        await exclusive(async () => {
          const actor = await checkAccess();
          guard(prepared.run);
          if (actor.id !== prepared.actor.id) throw changed();
          transaction(() => {
            const seen = (id: string) =>
              db
                .prepare(
                  "INSERT OR IGNORE INTO helm_crm_capture_seen(scan_id,record_id) VALUES(?,?)",
                )
                .run(prepared.cursor.scanId!, id);
            for (const record of result.records) {
              upsert({ ...record, ownerId: actor.id });
              seen(record.id);
            }
            for (const removed of result.removed) {
              const prior = db
                .prepare(
                  "SELECT id FROM helm_crm_capture_records WHERE provider=? AND external_id=?",
                )
                .get(removed.provider, removed.externalId) as
                | { id: string }
                | undefined;
              const existing = prior ? rawLookup(prior.id) : undefined;
              if (removed.cancelledAt && existing) {
                upsert({
                  ...existing,
                  meetingStatus: "cancelled",
                  occurredAt: removed.cancelledAt,
                });
                seen(existing.id);
              } else
                db.prepare(
                  "DELETE FROM helm_crm_capture_records WHERE provider=? AND external_id=?",
                ).run(removed.provider, removed.externalId);
            }
            if (!result.hasMore) {
              db.prepare(
                "DELETE FROM helm_crm_capture_records WHERE provider IN ('gmail','google-calendar') AND id NOT IN (SELECT record_id FROM helm_crm_capture_seen WHERE scan_id=?)",
              ).run(prepared.cursor.scanId!);
              db.prepare("DELETE FROM helm_crm_capture_seen").run();
            }
            db.prepare(
              "UPDATE helm_crm_capture_connection SET credentials=?,cursor=?,last_success_at=?,last_error='',retry_at=0 WHERE id=1",
            ).run(
              vault!.seal(tokens),
              JSON.stringify(result.cursor),
              now().toISOString(),
            );
          });
        });
      } catch (error) {
        failure(prepared.run, error);
        throw error;
      }
    });
  }
  async function runScheduledSync(): Promise<number> {
    if (!schedule || stopped) return 0;
    await ready;
    if (stopped) return 0;
    const ownerId = await exclusive(() => {
      checkOpen();
      const saved = connection();
      if (
        active ||
        !saved.credentials ||
        !JSON.parse(saved.selection).autoSync ||
        Math.max(saved.next_sync_at, saved.retry_at) > now().getTime()
      )
        return null;
      return canAccessFinance(
        read().people.find((person) => person.id === saved.connected_by),
      )
        ? saved.connected_by
        : null;
    });
    if (!ownerId) return 0;
    try {
      await sync(async () => {
        checkOpen();
        const saved = connection(),
          actor = read().people.find((person) => person.id === ownerId);
        if (
          saved.connected_by !== ownerId ||
          !JSON.parse(saved.selection).autoSync ||
          !actor ||
          !canAccessFinance(actor)
        )
          throw new DomainError(
            403,
            "The connecting Partner no longer has capture access.",
          );
        return actor;
      });
      return 1;
    } catch {
      return 0;
    }
  }
  function mountWebhooks(app: Express) {
    const raw = express.raw({ type: "application/json", limit: "32kb" });
    app.post(
      "/api/crm/capture/intake/:source",
      (req, res, next) =>
        raw(req, res, (error) => {
          if (error) {
            res
              .status(413)
              .json({ error: "The intake payload exceeds the 32 KB limit." });
            return;
          }
          next();
        }),
      async (req, res) => {
        try {
          checkOpen();
          await ready;
          checkOpen();
          const source = z.enum(["website", "calcom"]).parse(req.params.source);
          const signing =
            source === "website"
              ? env.HELM_CRM_WEBSITE_SIGNING_SECRET
              : env.HELM_CRM_CALCOM_SIGNING_SECRET;
          if (!signing || signing.length < 32)
            throw new DomainError(
              503,
              "This intake source has not been configured.",
            );
          if (!Buffer.isBuffer(req.body))
            throw new DomainError(415, "Send application/json.");
          if (
            !verifyCaptureSignature(
              req.body,
              signing,
              req.get("x-helm-timestamp") ?? "",
              req.get("x-helm-signature") ?? "",
              now(),
            )
          )
            throw new DomainError(
              401,
              "The intake signature or timestamp is invalid.",
            );
          const payloadHash = createHash("sha256")
            .update(req.body)
            .digest("hex");
          let input: CaptureIntakeInput;
          try {
            input = captureIntakeSchema.parse(
              JSON.parse(req.body.toString("utf8")),
            );
          } catch {
            throw new DomainError(
              400,
              "The signed intake payload does not match the supported event format.",
            );
          }
          if (
            (source === "website" && input.type !== "inquiry.created") ||
            (source === "calcom" && !input.type.startsWith("booking."))
          )
            throw new DomainError(
              400,
              "The event does not match this intake source.",
            );
          if (
            Date.parse(input.occurredAt) > now().getTime() + 300_000 ||
            Date.parse(input.occurredAt) < now().getTime() - 90 * 86400000
          )
            throw new DomainError(
              400,
              "The event is outside the supported 90-day intake window.",
            );
          if (
            input.ownerId &&
            !read().people.some(
              (person) =>
                person.id === input.ownerId && canAccessFinance(person),
            )
          )
            throw new DomainError(
              400,
              "Choose an active Partner as the intake owner.",
            );
          prune();
          const result = transaction(() => {
            const prior = db
              .prepare(
                "SELECT payload_hash FROM helm_crm_capture_events WHERE source=? AND event_id=?",
              )
              .get(source, input.eventId) as
              | { payload_hash: string }
              | undefined;
            if (prior) {
              if (prior.payload_hash !== payloadHash)
                throw new DomainError(
                  409,
                  "That event ID already has different content.",
                );
              return { duplicate: true };
            }
            const record = upsert(normalizedIntake(source, input, now()));
            db.prepare(
              "INSERT INTO helm_crm_capture_events(source,event_id,payload_hash,received_at) VALUES(?,?,?,?)",
            ).run(source, input.eventId, payloadHash, now().toISOString());
            db.prepare(
              "UPDATE helm_crm_capture_intake_status SET last_received_at=?,last_error='' WHERE id=1",
            ).run(now().toISOString());
            return { duplicate: false, id: record.id };
          });
          res.status(result.duplicate ? 200 : 202).json(result);
        } catch (error) {
          const status =
            error instanceof DomainError
              ? error.status
              : error instanceof z.ZodError
                ? 400
                : 500;
          if (status !== 401 && status !== 503 && !stopped)
            db.prepare(
              "UPDATE helm_crm_capture_intake_status SET last_error=? WHERE id=1",
            ).run(
              status === 409
                ? "A delivery reused an event ID with different content."
                : "An intake delivery failed validation. Check the sender and retry.",
            );
          res
            .status(status)
            .json({
              error:
                error instanceof DomainError
                  ? error.message
                  : "The intake event could not be accepted.",
            });
        }
      },
    );
  }
  function mount({
    app,
    readAuthorizedSnapshot = initialSnapshot!,
    runExclusive = async (work) => work(),
  }: {
    app: Express;
    readAuthorizedSnapshot?: Snapshot;
    runExclusive?: Exclusive;
  }) {
    if (!readAuthorizedSnapshot)
      throw new Error("CRM capture requires an authorized snapshot reader.");
    exclusive = runExclusive;
    if (schedule && !timer) {
      timer = setInterval(() => {
        void runScheduledSync().catch(() => {});
      }, 30000);
      timer.unref();
    }
    const authorized = async (req: Request) => {
      checkOpen();
      if (hasAuthorization(req))
        throw new DomainError(
          403,
          "Use a signed-in Partner account for capture.",
        );
      const result = await readAuthorizedSnapshot(req);
      checkOpen();
      if (!result.actor)
        throw new DomainError(401, "Sign in to review capture.");
      if (!canAccessFinance(result.actor))
        throw new DomainError(
          403,
          "Communication capture is private to Partners with financial access.",
        );
      return { ...result, actor: result.actor };
    };
    const route =
      (
        handler: (req: Request, res: express.Response) => Promise<void>,
      ): RequestHandler =>
      async (req, res) => {
        try {
          await handler(req, res);
        } catch (error) {
          res
            .status(
              error instanceof DomainError
                ? error.status
                : error instanceof CaptureProviderError
                  ? error.status
                  : error instanceof z.ZodError
                    ? 400
                    : 500,
            )
            .json({
              error:
                error instanceof DomainError ||
                error instanceof CaptureProviderError
                  ? error.message
                  : error instanceof z.ZodError
                    ? "Check the capture fields and try again."
                    : "Capture could not complete this request.",
            });
        }
      };
    app.get(
      "/api/crm/capture",
      route(async (req, res) => {
        await authorized(req);
        res.json(status());
      }),
    );
    app.get(
      "/api/crm/capture/inbox",
      route(async (req, res) => {
        const { state } = await authorized(req);
        prune();
        const records = (
          db
            .prepare(
              "SELECT id FROM helm_crm_capture_records ORDER BY received_at DESC LIMIT 250",
            )
            .all() as { id: string }[]
        )
          .map((row) => lookup(row.id))
          .filter((row): row is CrmCaptureRecord => !!row)
          .map((row) => ({
            ...row,
            imported: isImported(state, row.id),
            match: captureMatches(state, row),
          }));
        res.json({ records, limit: 250 });
      }),
    );
    app.post(
      "/api/crm/capture/triage",
      route(async (req, res) => {
        const input = captureTriageSchema.parse(req.body);
        await runExclusive(async () => {
          const { state } = await authorized(req);
          const record = lookup(input.id);
          if (!record)
            throw new DomainError(404, "That capture is no longer available.");
          if (record.revision !== input.expectedCaptureRevision)
            throw new DomainError(
              409,
              "This capture changed. Reload before reviewing it.",
            );
          if (
            input.ownerId &&
            !state.people.some(
              (person) =>
                person.id === input.ownerId && canAccessFinance(person),
            )
          )
            throw new DomainError(400, "Choose an active Partner as owner.");
          const updated = {
            ...record,
            ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
            ...(input.responseDueAt !== undefined
              ? { responseDueAt: input.responseDueAt }
              : {}),
            ...(captureSuppressionPatch(input.suppressed) ?? {}),
          };
          updated.revision++;
          db.prepare(
            "UPDATE helm_crm_capture_records SET revision=?,body=?,suppressed=? WHERE id=?",
          ).run(
            updated.revision,
            JSON.stringify(updated),
            updated.suppressed ? 1 : 0,
            updated.id,
          );
        });
        res.json({ ok: true });
      }),
    );
    app.post(
      "/api/crm/capture/google/connect",
      route(async (req, res) => {
        const selection = captureSelectionSchema.parse(req.body);
        const url = await runExclusive(async () => {
          const { actor } = await authorized(req);
          if (!config || !vault)
            throw new DomainError(
              409,
              "Google capture needs server OAuth configuration and credential encryption.",
            );
          active?.controller.abort(changed());
          active = null;
          const generation = randomUUID(),
            state = randomBytes(32).toString("base64url"),
            verifier = randomBytes(48).toString("base64url");
          transaction(() => {
            db.prepare(
              "UPDATE helm_crm_capture_connection SET generation=?,credentials=NULL,selection=?,account_email='',cursor='{}',choices='{}',last_error='',retry_at=0,next_sync_at=0 WHERE id=1",
            ).run(generation, JSON.stringify(selection));
            db.prepare("DELETE FROM helm_crm_capture_oauth").run();
            db.prepare("DELETE FROM helm_crm_capture_seen").run();
            db.prepare(
              "INSERT INTO helm_crm_capture_oauth(state_hash,generation,person_id,verifier,expires_at) VALUES(?,?,?,?,?)",
            ).run(
              createHash("sha256").update(state).digest("hex"),
              generation,
              actor.id,
              vault.seal(verifier),
              now().getTime() + 600_000,
            );
          });
          return googleCaptureAuthorization(config, state, verifier, selection);
        });
        res.json({ url });
      }),
    );
    // A cross-site OAuth redirect cannot rely on Helm's Strict session cookie.
    app.get("/api/crm/capture/google/callback", (req, res) => {
      const params = new URLSearchParams();
      for (const key of ["code", "state", "error"])
        if (typeof req.query[key] === "string")
          params.set(key, String(req.query[key]).slice(0, 3000));
      res.redirect(303, `/#/settings/crm-capture?${params.toString()}`);
    });
    app.post(
      "/api/crm/capture/google/callback",
      route(async (req, res) => {
        const input = z
          .object({
            code: z.string().min(1).max(3000),
            state: z.string().min(16).max(200),
          })
          .strict()
          .parse(req.body);
        const prepared = await runExclusive(async () => {
          const { actor } = await authorized(req);
          if (!config || !vault)
            throw new DomainError(409, "Google capture is not configured.");
          const hash = createHash("sha256").update(input.state).digest("hex"),
            oauth = db
              .prepare(
                "SELECT * FROM helm_crm_capture_oauth WHERE state_hash=?",
              )
              .get(hash) as
              | {
                  generation: string;
                  person_id: string;
                  verifier: string;
                  expires_at: number;
                }
              | undefined;
          if (
            captureOAuthState(
              oauth,
              actor.id,
              connection().generation,
              now().getTime(),
            ) !== "valid" ||
            !oauth
          )
            throw new DomainError(
              409,
              "This Google connection request expired or was replaced. Connect again.",
            );
          db.prepare(
            "DELETE FROM helm_crm_capture_oauth WHERE state_hash=?",
          ).run(hash);
          return {
            actor,
            run: start("connect", oauth.generation),
            verifier: vault.open<string>(oauth.verifier),
            selection: JSON.parse(
              connection().selection,
            ) as CrmCaptureSelection,
          };
        });
        await owned(prepared.run, async () => {
          try {
            const tokens = await exchangeCaptureCode(
              config!,
              input.code,
              prepared.verifier,
              fetchImpl,
              now().getTime(),
              prepared.run.controller.signal,
            );
            guard(prepared.run);
            if (
              !captureScopes(prepared.selection).every((scope) =>
                tokens.scope.split(" ").includes(scope),
              )
            )
              throw new DomainError(
                409,
                "Google did not grant every selected read-only permission. Connect again.",
              );
            const identity = await createGoogleCaptureClient(
              fetchImpl,
              tokens,
              prepared.run.controller.signal,
            ).identity(prepared.selection.includeCalendar);
            await runExclusive(async () => {
              const { actor } = await authorized(req);
              guard(prepared.run);
              if (actor.id !== prepared.actor.id) throw changed();
              if (identity.email !== prepared.selection.mailbox)
                throw new DomainError(
                  409,
                  "The Google account does not match the selected mailbox. Connect the intended account.",
                );
              if (
                !prepared.selection.labelIds.every((label) =>
                  identity.labels.some(
                    (row: { id: string }) => row.id === label,
                  ),
                )
              )
                throw new DomainError(
                  409,
                  "One selected Gmail label is not available on this mailbox.",
                );
              if (
                prepared.selection.includeCalendar &&
                prepared.selection.calendarId !== "primary" &&
                !identity.calendars.some(
                  (row: { id: string }) =>
                    row.id === prepared.selection.calendarId,
                )
              )
                throw new DomainError(
                  409,
                  "The selected calendar is unavailable.",
                );
              transaction(() => {
                db.prepare(
                  "DELETE FROM helm_crm_capture_records WHERE provider IN ('gmail','google-calendar')",
                ).run();
                db.prepare(
                  "UPDATE helm_crm_capture_connection SET credentials=?,account_email=?,connected_by=?,choices=?,last_error='',last_success_at=NULL,next_sync_at=? WHERE id=1",
                ).run(
                  vault!.seal(tokens),
                  identity.email,
                  actor.id,
                  JSON.stringify({
                    labels: identity.labels,
                    calendars: identity.calendars,
                  }),
                  prepared.selection.autoSync ? now().getTime() + 300000 : 0,
                );
              });
            });
          } catch (error) {
            failure(prepared.run, error);
            throw error;
          }
        });
        res.json(status());
      }),
    );
    app.post(
      "/api/crm/capture/google/sync",
      route(async (req, res) => {
        await sync(async () => (await authorized(req)).actor);
        res.json(status());
      }),
    );
    app.post(
      "/api/crm/capture/google/schedule",
      route(async (req, res) => {
        const input = z
          .object({ enabled: z.boolean() })
          .strict()
          .parse(req.body);
        await runExclusive(async () => {
          await authorized(req);
          const saved = connection();
          if (!saved.credentials)
            throw new DomainError(
              409,
              "Connect Google before scheduling capture.",
            );
          if (input.enabled && !schedule)
            throw new DomainError(
              409,
              "Automatic capture is disabled on this server.",
            );
          if (
            input.enabled &&
            !canAccessFinance(
              read().people.find((person) => person.id === saved.connected_by),
            )
          )
            throw new DomainError(
              409,
              "The connecting Partner needs current financial access. Reconnect under an eligible owner.",
            );
          if (!input.enabled && active?.kind === "sync") {
            active.controller.abort(changed());
            active = null;
          }
          const selection = {
            ...JSON.parse(saved.selection),
            autoSync: input.enabled,
          };
          db.prepare(
            "UPDATE helm_crm_capture_connection SET selection=?,next_sync_at=? WHERE id=1",
          ).run(
            JSON.stringify(selection),
            input.enabled ? now().getTime() + 300000 : 0,
          );
        });
        res.json(status());
      }),
    );
    app.post(
      "/api/crm/capture/google/disconnect",
      route(async (req, res) => {
        await runExclusive(async () => {
          await authorized(req);
          active?.controller.abort(changed());
          active = null;
          transaction(() => {
            db.prepare(
              "UPDATE helm_crm_capture_connection SET generation=?,credentials=NULL,account_email='',connected_by=NULL,cursor='{}',choices='{}',last_error='',last_success_at=NULL,retry_at=0,next_sync_at=0 WHERE id=1",
            ).run(randomUUID());
            db.prepare("DELETE FROM helm_crm_capture_oauth").run();
            db.prepare("DELETE FROM helm_crm_capture_seen").run();
            db.prepare(
              "DELETE FROM helm_crm_capture_records WHERE provider IN ('gmail','google-calendar')",
            ).run();
          });
        });
        res.json(status());
      }),
    );
  }
  return {
    mount,
    mountWebhooks,
    lookup,
    status,
    runScheduledSync,
    close() {
      stopped = true;
      clearInterval(timer);
      active?.controller.abort(new DomainError(503, "Capture is restarting."));
      active = null;
    },
  };
}
