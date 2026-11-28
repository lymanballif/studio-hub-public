import { privateFinancialRecord } from "./financial-privacy.js";
import { canAccessFinance } from "../shared/permissions.js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { friendlyMessage } from "./validation-messages.js";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import {
  syncSchedule,
  type BankAccountBalance,
  type ConnectionStatus,
  type ExternalRecord,
  type IntegrationProvider,
  type IntegrationsResponse,
  type ReviewedRecord,
} from "../shared/integrations.js";
import {
  authorizationState,
  integrationOperationTransition,
  integrationSyncState,
} from "./infrastructure-state.js";
import { DomainError, visibleState } from "./domain.js";
import type { ExternalLookup } from "./finance-domain.js";
import { financialReceiptReview } from "../shared/financial-receipt-review.js";
import { hasAuthorization } from "./agent-auth.js";
import {
  createQuickBooksClient,
  ProviderError,
  quickBooksAuthorizeURL,
  quickBooksConfiguration,
  type Fetch,
  type QuickBooksCredentials,
} from "./quickbooks.js";
import { createMercuryClient, validMercuryToken } from "./mercury.js";
import {
  createGranolaClient,
  createTogglClient,
} from "./activity-connectors.js";
import type { ActivityRecord } from "../shared/integrations.js";

type Snapshot = (
  req: Request,
) => Promise<{ state: StudioState; actor: Person | null }>;
type Row = {
  generation: string;
  provider: IntegrationProvider;
  credentials: string | null;
  account_name: string;
  environment: string;
  connected_by: string | null;
  connected_at: string | null;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string;
  details: string;
};

const providers = ["quickbooks", "mercury", "toggl", "granola"] as const;
const stateLifetime = 10 * 60 * 1000;
export const financeOperator = (actor: Person | null) =>
  canAccessFinance(actor);
const connectionAdmin = (actor: Person | null) =>
  financeOperator(actor) && actor!.role === "Partner";

/**
 * Provider credentials are server-only. They are encrypted at rest with a key
 * derived from the studio secret and never appear in workspace state, exports,
 * audit snapshots, or responses.
 */
function sealer(secret: string) {
  const key = Buffer.from(
    hkdfSync("sha256", secret, "helm-integrations", "credentials-v1", 32),
  );
  return {
    seal(provider: string, value: unknown) {
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(provider));
      const body = Buffer.concat([
        cipher.update(JSON.stringify(value), "utf8"),
        cipher.final(),
      ]);
      return [
        "v1",
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        body.toString("base64url"),
      ].join(".");
    },
    open<T>(provider: string, sealed: string): T | null {
      try {
        const [version, iv, tag, body] = sealed.split(".");
        if (version !== "v1" || !iv || !tag || !body) return null;
        const decipher = createDecipheriv(
          "aes-256-gcm",
          key,
          Buffer.from(iv, "base64url"),
        );
        decipher.setAAD(Buffer.from(provider));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return JSON.parse(
          Buffer.concat([
            decipher.update(Buffer.from(body, "base64url")),
            decipher.final(),
          ]).toString("utf8"),
        ) as T;
      } catch {
        return null;
      }
    },
  };
}

type Exclusive = <T>(work: () => Promise<T> | T) => Promise<T>;
/** A slot that was missed by up to this long (sleep, restart, slow tick) still runs once. */
const scheduleGrace = 30;

export function createIntegrations({
  db,
  secret,
  baseURL,
  now,
  read,
  fetchImpl = fetch,
  env = process.env,
}: {
  db: DatabaseSync;
  secret: string;
  baseURL: string;
  now: () => Date;
  read: () => StudioState;
  fetchImpl?: Fetch;
  env?: NodeJS.ProcessEnv;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS helm_integrations(provider TEXT PRIMARY KEY,credentials TEXT,account_name TEXT NOT NULL DEFAULT '',environment TEXT NOT NULL DEFAULT '',connected_by TEXT,connected_at TEXT,last_attempt_at TEXT,last_success_at TEXT,last_error TEXT NOT NULL DEFAULT '',details TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS helm_oauth_states(state_hash TEXT PRIMARY KEY,provider TEXT NOT NULL,person_id TEXT NOT NULL,expires_at INTEGER NOT NULL,consumed_at INTEGER);
    CREATE TABLE IF NOT EXISTS helm_sync_runs(slot TEXT PRIMARY KEY,started_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_external_records(provider TEXT NOT NULL,entity TEXT NOT NULL,external_id TEXT NOT NULL,body TEXT NOT NULL,fetched_at TEXT NOT NULL,ignored INTEGER NOT NULL DEFAULT 0,missing INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(provider,entity,external_id));`);
  const vault = sealer(secret);
  db.exec(
    "CREATE TABLE IF NOT EXISTS helm_provider_configuration(provider TEXT PRIMARY KEY,ciphertext TEXT NOT NULL,updated_by TEXT NOT NULL,updated_at TEXT NOT NULL)",
  );
  const savedConfiguration = db
    .prepare(
      "SELECT ciphertext FROM helm_provider_configuration WHERE provider='quickbooks'",
    )
    .get() as { ciphertext: string } | undefined;
  const storedConfiguration = savedConfiguration
    ? vault.open<{ clientId: string; clientSecret: string }>(
        "quickbooks-config",
        savedConfiguration.ciphertext,
      )
    : null;
  let quickBooks = savedConfiguration
    ? storedConfiguration
      ? quickBooksConfiguration(
          {
            ...env,
            HELM_QUICKBOOKS_CLIENT_ID: storedConfiguration.clientId,
            HELM_QUICKBOOKS_CLIENT_SECRET: storedConfiguration.clientSecret,
            HELM_QUICKBOOKS_ENVIRONMENT: "production",
          },
          baseURL,
        )
      : null
    : quickBooksConfiguration(env, baseURL);
  // Each replacement gets a persisted identity; credential rotation stays within it.
  // A run owns its transport and every later database effect until it is finished.
  if (
    !(
      db.prepare("PRAGMA table_info(helm_integrations)").all() as {
        name: string;
      }[]
    ).some((column) => column.name === "generation")
  )
    db.exec(
      "ALTER TABLE helm_integrations ADD COLUMN generation TEXT NOT NULL DEFAULT ''",
    );
  type Run = {
    provider: IntegrationProvider;
    kind: "connect" | "sync" | "disconnect";
    generation: string;
    controller: AbortController;
  };
  const runs = new Map<IntegrationProvider, Run>();
  let stopped = false;
  const row = (provider: IntegrationProvider) =>
    db
      .prepare("SELECT * FROM helm_integrations WHERE provider=?")
      .get(provider) as Row | undefined;
  const ensure = (provider: IntegrationProvider) =>
    db
      .prepare("INSERT OR IGNORE INTO helm_integrations(provider) VALUES(?)")
      .run(provider);
  const transaction = <T>(work: () => T): T => {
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
  const open = () => {
    if (stopped)
      throw new DomainError(503, "The server is restarting. Please try again.");
  };
  const changed = () =>
    new DomainError(
      409,
      "The connection changed during this request. No records were changed.",
    );
  // Call while holding the database gate, after checking the initiating person.
  function begin(provider: IntegrationProvider, kind: Run["kind"]): Run {
    open();
    const previous = runs.get(provider);
    if (!integrationOperationTransition(previous?.kind ?? "idle", kind))
      throw new DomainError(
        409,
        "A connection request is already running for this account.",
      );
    ensure(provider);
    const generation =
      kind === "sync" ? row(provider)!.generation : randomUUID();
    if (kind !== "sync")
      db.prepare(
        "UPDATE helm_integrations SET generation=? WHERE provider=?",
      ).run(generation, provider);
    previous?.controller.abort(changed());
    const run: Run = {
      provider,
      kind,
      generation,
      controller: new AbortController(),
    };
    runs.set(provider, run);
    return run;
  }
  function guard(run: Run) {
    open();
    run.controller.signal.throwIfAborted();
    if (
      runs.get(run.provider) !== run ||
      row(run.provider)?.generation !== run.generation
    ) {
      run.controller.abort(changed());
      throw run.controller.signal.reason;
    }
  }
  const finish = (run: Run) => {
    if (runs.get(run.provider) === run) runs.delete(run.provider);
  };
  const transport =
    (run: Run): Fetch =>
    async (input, init) => {
      open();
      run.controller.signal.throwIfAborted();
      const signal = init?.signal
        ? AbortSignal.any([run.controller.signal, init.signal])
        : run.controller.signal;
      const response = await fetchImpl(input, { ...init, signal });
      if (signal.aborted) {
        void response.body?.cancel().catch(() => {});
        throw signal.reason;
      }
      return response;
    };
  async function owned<T>(run: Run, work: () => Promise<T>): Promise<T> {
    const signal = run.controller.signal;
    signal.throwIfAborted();
    let cancel = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      return await Promise.race([work(), cancelled]);
    } finally {
      signal.removeEventListener("abort", cancel);
      finish(run);
    }
  }
  function recordFailure(run: Run, error: unknown) {
    // Also guards continuations from providers that ignore AbortSignal after stop.
    if (
      stopped ||
      run.controller.signal.aborted ||
      runs.get(run.provider) !== run ||
      !(error instanceof ProviderError)
    )
      return;
    if (row(run.provider)?.generation !== run.generation) return;
    if (error.reconnect && run.provider === "granola")
      db.prepare("DELETE FROM helm_external_records WHERE provider=?").run(
        run.provider,
      );
    db.prepare(
      `UPDATE helm_integrations SET last_error=?${error.reconnect && run.kind === "sync" ? ",credentials=NULL,details='{}'" : ""} WHERE provider=? AND generation=?`,
    ).run(error.message, run.provider, run.generation);
  }

  const lookup: ExternalLookup = (provider, entity, id) => {
    const found = db
      .prepare(
        "SELECT body,ignored,missing FROM helm_external_records WHERE provider=? AND entity=? AND external_id=?",
      )
      .get(provider, entity, id) as
      | { body: string; ignored: number; missing: number }
      | undefined;
    return found
      ? {
          ...(JSON.parse(found.body) as ExternalRecord),
          ignored: found.ignored === 1,
          missing: found.missing === 1,
        }
      : undefined;
  };

  function status(provider: IntegrationProvider): ConnectionStatus {
    const saved = row(provider);
    const counts = Object.fromEntries(
      (
        db
          .prepare(
            "SELECT entity,COUNT(*) AS count FROM helm_external_records WHERE provider=? GROUP BY entity",
          )
          .all(provider) as { entity: string; count: number }[]
      ).map((item) => [item.entity, item.count]),
    );
    const details = JSON.parse(saved?.details ?? "{}");
    return {
      provider,
      credentialsSaved: !!saved?.credentials,
      identityVerified: !!saved?.credentials && !!saved?.connected_at,
      sourceConfigured:
        !!saved?.credentials &&
        (provider === "quickbooks" ||
          provider === "mercury" ||
          !!details.scope),
      selectedSource: details.sourceName ?? "",
      syncState: integrationSyncState({
        connected: !!saved?.credentials,
        error: !!saved?.last_error,
        syncing: runs.get(provider)?.kind === "sync",
        hasSuccess: !!saved?.last_success_at,
      }),
      configured: provider === "quickbooks" ? !!quickBooks : true,
      connected: !!saved?.credentials,
      accountName: saved?.account_name ?? "",
      environment:
        provider === "quickbooks"
          ? (quickBooks?.environment ?? "")
          : "production",
      connectedAt: saved?.credentials ? saved.connected_at : null,
      lastAttemptAt: saved?.last_attempt_at ?? null,
      lastSuccessAt: saved?.last_success_at ?? null,
      lastError: saved?.last_error ?? "",
      syncing: runs.get(provider)?.kind === "sync",
      counts,
    };
  }
  const bankAccounts = (): BankAccountBalance[] => {
    const saved = row("mercury");
    if (!saved?.credentials) return [];
    try {
      return (
        (JSON.parse(saved.details) as { balances?: BankAccountBalance[] })
          .balances ?? []
      );
    } catch {
      return [];
    }
  };

  const lookupActivity = (
    provider: IntegrationProvider,
    kind: "time" | "note",
    id: string,
  ): (ActivityRecord & { ignored: boolean }) | undefined => {
    const found = db
      .prepare(
        "SELECT body,ignored FROM helm_external_records WHERE missing=0 AND provider=? AND entity=? AND external_id=?",
      )
      .get(provider, kind, id) as { body: string; ignored: number } | undefined;
    return found
      ? {
          ...(JSON.parse(found.body) as ActivityRecord),
          ignored: found.ignored === 1,
        }
      : undefined;
  };
  function activityRecords(
    state: StudioState,
    actor: Person,
  ): ActivityRecord[] {
    const rows = db
      .prepare(
        `SELECT body,ignored FROM helm_external_records WHERE missing=0 AND provider IN ('toggl','granola') ORDER BY provider,entity,fetched_at`,
      )
      .all() as { body: string; ignored: number }[];
    return rows
      .map((saved) => {
        const record = JSON.parse(saved.body) as ActivityRecord;
        const imported =
          record.provider === "toggl"
            ? state.timeEntries.some(
                (entry) =>
                  entry.external?.provider === "toggl" &&
                  entry.external.id === record.id,
              )
            : state.sources.some(
                (source) =>
                  source.provider === "granola" &&
                  source.externalId === record.id,
              );
        const importedEntry =
          record.provider === "toggl"
            ? state.timeEntries.find(
                (e) =>
                  e.external?.provider === "toggl" &&
                  e.external.id === record.id,
              )
            : undefined;
        return {
          ...record,
          imported,
          changed:
            !!importedEntry &&
            importedEntry.external?.version !== record.version,
          ignored: saved.ignored === 1,
        };
      })
      .filter((record) => !!row(record.provider)?.credentials)
      .filter((record) =>
        record.provider === "granola"
          ? canAccessFinance(actor)
          : record.ownerId === actor.id,
      );
  }
  function review(state: StudioState): ReviewedRecord[] {
    const rows = db
      .prepare(
        "SELECT body,ignored,missing FROM helm_external_records WHERE provider IN ('quickbooks','mercury') ORDER BY provider,entity,fetched_at",
      )
      .all() as { body: string; ignored: number; missing: number }[];
    return rows.map(
      (saved) =>
        financialReceiptReview(state, {
          ...(JSON.parse(saved.body) as ExternalRecord),
          ignored: saved.ignored === 1,
          missing: saved.missing === 1,
        }).record,
    );
  }

  function publish(
    provider: IntegrationProvider,
    records: ExternalRecord[],
    extra: {
      accountName?: string;
      details?: unknown;
      fullSnapshot?: boolean;
    } = {},
  ) {
    const at = now().toISOString();
    transaction(() => {
      const seen = new Set(
        records.map((record) => `${record.entity}:${record.id}`),
      );
      const upsert = db.prepare(
        "INSERT INTO helm_external_records(provider,entity,external_id,body,fetched_at,missing) VALUES(?,?,?,?,?,0) ON CONFLICT(provider,entity,external_id) DO UPDATE SET body=excluded.body,fetched_at=excluded.fetched_at,missing=0",
      );
      for (const record of records)
        upsert.run(
          provider,
          record.entity,
          record.id,
          JSON.stringify(record),
          at,
        );
      // QuickBooks sync reads complete history, so absence is meaningful. Mercury
      // reads a rolling window, so older receipts simply stop refreshing.
      if (
        provider === "quickbooks" ||
        (provider === "granola" && extra.fullSnapshot)
      )
        for (const existing of db
          .prepare(
            "SELECT entity,external_id FROM helm_external_records WHERE provider=?",
          )
          .all(provider) as { entity: string; external_id: string }[])
          if (!seen.has(`${existing.entity}:${existing.external_id}`))
            db.prepare(
              "UPDATE helm_external_records SET missing=1 WHERE provider=? AND entity=? AND external_id=?",
            ).run(provider, existing.entity, existing.external_id);
      db.prepare(
        `UPDATE helm_integrations SET last_success_at=?,last_error=''${extra.accountName ? ",account_name=?" : ""}${extra.details ? ",details=?" : ""} WHERE provider=?`,
      ).run(
        ...[
          at,
          ...(extra.accountName ? [extra.accountName] : []),
          ...(extra.details ? [JSON.stringify(extra.details)] : []),
          provider,
        ],
      );
    });
  }

  function mount({
    app,
    readAuthorizedSnapshot,
    runExclusive,
  }: {
    app: Express;
    readAuthorizedSnapshot: Snapshot;
    runExclusive: <T>(work: () => Promise<T> | T) => Promise<T>;
  }) {
    const providerParam = z.enum(providers);
    const route =
      (
        handler: (
          req: Request,
          res: Parameters<RequestHandler>[1],
        ) => Promise<void>,
      ): RequestHandler =>
      async (req, res) => {
        try {
          open();
          if (hasAuthorization(req))
            throw new DomainError(
              403,
              "Agent tokens cannot use accounting or banking connections",
            );
          await handler(req, res);
        } catch (error) {
          if (error instanceof DomainError) {
            res.status(error.status).json({ error: error.message });
            return;
          }
          if (error instanceof ProviderError) {
            res.status(502).json({ error: error.message });
            return;
          }
          if (error instanceof z.ZodError) {
            res.status(400).json({ error: friendlyMessage(error.issues) });
            return;
          }
          console.error(
            "Helm integration failed",
            error instanceof Error ? error.name : "Unknown error",
          );
          res
            .status(500)
            .json({ error: "The connection request could not be completed." });
        }
      };
    const authorized = async (
      req: Request,
      check: (actor: Person | null) => boolean,
      message: string,
    ) => {
      open();
      const { state, actor } = await readAuthorizedSnapshot(req);
      open();
      if (!actor) throw new DomainError(401, "Sign in to continue");
      if (!check(actor)) throw new DomainError(403, message);
      return { state, actor };
    };
    const operator = (req: Request) =>
      authorized(
        req,
        financeOperator,
        "Accounting and banking connections require an active internal Partner with financial access.",
      );
    const admin = (req: Request) =>
      authorized(
        req,
        connectionAdmin,
        "Only a Partner with financial access can connect or disconnect accounts.",
      );

    app.get(
      "/api/integrations",
      route(async (req, res) => {
        await runExclusive(async () => {
          const { actor } = await operator(req);
          const body: IntegrationsResponse = {
            mail: {
              provider: env.HELM_MAIL_PROVIDER ?? null,
              configured: Boolean(env.HELM_MAIL_PROVIDER && env.HELM_MAIL_FROM),
              resendConfigured:
                env.HELM_MAIL_PROVIDER === "resend" &&
                Boolean(env.RESEND_API_KEY),
            },
            canConnect: connectionAdmin(actor),
            canSync: true,
            connections: providers.map(status),
            bankAccounts: bankAccounts(),
            redirectURI: `${baseURL}/api/integrations/quickbooks/callback`,
          };
          res.json(body);
        });
      }),
    );
    app.get(
      "/api/integrations/records",
      route(async (req, res) => {
        await runExclusive(async () => {
          const { state, actor } = await operator(req);
          res.json({ records: review(visibleState(state, actor)) });
        });
      }),
    );
    app.post(
      "/api/integrations/records/ignore",
      route(async (req, res) => {
        const input = z
          .object({
            provider: providerParam,
            entity: z.enum(["invoice", "payment", "transaction"]),
            id: z.string().min(1).max(200),
            ignored: z.boolean(),
          })
          .strict()
          .parse(req.body);
        await runExclusive(async () => {
          await operator(req);
          const changed = db
            .prepare(
              "UPDATE helm_external_records SET ignored=? WHERE provider=? AND entity=? AND external_id=?",
            )
            .run(input.ignored ? 1 : 0, input.provider, input.entity, input.id);
          if (changed.changes !== 1)
            throw new DomainError(404, "Provider record not found");
        });
        res.json({ ok: true });
      }),
    );

    app.post(
      "/api/integrations/quickbooks/configure",
      route(async (req, res) => {
        const input = z
          .object({
            clientId: z.string().trim().min(6).max(500),
            clientSecret: z.string().trim().min(8).max(500),
          })
          .strict()
          .parse(req.body);
        await runExclusive(async () => {
          const { actor } = await admin(req);
          if (row("quickbooks")?.credentials || runs.has("quickbooks"))
            throw new DomainError(
              409,
              "Disconnect QuickBooks before changing its app configuration.",
            );
          const configuration = quickBooksConfiguration(
            {
              ...env,
              HELM_QUICKBOOKS_CLIENT_ID: input.clientId,
              HELM_QUICKBOOKS_CLIENT_SECRET: input.clientSecret,
              HELM_QUICKBOOKS_ENVIRONMENT: "production",
            },
            baseURL,
          );
          if (!configuration)
            throw new DomainError(
              422,
              "Provide both production app credentials.",
            );
          db.prepare(
            "INSERT INTO helm_provider_configuration(provider,ciphertext,updated_by,updated_at) VALUES('quickbooks',?,?,?) ON CONFLICT(provider) DO UPDATE SET ciphertext=excluded.ciphertext,updated_by=excluded.updated_by,updated_at=excluded.updated_at",
          ).run(
            vault.seal("quickbooks-config", input),
            actor!.id,
            now().toISOString(),
          );
          db.prepare(
            "DELETE FROM helm_oauth_states WHERE provider='quickbooks'",
          ).run();
          quickBooks = configuration;
        });
        res.json({
          configured: true,
          environment: "production",
          authorizationCreated: false,
        });
      }),
    );
    app.post(
      "/api/integrations/quickbooks/connect",
      route(async (req, res) => {
        const url = await runExclusive(async () => {
          const { actor } = await admin(req);
          if (!quickBooks)
            throw new DomainError(
              409,
              "QuickBooks is not configured on this server. Ask the operator to set the QuickBooks app credentials.",
            );
          const state = randomBytes(32).toString("base64url"),
            at = now().getTime();
          db.prepare(
            "DELETE FROM helm_oauth_states WHERE expires_at<=? OR consumed_at IS NOT NULL",
          ).run(at);
          db.prepare(
            "INSERT INTO helm_oauth_states(state_hash,provider,person_id,expires_at) VALUES(?,?,?,?)",
          ).run(
            createHash("sha256").update(state).digest("hex"),
            "quickbooks",
            actor!.id,
            at + stateLifetime,
          );
          return quickBooksAuthorizeURL(quickBooks, state);
        });
        res.json({ url });
      }),
    );
    // Session cookies are SameSite=Strict, so Intuit's cross-site redirect
    // arrives without them. Hand the one-time parameters to the signed-in app
    // in the URL fragment; it completes the connection with a same-origin POST.
    app.get("/api/integrations/quickbooks/callback", (req, res) => {
      const pick = (key: string) =>
        typeof req.query[key] === "string"
          ? (req.query[key] as string).slice(0, 2000)
          : "";
      const params = new URLSearchParams(
        Object.fromEntries(
          ["code", "state", "realmId", "error"]
            .map((key) => [key, pick(key)])
            .filter(([, value]) => value),
        ),
      );
      res.redirect(303, `${baseURL}/#/settings/quickbooks?${params}`);
    });
    app.post(
      "/api/integrations/quickbooks/complete",
      route(async (req, res) => {
        const input = z
          .object({
            state: z.string().min(20).max(200),
            code: z.string().min(1).max(2000).optional(),
            realmId: z
              .string()
              .regex(/^\d{1,40}$/, "QuickBooks did not identify a company")
              .optional(),
            error: z.string().max(200).optional(),
          })
          .strict()
          .parse(req.body);
        if (!quickBooks)
          throw new DomainError(
            409,
            "QuickBooks is not configured on this server.",
          );
        // Bind completion to the initiating signed-in Partner and consume the
        // state once, before any network request.
        const prepared = await runExclusive(async () => {
          const { actor } = await admin(req);
          const hash = createHash("sha256").update(input.state).digest("hex");
          const saved = db
            .prepare(
              "SELECT person_id,expires_at,consumed_at FROM helm_oauth_states WHERE state_hash=? AND provider=?",
            )
            .get(hash, "quickbooks") as
            | {
                person_id: string;
                expires_at: number;
                consumed_at: number | null;
              }
            | undefined;
          if (
            !saved ||
            authorizationState(saved, now().getTime()) !== "available" ||
            actor!.id !== saved.person_id
          )
            throw new DomainError(
              400,
              "This QuickBooks authorization link has expired or was already used. Start the connection again.",
            );
          db.prepare(
            "UPDATE helm_oauth_states SET consumed_at=? WHERE state_hash=?",
          ).run(now().getTime(), hash);
          if (input.error || !input.code || !input.realmId)
            throw new DomainError(
              400,
              "QuickBooks authorization was cancelled. No connection was made.",
            );
          const configuration = quickBooks;
          if (!configuration)
            throw new DomainError(
              409,
              "QuickBooks configuration changed. Start again.",
            );
          return {
            actor: actor!,
            run: begin("quickbooks", "connect"),
            configuration,
          };
        });
        const { run, actor, configuration } = prepared;
        const company = await owned(run, async () => {
          try {
            const client = createQuickBooksClient(
              configuration,
              transport(run),
              now,
            );
            const credentials = await client.exchange(
              input.code!,
              input.realmId!,
            );
            const company = await client.company(credentials);
            await runExclusive(async () => {
              guard(run);
              const current = await admin(req);
              guard(run);
              if (current.actor!.id !== actor.id)
                throw new DomainError(
                  403,
                  "The account completing this connection changed. Start again.",
                );
              db.prepare(
                `UPDATE helm_integrations SET credentials=?,account_name=?,environment=?,connected_by=?,connected_at=?,last_attempt_at=NULL,last_success_at=NULL,details='{}',last_error='' WHERE provider='quickbooks' AND generation=?`,
              ).run(
                vault.seal("quickbooks", credentials),
                company.name,
                configuration.environment,
                actor.id,
                now().toISOString(),
                run.generation,
              );
            });
            return company;
          } catch (error) {
            await runExclusive(() => recordFailure(run, error));
            throw error;
          }
        });
        res.json({ ok: true, accountName: company.name });
      }),
    );
    // Toggl and Granola keys are personal: whoever connects one owns those records.
    const personalOwner = async (req: Request) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) throw new DomainError(401, "Sign in to continue");
      if (actor.active === false || actor.type === "Contractor")
        throw new DomainError(
          403,
          "Connect a personal account from an internal Helm account.",
        );
      return { state, actor };
    };
    const activityInput = z
      .object({
        token: z.string().trim().min(8, "Paste the API key").max(400),
        workspaceId: z.number().int().positive().optional(),
        folderId: z
          .string()
          .regex(/^fol_[a-zA-Z0-9]{14}$/)
          .optional(),
        spaceId: z
          .string()
          .regex(/^spa_[a-zA-Z0-9]{14}$/)
          .optional(),
      })
      .strict();
    async function activityDiscovery(
      provider: "toggl" | "granola",
      token: string,
      req: Request,
      fetcher: Fetch,
    ) {
      const { state, actor } = await personalOwner(req);
      if (provider === "granola" && !canAccessFinance(actor))
        throw new DomainError(
          403,
          "Meeting-note connections require Partner financial access.",
        );
      const options = {
        fetchImpl: fetcher,
        now,
        timezone: state.studio.timezone,
      };
      const data =
        provider === "toggl"
          ? await createTogglClient(token, options).discover()
          : await createGranolaClient(token, options).discover();
      return { actor, state, data };
    }
    for (const provider of ["toggl", "granola"] as const)
      app.post(
        `/api/integrations/${provider}/discover`,
        route(async (req, res) => {
          const { token } = activityInput.parse(req.body);
          const first = await runExclusive(() => personalOwner(req));
          const { data } = await activityDiscovery(
            provider,
            token,
            req,
            fetchImpl,
          );
          const currentActor = await runExclusive(async () => {
            const current = await personalOwner(req);
            if (current.actor.id !== first.actor.id)
              throw new DomainError(
                403,
                "The signed-in account changed. Start again.",
              );
            if (provider === "granola" && !canAccessFinance(current.actor))
              throw new DomainError(
                403,
                "Partner financial access is required.",
              );
            return current.actor;
          });
          if (provider === "toggl" && !canAccessFinance(currentActor)) {
            const own = data as Awaited<
              ReturnType<ReturnType<typeof createTogglClient>["discover"]>
            >;
            res.json({
              name: "Your Toggl account",
              workspaces: own.workspaces.map((w, i) => ({
                ...w,
                name: `Workspace ${i + 1}`,
              })),
            });
          } else res.json(data);
        }),
      );
    const connectKey = (provider: "toggl" | "granola") =>
      route(async (req, res) => {
        const input = activityInput.parse(req.body),
          { token } = input;
        if (
          (provider === "toggl" && !input.workspaceId) ||
          (provider === "granola" &&
            Number(Boolean(input.folderId)) + Number(Boolean(input.spaceId)) !==
              1)
        )
          throw new DomainError(422, "Choose one source before connecting.");
        const { state, actor } = await runExclusive(() => personalOwner(req));
        if (provider === "granola" && !canAccessFinance(actor))
          throw new DomainError(
            403,
            "Meeting-note connections require Partner financial access.",
          );
        const run = await runExclusive(() => {
          const existing = row(provider);
          if (existing?.credentials && existing.connected_by !== actor.id)
            throw new DomainError(
              409,
              "Another studio member connected this provider. Disconnect that connection before replacing it.",
            );
          return begin(provider, "connect");
        });
        const verified = await owned(run, async () => {
          const { data } = await activityDiscovery(
            provider,
            token,
            req,
            transport(run),
          );
          const options =
            provider === "toggl"
              ? (data as { workspaces: { id: number; name: string }[] })
                  .workspaces
              : input.folderId
                ? (data as { folders: { id: string; name: string }[] }).folders
                : (data as { spaces: { id: string; name: string }[] }).spaces;
          const chosen = options.find(
            (o) =>
              o.id === (input.workspaceId ?? input.folderId ?? input.spaceId),
          );
          if (!chosen)
            throw new DomainError(
              422,
              "Choose a source available to this account.",
            );
          const scope = {
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            ...(input.folderId ? { folderId: input.folderId } : {}),
            ...(input.spaceId ? { spaceId: input.spaceId } : {}),
          };
          const publicName = await runExclusive(async () => {
            guard(run);
            const current = await personalOwner(req);
            if (
              current.actor.id !== actor.id ||
              (provider === "granola" && !canAccessFinance(current.actor))
            )
              throw new DomainError(
                403,
                "The account completing this connection changed. Start again.",
              );
            ensure(provider);
            db.prepare(
              `UPDATE helm_integrations SET credentials=?,account_name=?,environment='production',connected_by=?,connected_at=?,last_attempt_at=NULL,last_success_at=NULL,details=?,last_error='' WHERE provider=? AND generation=?`,
            ).run(
              vault.seal(provider, { token, scope }),
              data.name,
              actor.id,
              now().toISOString(),
              JSON.stringify({ sourceName: chosen.name, scope }),
              provider,
              run.generation,
            );
            db.prepare(
              "DELETE FROM helm_external_records WHERE provider=?",
            ).run(provider);
            return canAccessFinance(current.actor)
              ? data.name
              : "Your Toggl account";
          });
          return { name: publicName };
        });
        res.json({ ok: true, accountName: verified.name });
      });
    // Status for personal connections, visible to every internal account. Only the connector sees their own account name and errors.
    app.get(
      "/api/integrations/personal",
      route(async (req, res) => {
        await runExclusive(async () => {
          const { actor } = await personalOwner(req);
          const view = (provider: "toggl" | "granola") => {
            const saved = row(provider);
            const mine =
              !!saved?.credentials && saved.connected_by === actor.id;
            const details = JSON.parse(saved?.details ?? "{}");
            return {
              provider,
              sourceConfigured: mine && !!details.scope,
              selectedSource: mine
                ? canAccessFinance(actor)
                  ? (details.sourceName ?? "")
                  : "Selected workspace"
                : "",
              recordCount: mine
                ? (
                    db
                      .prepare(
                        "SELECT COUNT(*) n FROM helm_external_records WHERE provider=?",
                      )
                      .get(provider) as { n: number }
                  ).n
                : 0,
              connected: !!saved?.credentials,
              mine,
              accountName: mine
                ? canAccessFinance(actor)
                  ? (saved?.account_name ?? "")
                  : "Your " +
                    (provider === "toggl" ? "Toggl" : "Granola") +
                    " account"
                : saved?.credentials
                  ? "Connected by a studio member"
                  : "",
              lastSuccessAt: mine ? (saved?.last_success_at ?? null) : null,
              lastError: mine ? (saved?.last_error ?? "") : "",
            };
          };
          res.json({ connections: [view("toggl"), view("granola")] });
        });
      }),
    );
    app.post("/api/integrations/toggl/connect", connectKey("toggl"));
    app.post("/api/integrations/granola/connect", connectKey("granola"));
    app.get(
      "/api/integrations/activity",
      route(async (req, res) => {
        const provider = z.enum(["toggl", "granola"]).parse(req.query.provider);
        await runExclusive(async () => {
          const { state, actor } = await personalOwner(req);
          const all = activityRecords(state, actor).filter(
            (record) => record.provider === provider,
          );
          res.json({
            records: canAccessFinance(actor)
              ? all
              : all
                  .filter(
                    (record) =>
                      record.provider === "toggl" &&
                      record.ownerId === actor.id,
                  )
                  .map((record) => ({
                    provider: record.provider,
                    kind: record.kind,
                    id: record.id,
                    version: record.version,
                    date: record.date,
                    title: record.title,
                    description: record.description,
                    hours: record.hours,
                    start: record.start,
                    end: record.end,
                    billable: record.billable,
                    tags: record.tags,
                    changed: record.changed,
                    context: record.context,
                    content: "",
                    url: "",
                    ownerId: actor.id,
                    imported: record.imported,
                    ignored: record.ignored,
                  })),
          });
        });
      }),
    );
    app.post(
      "/api/integrations/mercury/connect",
      route(async (req, res) => {
        const { token } = z
          .object({
            token: z
              .string()
              .trim()
              .min(16, "Paste the Mercury API token")
              .max(400),
          })
          .strict()
          .parse(req.body);
        if (!validMercuryToken(token))
          throw new DomainError(
            400,
            "That does not look like a Mercury API token.",
          );
        const { state, actor, run } = await runExclusive(async () => {
          const snapshot = await admin(req);
          return { ...snapshot, run: begin("mercury", "connect") };
        });
        const verified = await owned(run, async () => {
          try {
            const verified = await createMercuryClient(
              token,
              transport(run),
              now,
              state.studio.timezone,
            ).verify();
            await runExclusive(async () => {
              guard(run);
              const current = await admin(req);
              guard(run);
              if (current.actor!.id !== actor!.id)
                throw new DomainError(
                  403,
                  "The account completing this connection changed. Start again.",
                );
              db.prepare(
                `UPDATE helm_integrations SET credentials=?,account_name=?,environment='production',connected_by=?,connected_at=?,last_attempt_at=NULL,last_success_at=NULL,details='{}',last_error='' WHERE provider='mercury' AND generation=?`,
              ).run(
                vault.seal("mercury", { token }),
                verified.name,
                actor!.id,
                now().toISOString(),
                run.generation,
              );
            });
            return verified;
          } catch (error) {
            await runExclusive(() => recordFailure(run, error));
            throw error;
          }
        });
        res.json({ ok: true, accountName: verified.name });
      }),
    );
    app.post(
      "/api/integrations/:provider/disconnect",
      route(async (req, res) => {
        const provider = providerParam.parse(req.params.provider);
        const { credentials, run } = await runExclusive(async () => {
          if (provider === "toggl" || provider === "granola") {
            const { actor } = await personalOwner(req);
            const owner = row(provider)?.connected_by;
            if (owner !== actor.id && !(actor.role === "Partner"))
              throw new DomainError(
                403,
                "Only the person who connected this account can disconnect it.",
              );
          } else await admin(req);
          const saved = row(provider);
          if (!saved?.credentials)
            throw new DomainError(409, "This connection is not active.");
          const credentials = vault.open<QuickBooksCredentials>(
              provider,
              saved.credentials,
            ),
            run = begin(provider, "disconnect");
          // Imported Helm records and cached provider copies survive disconnection.
          db.prepare(
            `UPDATE helm_integrations SET credentials=NULL,details='{}',last_error='' WHERE provider=? AND generation=?`,
          ).run(provider, run.generation);
          if (provider === "toggl" || provider === "granola")
            db.prepare(
              "DELETE FROM helm_external_records WHERE provider=?",
            ).run(provider);
          return { credentials, run };
        });
        await owned(run, async () => {
          if (provider === "quickbooks" && quickBooks && credentials)
            await createQuickBooksClient(
              quickBooks,
              transport(run),
              now,
            ).revoke(credentials);
        });
        res.json({ ok: true });
      }),
    );
    app.post(
      "/api/integrations/:provider/sync",
      route(async (req, res) => {
        const provider = providerParam.parse(req.params.provider);
        // Personal connections sync for their owner; studio connections need a financial operator.
        await sync(provider, runExclusive, async () => {
          if (provider === "toggl" || provider === "granola") {
            const { actor } = await personalOwner(req);
            if (provider === "granola" && !canAccessFinance(actor))
              throw new DomainError(
                403,
                "Partner financial access is required for meeting-note sync.",
              );
            if (row(provider)?.connected_by !== actor.id)
              throw new DomainError(
                403,
                "Only the person who connected this account can sync it.",
              );
          } else await operator(req);
        });
        res.json({ connection: status(provider) });
      }),
    );
    exclusive = runExclusive;
  }

  /** One run owns refresh, publication and failures for its exact connection. */
  async function sync(
    provider: IntegrationProvider,
    runExclusive: Exclusive,
    authorize: () => Promise<void> | void,
  ) {
    const { run, sealed, timezone, lastSuccessAt, details } =
      await runExclusive(async () => {
        open();
        await authorize();
        open();
        const saved = row(provider);
        if (!saved?.credentials)
          throw new DomainError(409, "Connect this account before syncing.");
        const run = begin(provider, "sync");
        db.prepare(
          "UPDATE helm_integrations SET last_attempt_at=? WHERE provider=?",
        ).run(now().toISOString(), provider);
        return {
          run,
          sealed: saved.credentials,
          timezone: read().studio.timezone,
          lastSuccessAt: saved.last_success_at,
          details: JSON.parse(saved.details),
        };
      });
    await owned(run, async () => {
      try {
        if (provider === "quickbooks") {
          if (!quickBooks)
            throw new DomainError(
              409,
              "QuickBooks is not configured on this server.",
            );
          let credentials = vault.open<QuickBooksCredentials>(provider, sealed);
          if (!credentials)
            throw new ProviderError(
              "The saved QuickBooks authorization can no longer be read. Reconnect QuickBooks.",
              true,
            );
          const client = createQuickBooksClient(
            quickBooks,
            transport(run),
            now,
          );
          if (credentials.accessExpiresAt - 60000 <= now().getTime()) {
            if (credentials.refreshExpiresAt <= now().getTime())
              throw new ProviderError(
                "QuickBooks authorization expired. Reconnect QuickBooks.",
                true,
              );
            credentials = await client.refresh(credentials);
            const refreshed = credentials;
            // Persist Intuit's rotated tokens before later reads, only for this run.
            await runExclusive(async () => {
              guard(run);
              await authorize();
              guard(run);
              const changed = db
                .prepare(
                  "UPDATE helm_integrations SET credentials=? WHERE provider=? AND generation=? AND credentials=?",
                )
                .run(
                  vault.seal(provider, refreshed),
                  provider,
                  run.generation,
                  sealed,
                );
              if (changed.changes !== 1)
                throw new DomainError(
                  409,
                  "QuickBooks changed during the refresh. No records were changed.",
                );
            });
          }
          const records = await client.records(credentials);
          await runExclusive(async () => {
            guard(run);
            await authorize();
            guard(run);
            publish(provider, records);
          });
        } else if (provider === "toggl" || provider === "granola") {
          const opened = vault.open<{
            token: string;
            scope?: {
              workspaceId?: number;
              folderId?: string;
              spaceId?: string;
            };
          }>(provider, sealed);
          if (!opened)
            throw new ProviderError(
              `The saved ${provider === "toggl" ? "Toggl" : "Granola"} key can no longer be read. Connect again.`,
              true,
            );
          const fullSnapshot =
            provider !== "granola" ||
            !details.lastFullSyncAt ||
            now().getTime() - Date.parse(details.lastFullSyncAt) >= 86400000;
          const options = {
            fetchImpl: transport(run),
            now,
            timezone,
            scope: opened.scope,
            ...(provider === "granola" && !fullSnapshot && lastSuccessAt
              ? {
                  since: new Date(Date.parse(lastSuccessAt) - 300000)
                    .toISOString()
                    .slice(0, 10),
                }
              : {}),
          };
          const result =
            provider === "toggl"
              ? await createTogglClient(opened.token, options).sync()
              : await createGranolaClient(opened.token, options).sync();
          const owner = row(provider)?.connected_by ?? "";
          await runExclusive(async () => {
            guard(run);
            await authorize();
            guard(run);
            publish(
              provider,
              result.records.map(
                (record) =>
                  ({
                    ...record,
                    entity: record.kind,
                    ownerId: owner,
                  }) as unknown as ExternalRecord,
              ),
              {
                accountName: result.accountName,
                fullSnapshot,
                ...(provider === "granola" && fullSnapshot
                  ? {
                      details: {
                        ...details,
                        lastFullSyncAt: now().toISOString(),
                      },
                    }
                  : {}),
              },
            );
          });
        } else {
          const opened = vault.open<{ token: string }>(provider, sealed);
          if (!opened)
            throw new ProviderError(
              "The saved Mercury token can no longer be read. Connect Mercury again.",
              true,
            );
          const result = await createMercuryClient(
            opened.token,
            transport(run),
            now,
            timezone,
          ).sync();
          await runExclusive(async () => {
            guard(run);
            await authorize();
            guard(run);
            publish(provider, result.records, {
              accountName: result.accountName,
              details: { balances: result.balances },
            });
          });
        }
      } catch (error) {
        await runExclusive(() => recordFailure(run, error));
        throw error;
      }
    });
  }

  let exclusive: Exclusive = async (work) => work();
  const wallClock = new Intl.DateTimeFormat("en-CA", {
    timeZone: syncSchedule.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  /** Runs any due schedule slot once, even across restarts, and syncs each connected provider. */
  async function runSchedule(at = now()) {
    if (stopped) return [];
    const parts = Object.fromEntries(
      wallClock.formatToParts(at).map((part) => [part.type, part.value]),
    );
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    const due = syncSchedule.times.find((time) => {
      const [hour, minute] = time.split(":").map(Number);
      const start = hour! * 60 + minute!;
      return minutes >= start && minutes < start + scheduleGrace;
    });
    if (!due) return [];
    const slot = `${parts.year}-${parts.month}-${parts.day} ${due} ${syncSchedule.timezone}`;
    const claimed = await exclusive(() => {
      if (stopped) return false;
      return (
        db
          .prepare(
            "INSERT OR IGNORE INTO helm_sync_runs(slot,started_at) VALUES(?,?)",
          )
          .run(slot, at.toISOString()).changes === 1
      );
    });
    if (!claimed) return [];
    const results: { provider: IntegrationProvider; ok: boolean }[] = [];
    for (const provider of providers) {
      if (stopped) break;
      if (!row(provider)?.credentials) continue;
      // Failures are recorded on the connection for Settings; messages are fixed text.
      try {
        await sync(provider, exclusive, () => {
          const owner = read().people.find(
            (p) => p.id === row(provider)?.connected_by,
          );
          if (
            !owner ||
            owner.active === false ||
            owner.type === "Contractor" ||
            (provider !== "toggl" && !canAccessFinance(owner))
          )
            throw new DomainError(
              403,
              "The connecting account no longer has access.",
            );
        });
        results.push({ provider, ok: true });
      } catch {
        results.push({ provider, ok: false });
      }
    }
    if (results.length)
      console.log(
        `Helm scheduled sync ${slot}: ${results.map((item) => `${item.provider} ${item.ok ? "ok" : "failed"}`).join(", ")}`,
      );
    return results;
  }
  let timer: NodeJS.Timeout | undefined;
  const start = () => {
    if (stopped || timer) return;
    timer = setInterval(() => {
      void runSchedule().catch(() => {});
    }, 60_000);
    timer.unref();
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = undefined;
    for (const run of runs.values())
      run.controller.abort(
        new DomainError(503, "The server is restarting. Please try again."),
      );
    runs.clear();
  };
  return { lookup, lookupActivity, mount, runSchedule, start, stop };
}
