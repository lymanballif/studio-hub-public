import { AsyncLocalStorage } from "node:async_hooks";
import { friendlyMessage } from "./validation-messages.js";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type express from "express";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { bearer } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import { DomainError, domainErrorBody } from "./domain.js";
import { validTimezone } from "./studio-data.js";
import { authConfiguration } from "./auth-config.js";
import { createDatabaseGate } from "./auth-gate.js";
import type { BootstrapOptions } from "./auth-cli-options.js";
import type { StudioChangeOwner } from "./studio-change.js";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { configuredMailSender, type MailSender } from "./mail.js";
import { createMailOutbox, type SecurityMailKind } from "./mail-outbox.js";
import { createAgentAuth, hasAuthorization } from "./agent-auth.js";
import { createAgentPairing } from "./agent-pairing.js";
import { agentTokenInput, pairingCodeInput } from "./agent-input.js";
import { accessLinkState } from "./infrastructure-state.js";

type AccessToken = {
  id: string;
  token_hash: string;
  kind: "bootstrap" | "invitation";
  person_id: string | null;
  email: string | null;
  expires_at: number;
  claimed_at: number | null;
  consumed_at: number | null;
};
type Binding = { user_id: string; person_id: string; email: string };
const normalizeEmail = (value: string) => value.trim().toLowerCase();
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const password = z
  .string()
  .min(12, "Use at least 12 characters")
  .max(128)
  .refine(
    (value) => value.trim().length >= 12,
    "Use at least 12 characters that are not spaces",
  );
const tokenInput = z.string().min(32).max(256);

export function createStudioAuth(options: {
  db: DatabaseSync;
  dbPath: string;
  read: () => StudioState;
  studioChanges: StudioChangeOwner;
  now: () => Date;
  baseURL?: string;
  authSecret?: string;
  production: boolean;
  mailSender?: MailSender | null;
}) {
  const { db, read, now, studioChanges } = options;
  const runExclusive = createDatabaseGate();
  const config = authConfiguration(options);
  const agents = createAgentAuth({ db, now });
  const pairing = createAgentPairing(db, now, agents);
  db.exec(`CREATE TABLE IF NOT EXISTS radish_auth_bindings(user_id TEXT PRIMARY KEY,person_id TEXT NOT NULL UNIQUE,email TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS radish_access_tokens(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,kind TEXT NOT NULL,person_id TEXT,email TEXT,expires_at INTEGER NOT NULL,claimed_at INTEGER,consumed_at INTEGER,created_by TEXT);
    CREATE TABLE IF NOT EXISTS radish_auth_limits(key TEXT PRIMARY KEY,started_at INTEGER NOT NULL,count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_password_resets(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL,person_id TEXT NOT NULL,email TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL);`);
  const trusted = new AsyncLocalStorage<{ signup?: boolean }>();
  function actorForUser(userId: string, state = read()): Person | null {
    const binding = db
      .prepare("SELECT * FROM radish_auth_bindings WHERE user_id=?")
      .get(userId) as Binding | undefined;
    if (!binding) return null;
    return (
      state.people.find(
        (p) =>
          p.id === binding.person_id &&
          p.active !== false &&
          normalizeEmail(p.email ?? "") === binding.email,
      ) ?? null
    );
  }
  const authOptions: BetterAuthOptions = {
    appName: "Helm",
    baseURL: config.baseURL,
    basePath: "/api/auth",
    secret: config.secret,
    database: db,
    trustedOrigins: [
      config.baseURL,
      ...(process.env.STUDIO_ALLOWED_ORIGINS ?? "")
        .split(/[,\s]+/)
        .filter(Boolean),
      ...(options.production
        ? []
        : [
            "http://localhost:*",
            "http://127.0.0.1:*",
            "tauri://localhost",
            "http://tauri.localhost",
          ]),
    ],
    plugins: [bearer()],
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
    },
    session: {
      expiresIn: 7 * 86400,
      updateAge: 86400,
      cookieCache: { enabled: false },
    },
    advanced: {
      useSecureCookies: config.secure,
      cookiePrefix: "radish-auth",
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "strict",
        secure: config.secure,
      },
      ipAddress: { ipAddressHeaders: ["x-radish-client-ip"] },
    },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email" && !trusted.getStore()?.signup)
          throw new APIError("FORBIDDEN", {
            message: "Accounts require a studio invitation",
          });
        if (
          ctx.path === "/request-password-reset" ||
          ctx.path === "/reset-password" ||
          ctx.path === "/change-password"
        )
          throw new APIError("FORBIDDEN", {
            message: "Use the studio password controls",
          });
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async () => {
            if (!trusted.getStore()?.signup)
              throw new APIError("FORBIDDEN", {
                message: "Accounts require a studio invitation",
              });
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (!actorForUser(session.userId))
              throw new APIError("FORBIDDEN", {
                message:
                  "Your studio access is inactive or has not been granted. Contact a studio partner to restore access.",
              });
          },
        },
      },
    },
  };
  let auth: ReturnType<typeof betterAuth>;
  const ready = (async () => {
    const { runMigrations } = await getMigrations(authOptions);
    await runMigrations();
    auth = betterAuth(authOptions);
    await auth.$context;
  })();
  async function sessionForRequest(req: express.Request) {
    await ready;
    const portable = req.headers["x-studio-session"];
    const headers = { ...req.headers };
    if (
      typeof portable === "string" &&
      /^[A-Za-z0-9_-]{20,256}$/.test(portable)
    )
      headers.authorization = `Bearer ${portable}`;
    return auth.api.getSession({
      headers: fromNodeHeaders(headers),
      query: { disableCookieCache: true, disableRefresh: true },
    });
  }
  // A framework lookup may have awaited while another connection changed access.
  // Check the persisted session again alongside the current workspace/binding.
  function actorForSession(
    session: Awaited<ReturnType<typeof sessionForRequest>>,
    state?: StudioState,
  ): Person | null {
    if (!session) return null;
    const current = db
      .prepare("SELECT userId FROM session WHERE id=? AND expiresAt>?")
      .get(session.session.id, Date.now()) as { userId: string } | undefined;
    if (!current || current.userId !== session.user.id) return null;
    return actorForUser(current.userId, state ?? read());
  }
  async function identity(req: express.Request) {
    const session = await sessionForRequest(req);
    const actor = actorForSession(session);
    return actor && session ? { actor, session } : null;
  }
  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function eligibleUser(email: string, userId?: string, state?: StudioState) {
    const binding = db
      .prepare("SELECT * FROM radish_auth_bindings WHERE email=?")
      .get(normalizeEmail(email)) as Binding | undefined;
    if (!binding || (userId && binding.user_id !== userId)) return null;
    const user = db
      .prepare("SELECT id,email FROM user WHERE id=?")
      .get(binding.user_id) as { id: string; email: string } | undefined;
    const actor = actorForUser(binding.user_id, state ?? read());
    const accounts = db
      .prepare(
        "SELECT id FROM account WHERE userId=? AND providerId='credential' AND accountId=?",
      )
      .all(binding.user_id, binding.user_id);
    return actor &&
      user &&
      normalizeEmail(user.email) === binding.email &&
      accounts.length === 1
      ? { binding, actor, user }
      : null;
  }
  function resetAccess(token: string) {
    const row = db
      .prepare("SELECT * FROM helm_password_resets WHERE token_hash=?")
      .get(digest(token)) as
      | {
          id: string;
          user_id: string;
          person_id: string;
          email: string;
          expires_at: number;
        }
      | undefined;
    if (row) {
      const who = eligibleUser(row.email, row.user_id);
      if (
        row.expires_at > now().getTime() &&
        who &&
        who.actor.id === row.person_id
      )
        return { id: row.id, userId: row.user_id, legacy: false };
    } else {
      // Existing operator links were issued by Better Auth. Redeem those through
      // the same atomic path, never through its non-atomic v1.7 reset endpoint.
      const legacy = db
        .prepare(
          "SELECT id,value,expiresAt FROM verification WHERE identifier=?",
        )
        .get(`reset-password:${token}`) as
        | { id: string; value: string; expiresAt: number }
        | undefined;
      if (legacy && Number(legacy.expiresAt) > now().getTime()) {
        const binding = db
          .prepare("SELECT email FROM radish_auth_bindings WHERE user_id=?")
          .get(legacy.value) as { email: string } | undefined;
        if (binding && eligibleUser(binding.email, legacy.value))
          return { id: legacy.id, userId: legacy.value, legacy: true };
      }
    }
    throw new DomainError(
      400,
      "This reset link is invalid, expired, or already used",
    );
  }
  function mailEligible(kind: SecurityMailKind, refId: string) {
    if (kind === "reset") {
      const row = db
        .prepare(
          "SELECT user_id,person_id,email,expires_at FROM helm_password_resets WHERE id=?",
        )
        .get(refId) as
        | {
            user_id: string;
            person_id: string;
            email: string;
            expires_at: number;
          }
        | undefined;
      const who = row && eligibleUser(row.email, row.user_id);
      return !!(
        row &&
        row.expires_at > now().getTime() &&
        who &&
        who.actor.id === row.person_id
      );
    }
    const row = db
      .prepare("SELECT * FROM radish_access_tokens WHERE id=?")
      .get(refId) as AccessToken | undefined;
    if (kind === "bootstrap")
      return !!(
        row &&
        row.kind === "bootstrap" &&
        row.email &&
        accessLinkState(row, now().getTime()) === "available" &&
        read().people.length === 0
      );
    const person = row && read().people.find((p) => p.id === row.person_id);
    return !!(
      row &&
      row.kind === "invitation" &&
      accessLinkState(row, now().getTime()) === "available" &&
      person &&
      person.active !== false &&
      normalizeEmail(person.email ?? "") === row.email &&
      !accountBound(person.id)
    );
  }
  const mail = createMailOutbox({
    db,
    secret: config.secret,
    sender:
      options.mailSender === undefined
        ? configuredMailSender()
        : options.mailSender,
    now,
    runExclusive,
    eligible: mailEligible,
  });
  void ready.then(() => mail.start()).catch(() => {});
  function issueReset(email: string, sendEmail: boolean, state?: StudioState) {
    const who = eligibleUser(email, undefined, state);
    if (!who) return null;
    const id = randomUUID(),
      token = randomBytes(32).toString("base64url"),
      at = now().getTime(),
      expiresAt = at + 3600000;
    db.prepare(
      "INSERT INTO helm_password_resets(id,token_hash,user_id,person_id,email,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
      id,
      digest(token),
      who.user.id,
      who.actor.id,
      who.binding.email,
      expiresAt,
      at,
    );
    const link = `${config.baseURL}/?resetToken=${encodeURIComponent(token)}`;
    if (sendEmail)
      mail.enqueue(
        "reset",
        id,
        {
          to: who.binding.email,
          subject: "Reset your Helm password",
          text: `Someone requested a password reset for your Helm account.\n\nChoose a new password using this link, which expires in one hour:\n${link}\n\nIf you did not request this, you can ignore this email. Your password has not changed.`,
        },
        expiresAt,
      );
    return { link, expiresInSeconds: 3600 };
  }
  function permitResetRequest(req: express.Request, email: string) {
    const at = now().getTime(),
      limits = [
        {
          key: digest(
            `reset-ip:${req.ip ?? req.socket.remoteAddress ?? "local"}`,
          ),
          max: 10,
          window: 3600000,
        },
        { key: digest(`reset-email:${email}`), max: 3, window: 3600000 },
        { key: digest(`reset-cooldown:${email}`), max: 1, window: 60000 },
      ];
    let permitted = true;
    for (const limit of limits) {
      const row = db
        .prepare("SELECT started_at,count FROM radish_auth_limits WHERE key=?")
        .get(limit.key) as { started_at: number; count: number } | undefined;
      const fresh = !!row && at - row.started_at < limit.window;
      if (fresh && row.count >= limit.max) permitted = false;
      db.prepare(
        "INSERT INTO radish_auth_limits(key,started_at,count) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET started_at=excluded.started_at,count=excluded.count",
      ).run(
        limit.key,
        fresh ? row.started_at : at,
        fresh ? Math.min(row.count + 1, limit.max) : 1,
      );
    }
    return permitted;
  }
  function limited(
    req: express.Request,
    key: string,
    max = 20,
    windowMs = 15 * 60000,
  ) {
    const id = digest(
        `${key}:${req.ip ?? req.socket.remoteAddress ?? "local"}`,
      ),
      at = now().getTime();
    const row = db
      .prepare("SELECT started_at,count FROM radish_auth_limits WHERE key=?")
      .get(id) as { started_at: number; count: number } | undefined;
    if (row && at - row.started_at < windowMs && row.count >= max)
      throw new DomainError(
        429,
        "Too many attempts. Please try again later.",
        "RATE_LIMIT",
        "Wait before trying again.",
      );
    db.prepare(
      "INSERT INTO radish_auth_limits(key,started_at,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET started_at=excluded.started_at,count=?",
    ).run(
      id,
      row && at - row.started_at < windowMs ? row.started_at : at,
      row && at - row.started_at < windowMs ? row.count + 1 : 1,
    );
  }
  function inspect(token: string, kind?: AccessToken["kind"]) {
    const row = db
      .prepare("SELECT * FROM radish_access_tokens WHERE token_hash=?")
      .get(digest(token)) as AccessToken | undefined;
    if (
      !row ||
      accessLinkState(row, now().getTime()) !== "available" ||
      (kind && row.kind !== kind)
    )
      throw new DomainError(
        400,
        "This access link is invalid, expired, or already used. Ask the studio partner running this workspace for a new setup link.",
      );
    if (row.kind === "invitation") {
      const person = read().people.find((p) => p.id === row.person_id);
      if (
        !person ||
        person.active === false ||
        normalizeEmail(person.email ?? "") !== row.email
      )
        throw new DomainError(
          400,
          "This invitation no longer matches active studio access",
        );
    }
    return row;
  }
  const requireEmptyBootstrapStudio = () =>
    studioChanges.assertOwnerSetupAvailable();
  const createBootstrapToken = (options: BootstrapOptions = {}) =>
    studioChanges.createBootstrapToken(options, config.baseURL);
  async function register(
    token: string,
    kind: AccessToken["kind"],
    input: {
      password: string;
      name?: string;
      email?: string;
      studioName?: string;
      timezone?: string;
      currency?: string;
    },
  ) {
    const access = transaction(() => {
      const row = inspect(token, kind);
      if (kind === "bootstrap") requireEmptyBootstrapStudio();
      const email =
        kind === "bootstrap" ? normalizeEmail(input.email!) : row.email!;
      if (kind === "bootstrap" && row.email && row.email !== email)
        throw new DomainError(
          403,
          "This setup link is reserved for another owner email. Use the email supplied by the studio operator.",
        );
      if (db.prepare("SELECT id FROM user WHERE email=?").get(email))
        throw new DomainError(
          409,
          "An account already exists. Ask the studio operator for recovery.",
        );
      db.prepare("UPDATE radish_access_tokens SET claimed_at=? WHERE id=?").run(
        now().getTime(),
        row.id,
      );
      return { ...row, email };
    });
    let createdUserId: string | undefined;
    try {
      const person =
        kind === "invitation"
          ? read().people.find((p) => p.id === access.person_id)
          : undefined;
      const result = await trusted.run({ signup: true }, () =>
        auth.api.signUpEmail({
          body: {
            email: access.email,
            password: input.password,
            name: person?.name ?? input.name!,
          },
        }),
      );
      createdUserId = result.user.id;
      // The studio-change owner commits binding, activation, records, and audit together.
      studioChanges.activateAccount({
        accessId: access.id,
        kind,
        userId: createdUserId,
        email: access.email,
        personId: access.person_id,
        owner:
          kind === "bootstrap"
            ? {
                name: input.name!,
                studioName: input.studioName!,
                timezone: input.timezone!,
                currency: input.currency!,
              }
            : undefined,
      });
    } catch (error) {
      if (createdUserId) {
        const context = await auth.$context;
        await context.internalAdapter.deleteUser(createdUserId);
      }
      db.prepare(
        "UPDATE radish_access_tokens SET claimed_at=NULL WHERE id=? AND consumed_at IS NULL",
      ).run(access.id);
      throw error;
    }
  }
  async function recovery(email: string) {
    await ready;
    return runExclusive(() =>
      transaction(() => {
        const result = issueReset(normalizeEmail(email), false);
        if (!result)
          throw new DomainError(
            404,
            "No active bound account exists for this email",
          );
        return result;
      }),
    );
  }
  async function mailBootstrap(link: string) {
    await ready;
    const receipt = await runExclusive(() =>
      transaction(() => {
        const url = new URL(link);
        if (url.origin !== config.baseURL || url.pathname !== "/" || url.hash)
          throw new DomainError(
            400,
            "Use the existing studio owner setup link",
          );
        const token = tokenInput.parse(url.searchParams.get("setupToken")),
          access = inspect(token, "bootstrap");
        requireEmptyBootstrapStudio();
        if (!access.email)
          throw new DomainError(
            400,
            "The setup link must be reserved for an owner email",
          );
        if (!mail.configured)
          throw new DomainError(503, "Studio email is not configured");
        const existing = db
          .prepare(
            "SELECT id FROM helm_mail_outbox WHERE kind='bootstrap' AND ref_id=? AND status IN ('pending','sending','delivered')",
          )
          .get(access.id);
        if (!existing)
          mail.enqueue(
            "bootstrap",
            access.id,
            {
              to: access.email,
              subject: "Set up your Helm studio",
              text: `Your Helm studio is ready. Choose your owner password using this private setup link:\n\n${url.toString()}\n\nThis link expires at ${new Date(access.expires_at).toISOString()}. If it has expired, ask your studio operator for a new link.`,
            },
            access.expires_at,
          );
        return { emailDelivery: "queued" as const };
      }),
    );
    void mail.kick();
    return receipt;
  }
  function accountBound(personId: string) {
    return !!db
      .prepare("SELECT user_id FROM radish_auth_bindings WHERE person_id=?")
      .get(personId);
  }
  function revokeUserResets(userId: string) {
    db.prepare("DELETE FROM helm_agent_pairings WHERE user_id=?").run(userId);
    agents.revokeUser(userId);
    for (const row of db
      .prepare("SELECT id FROM helm_password_resets WHERE user_id=?")
      .all(userId) as { id: string }[])
      mail.cancel("reset", row.id);
    db.prepare("DELETE FROM helm_password_resets WHERE user_id=?").run(userId);
    db.prepare(
      "DELETE FROM verification WHERE value=? AND identifier LIKE 'reset-password:%'",
    ).run(userId);
  }
  /** Called within the domain deactivation transaction, before deleting invites. */
  function revokePersonRecovery(personId: string) {
    const binding = db
      .prepare("SELECT user_id FROM radish_auth_bindings WHERE person_id=?")
      .get(personId) as { user_id: string } | undefined;
    if (binding) revokeUserResets(binding.user_id);
    for (const row of db
      .prepare(
        "SELECT id FROM radish_access_tokens WHERE person_id=? AND kind='invitation'",
      )
      .all(personId) as { id: string }[])
      mail.cancel("invitation", row.id);
  }
  function mount(app: express.Express) {
    const json = expressJson();
    const safe =
      (
        fn: (
          req: express.Request,
          res: express.Response,
        ) => Promise<void> | void,
        serialized = true,
      ): express.RequestHandler =>
      async (req, res, next) => {
        try {
          await ready;
          if (serialized) await runExclusive(() => fn(req, res));
          else await fn(req, res);
        } catch (error) {
          if (error instanceof DomainError) {
            res.status(error.status).json(domainErrorBody(error));
            return;
          }
          if (error instanceof z.ZodError) {
            res.status(400).json({ error: friendlyMessage(error.issues) });
            return;
          }
          if (error instanceof APIError) {
            res.status(error.statusCode).json({ error: error.message });
            return;
          }
          next(error);
        }
      };
    const partner = async (req: express.Request) => {
      const who = await identity(req);
      if (!who)
        throw new DomainError(
          401,
          "Sign in to continue",
          "AUTH_REQUIRED",
          "Sign in to Helm in your browser.",
        );
      if (who.actor.role !== "Partner" || who.actor.type === "Contractor")
        throw new DomainError(403, "Only a Partner can manage studio access");
      return who;
    };
    const cookieIdentity = async (req: express.Request) => {
      if (hasAuthorization(req))
        throw new DomainError(
          403,
          "Use your signed-in account to manage agent tokens",
        );
      const who = await identity(req);
      if (!who)
        throw new DomainError(
          401,
          "Sign in to continue",
          "AUTH_REQUIRED",
          "Sign in to Helm in your browser.",
        );
      return who;
    };
    // Public device exchange never uses cookies as authority. Browser approval stays session-only.
    app.post(
      "/api/agent/pairing/start",
      json,
      safe((req, res) => {
        limited(req, "agent-pairing-start", 10, 10 * 60000);
        res.json(
          transaction(() =>
            pairing.start(agentTokenInput.parse(req.body), config.baseURL),
          ),
        );
      }),
    );
    app.post(
      "/api/agent/pairing/token",
      json,
      safe((req, res) => {
        limited(req, "agent-pairing-poll", 600, 10 * 60000);
        const { deviceCode } = z
          .object({ deviceCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
          .strict()
          .parse(req.body);
        const result = transaction(() => pairing.poll(deviceCode, read()));
        if (result.status === "slow_down") res.setHeader("Retry-After", "5");
        res.status(result.status === "slow_down" ? 429 : 200).json(result);
      }),
    );
    app.post(
      "/api/access/agent-pairing/review",
      json,
      safe(async (req, res) => {
        const who = await cookieIdentity(req);
        limited(req, "agent-pairing-review", 30, 10 * 60000);
        const { code } = pairingCodeInput.parse(req.body);
        res.json(
          transaction(() => {
            if (!actorForSession(who.session, read()))
              throw new DomainError(
                401,
                "Sign in to continue",
                "AUTH_REQUIRED",
              );
            return pairing.review(code);
          }),
        );
      }),
    );
    app.post(
      "/api/access/agent-pairing/decide",
      json,
      safe(async (req, res) => {
        const who = await cookieIdentity(req);
        limited(req, "agent-pairing-decide", 30, 10 * 60000);
        const { code, ...input } = agentTokenInput
          .extend({ code: pairingCodeInput.shape.code, approve: z.boolean() })
          .strict()
          .parse(req.body);
        res.json(
          transaction(() => {
            const state = read();
            if (!actorForSession(who.session, state))
              throw new DomainError(
                401,
                "Sign in to continue",
                "AUTH_REQUIRED",
              );
            return pairing.decide(code, who.session.user.id, state, input);
          }),
        );
      }),
    );
    app.get(
      "/api/access/agent-tokens",
      safe(async (req, res) => {
        const who = await cookieIdentity(req);
        const tokens = transaction(() => {
          const state = read();
          if (
            !actorForSession(who.session, state) ||
            !agents.boundIdentity(who.session.user.id, state)
          )
            throw new DomainError(401, "Studio access changed. Sign in again.");
          return agents.list(who.session.user.id);
        });
        res.json({ tokens });
      }),
    );
    app.post(
      "/api/access/agent-tokens",
      json,
      safe(async (req, res) => {
        const who = await cookieIdentity(req);
        limited(req, "agent-token-create", 20, 3600000);
        const input = agentTokenInput.parse(req.body);
        const receipt = transaction(() => {
          const state = read();
          if (!actorForSession(who.session, state))
            throw new DomainError(401, "Studio access changed. Sign in again.");
          return agents.create(who.session.user.id, state, input);
        });
        res.json(receipt);
      }),
    );
    app.post(
      "/api/access/agent-tokens/revoke",
      json,
      safe(async (req, res) => {
        const who = await cookieIdentity(req);
        const { id } = z
          .object({ id: z.string().min(1).max(200) })
          .strict()
          .parse(req.body);
        transaction(() => {
          const state = read();
          if (
            !actorForSession(who.session, state) ||
            !agents.boundIdentity(who.session.user.id, state)
          )
            throw new DomainError(401, "Studio access changed. Sign in again.");
          agents.revoke(who.session.user.id, id);
        });
        res.json({ ok: true });
      }),
    );
    app.post(
      "/api/auth/request-password-reset",
      json,
      safe(async (req, res) => {
        const respondAfter = performance.now() + 100 + randomInt(31);
        const { email } = z
          .object({
            email: z.string().trim().email().max(320).transform(normalizeEmail),
          })
          .strict()
          .parse(req.body);
        // A queue/storage failure must not distinguish an existing account from an
        // unknown address. No token can commit without its queued message.
        try {
          await runExclusive(() =>
            transaction(() => {
              if (permitResetRequest(req, email) && mail.configured) {
                const state = read();
                issueReset(email, true, state);
              }
            }),
          );
        } catch {}
        void mail.kick();
        // Reduce common lookup timing differences without holding the database gate
        // or waiting for the provider. This is a floor, not a constant-time claim.
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, respondAfter - performance.now())),
        );
        res.json({ ok: true });
      }, false),
    );
    app.post(
      "/api/auth/reset-password",
      json,
      safe(async (req, res) => {
        const { token, newPassword } = z
          .object({ token: z.string().min(20).max(256), newPassword: password })
          .strict()
          .parse(req.body);
        await runExclusive(() => {
          limited(req, "password-reset", 20);
          resetAccess(token);
        });
        const hashed = await hashPassword(newPassword);
        try {
          await runExclusive(() =>
            transaction(() => {
              const access = resetAccess(token);
              const updated = db
                .prepare(
                  "UPDATE account SET password=?,updatedAt=? WHERE userId=? AND providerId='credential' AND accountId=?",
                )
                .run(hashed, now().getTime(), access.userId, access.userId);
              if (updated.changes !== 1)
                throw new DomainError(
                  400,
                  "This reset link no longer matches an active account",
                );
              db.prepare("DELETE FROM session WHERE userId=?").run(
                access.userId,
              );
              revokeUserResets(access.userId);
            }),
          );
        } catch (error) {
          if (error instanceof DomainError) throw error;
          throw new DomainError(
            500,
            "The password could not be reset. Please try again.",
          );
        }
        res.json({ status: true });
      }, false),
    );
    app.post(
      "/api/auth/change-password",
      json,
      safe(async (req, res) => {
        const {
          currentPassword,
          newPassword,
          revokeOtherSessions = false,
        } = z
          .object({
            currentPassword: z.string().min(1).max(128),
            newPassword: password,
            revokeOtherSessions: z.boolean().optional(),
          })
          .strict()
          .parse(req.body);
        const original = await runExclusive(async () => {
          limited(req, "password-change", 10);
          const session = await sessionForRequest(req),
            actor = actorForSession(session);
          if (
            !session ||
            !actor ||
            !eligibleUser(session.user.email, session.user.id)
          )
            throw new DomainError(
              401,
              "Sign in to continue",
              "AUTH_REQUIRED",
              "Sign in to Helm in your browser.",
            );
          const credential = db
            .prepare(
              "SELECT id,password FROM account WHERE userId=? AND providerId='credential' AND accountId=?",
            )
            .get(session.user.id, session.user.id) as {
            id: string;
            password: string;
          };
          return { session, credential };
        });
        if (
          !(await verifyPassword({
            hash: original.credential.password,
            password: currentPassword,
          }))
        )
          throw new DomainError(400, "The current password is incorrect");
        const hashed = await hashPassword(newPassword);
        try {
          await runExclusive(() =>
            transaction(() => {
              if (
                !actorForSession(original.session) ||
                !eligibleUser(
                  original.session.user.email,
                  original.session.user.id,
                )
              )
                throw new DomainError(
                  401,
                  "Studio access changed. Sign in again.",
                );
              const updated = db
                .prepare(
                  "UPDATE account SET password=?,updatedAt=? WHERE id=? AND userId=? AND providerId='credential' AND accountId=? AND password=?",
                )
                .run(
                  hashed,
                  now().getTime(),
                  original.credential.id,
                  original.session.user.id,
                  original.session.user.id,
                  original.credential.password,
                );
              if (updated.changes !== 1)
                throw new DomainError(
                  409,
                  "Your account changed. Sign in again before changing the password.",
                );
              if (revokeOtherSessions)
                db.prepare("DELETE FROM session WHERE userId=? AND id<>?").run(
                  original.session.user.id,
                  original.session.session.id,
                );
              revokeUserResets(original.session.user.id);
            }),
          );
        } catch (error) {
          if (error instanceof DomainError) throw error;
          throw new DomainError(
            500,
            "The password could not be changed. Please try again.",
          );
        }
        res.json({ status: true });
      }, false),
    );
    app.post(
      "/api/auth/agent-token",
      json,
      safe(async (req, res) => {
        limited(req, "agent-token-signin", 10, 10 * 60000);
        const input = z
          .object({
            email: z.string().trim().email().max(320).transform(normalizeEmail),
            password: z.string().min(1).max(128),
          })
          .extend(agentTokenInput.shape)
          .strict()
          .parse(req.body);
        const user = db
          .prepare("SELECT id,email,name FROM user WHERE email=?")
          .get(input.email) as
          | { id: string; email: string; name: string }
          | undefined;
        const credential = user
          ? (db
              .prepare(
                "SELECT password FROM account WHERE userId=? AND providerId='credential' AND accountId=?",
              )
              .get(user.id, user.id) as { password: string } | undefined)
          : undefined;
        if (
          !user ||
          !credential ||
          !(await verifyPassword({
            hash: credential.password,
            password: input.password,
          }))
        )
          throw new DomainError(
            401,
            "The email or password is incorrect",
            "SIGN_IN_FAILED",
          );
        const state = read();
        if (!agents.boundIdentity(user.id, state))
          throw new DomainError(
            403,
            "Your studio access is inactive or has not been granted. Contact a studio partner to restore access.",
            "AGENT_ACCESS_INACTIVE",
          );
        const receipt = transaction(() =>
          agents.create(user.id, state, {
            name: input.name,
            scope: input.scope,
            expiresInDays: input.expiresInDays,
          }),
        );
        res.json({
          ...receipt,
          user: { id: user.id, email: user.email, name: user.name },
        });
      }, false),
    );
    app.post(
      "/api/auth/session/sign-out",
      json,
      safe(async (req, res) => {
        const who = await identity(req);
        if (who)
          db.prepare("DELETE FROM session WHERE id=?").run(
            who.session.session.id,
          );
        res.json({ status: true });
      }, false),
    );
    app.all(
      "/api/auth/*splat",
      safe(async (req, res) => {
        const path = req.path.slice("/api/auth".length),
          allowed = ["/sign-in/email", "/sign-out"];
        if (req.method !== "POST" || !allowed.includes(path)) {
          res
            .status(403)
            .json({ error: "Use the studio invitation or account controls" });
          return;
        }
        limited(req, `auth:${path}`, path === "/sign-in/email" ? 15 : 20);
        // Express resolves forwarded chains only through configured proxy peers.
        // Always replace this internal header so a caller cannot spoof auth limits.
        req.headers["x-radish-client-ip"] =
          req.ip ?? req.socket.remoteAddress ?? "127.0.0.1";
        await toNodeHandler(auth)(req, res);
      }),
    );
    app.post(
      "/api/setup/bootstrap",
      json,
      safe(async (req, res) => {
        limited(req, "bootstrap", 8);
        const body = z
          .object({
            token: tokenInput,
            name: z.string().trim().min(1).max(200),
            email: z.string().trim().email().max(320),
            password,
            studioName: z.string().trim().min(1).max(200),
            timezone: z
              .string()
              .refine(validTimezone, "Use a valid IANA timezone"),
            currency: z.string().regex(/^[A-Z]{3}$/),
          })
          .strict()
          .parse(req.body);
        await register(body.token, "bootstrap", body);
        res.json({ ok: true });
      }),
    );
    app.get(
      "/api/access/invitations/inspect",
      safe((req, res) => {
        limited(req, "inspect", 60);
        const token = tokenInput.parse(req.query.token),
          row = inspect(token, "invitation"),
          person = read().people.find((p) => p.id === row.person_id)!;
        res.json({
          valid: true,
          name: person.name,
          email: row.email,
          expiresAt: new Date(row.expires_at).toISOString(),
        });
      }),
    );
    app.post(
      "/api/access/accept-invitation",
      json,
      safe(async (req, res) => {
        limited(req, "accept-invitation", 12);
        const body = z
          .object({ token: tokenInput, password })
          .strict()
          .parse(req.body);
        const signedIn = await identity(req);
        if (
          signedIn &&
          normalizeEmail(signedIn.session.user.email) !==
            inspect(body.token, "invitation").email
        )
          throw new DomainError(
            409,
            "Sign out of the current account before accepting this invitation.",
          );
        await register(body.token, "invitation", body);
        res.json({ ok: true });
      }),
    );
    app.get(
      "/api/access/people",
      safe(async (req, res) => {
        await partner(req);
        const at = now().getTime();
        res.json({
          people: read().people.map((p) => {
            const token = db
              .prepare(
                "SELECT id,expires_at FROM radish_access_tokens WHERE person_id=? AND kind='invitation' AND consumed_at IS NULL AND claimed_at IS NULL AND expires_at>? ORDER BY expires_at DESC LIMIT 1",
              )
              .get(p.id, at) as { id: string; expires_at: number } | undefined;
            return {
              personId: p.id,
              hasAccount: accountBound(p.id),
              pendingInvitation: token
                ? {
                    id: token.id,
                    expiresAt: new Date(token.expires_at).toISOString(),
                  }
                : undefined,
            };
          }),
        });
      }),
    );
    app.post(
      "/api/access/invitations",
      json,
      safe(async (req, res) => {
        const who = await partner(req);
        limited(req, "invite", 30);
        const { personId, sendEmail = false } = z
          .object({
            personId: z.string().min(1),
            sendEmail: z.boolean().optional(),
          })
          .strict()
          .parse(req.body);
        const receipt = transaction(() => {
          const state = read(),
            actor = actorForSession(who.session, state);
          if (!actor || actor.role !== "Partner" || actor.type === "Contractor")
            throw new DomainError(403, "Studio access changed");
          const person = state.people.find((p) => p.id === personId);
          if (!person || person.active === false || !person.email)
            throw new DomainError(
              400,
              "Choose an active person with a valid email",
            );
          if (accountBound(personId))
            throw new DomainError(409, "This person already has an account");
          const email = z.string().email().parse(normalizeEmail(person.email));
          if (db.prepare("SELECT id FROM user WHERE email=?").get(email))
            throw new DomainError(
              409,
              "This email already has an account; ask the operator for recovery",
            );
          for (const row of db
            .prepare(
              "SELECT id FROM radish_access_tokens WHERE person_id=? AND kind='invitation' AND consumed_at IS NULL",
            )
            .all(personId) as { id: string }[])
            mail.cancel("invitation", row.id);
          db.prepare(
            "DELETE FROM radish_access_tokens WHERE person_id=? AND kind='invitation' AND consumed_at IS NULL",
          ).run(personId);
          const token = randomBytes(32).toString("base64url"),
            id = randomUUID(),
            expires = now().getTime() + 72 * 3600000;
          db.prepare(
            "INSERT INTO radish_access_tokens(id,token_hash,kind,person_id,email,expires_at,created_by) VALUES(?,?,?,?,?,?,?)",
          ).run(
            id,
            digest(token),
            "invitation",
            personId,
            email,
            expires,
            actor.id,
          );
          const link = `${config.baseURL}/?invite=${encodeURIComponent(token)}`;
          const queued =
            sendEmail &&
            mail.enqueue(
              "invitation",
              id,
              {
                to: email,
                subject: "Your invitation to Helm",
                text: `You have been invited to join ${state.studio.name} on Helm.${person.type === "Contractor" ? "\n\nHelm is where you find your assigned work, read shared project context, and record your time. A short guide will help you get started after you sign in." : ""}\n\nChoose your password using this link, which expires in 72 hours:\n${link}\n\nIf you were not expecting this invitation, contact your studio administrator.`,
              },
              expires,
            );
          return {
            id,
            personId,
            email,
            expiresAt: new Date(expires).toISOString(),
            link,
            emailDelivery: queued ? "queued" : "manual",
          };
        });
        res.json(receipt);
        void mail.kick();
      }),
    );
    app.get(
      "/api/access/mail-status",
      safe(async (req, res) => {
        await partner(req);
        res.json({ configured: mail.configured, counts: mail.counts() });
      }),
    );
    app.get(
      "/api/access/sessions",
      safe(async (req, res) => {
        const who = await identity(req);
        if (!who)
          throw new DomainError(
            401,
            "Sign in to continue",
            "AUTH_REQUIRED",
            "Sign in to Helm in your browser.",
          );
        const sessions = await auth.api.listSessions({
          headers: fromNodeHeaders(req.headers),
        });
        res.json({
          sessions: sessions.map((session) => ({
            id: session.id,
            createdAt: session.createdAt.toISOString(),
            expiresAt: session.expiresAt.toISOString(),
            userAgent: session.userAgent ?? "",
            ipAddress: session.ipAddress ?? "",
            current: session.id === who.session.session.id,
          })),
        });
      }),
    );
    app.post(
      "/api/access/revoke-session",
      json,
      safe(async (req, res) => {
        const who = await identity(req);
        if (!who)
          throw new DomainError(
            401,
            "Sign in to continue",
            "AUTH_REQUIRED",
            "Sign in to Helm in your browser.",
          );
        const { id } = z
          .object({ id: z.string().min(1) })
          .strict()
          .parse(req.body);
        const sessions = await auth.api.listSessions({
          headers: fromNodeHeaders(req.headers),
        });
        const session = sessions.find((s) => s.id === id);
        if (!session) throw new DomainError(404, "Session not found");
        await auth.api.revokeSession({
          headers: fromNodeHeaders(req.headers),
          body: { token: session.token },
        });
        res.json({ ok: true });
      }),
    );
    app.post(
      "/api/access/revoke-other-sessions",
      json,
      safe(async (req, res) => {
        if (!(await identity(req)))
          throw new DomainError(
            401,
            "Sign in to continue",
            "AUTH_REQUIRED",
            "Sign in to Helm in your browser.",
          );
        await auth.api.revokeOtherSessions({
          headers: fromNodeHeaders(req.headers),
        });
        res.json({ ok: true });
      }),
    );
  }
  return {
    get auth() {
      return auth;
    },
    ready,
    runExclusive,
    identity,
    sessionForRequest,
    actorForSession,
    actorForUser,
    accountBound,
    revokePersonRecovery,
    mount,
    createBootstrapToken,
    recovery,
    mailBootstrap,
    config,
    mail,
    agents,
    close: () => mail.close(),
  };
}

// This parser is only attached to custom routes. Better Auth must read its own body.
import { json as expressJson } from "express";
