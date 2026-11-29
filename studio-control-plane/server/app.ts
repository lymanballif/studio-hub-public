import { createAgentProvider, type AgentProvider } from "./agents/provider.js";
import { createPresence } from "./presence.js";
import { mountStickyNotes } from "./sticky-notes.js";
import { mountInlineChat } from "./inline-chat.js";
import { createInlineAgentBridge } from "./inline-agent-bridge.js";
import {
  createAgentRunService,
  isDelegationRequest,
  delegationRoutePermitted,
} from "./agents/service.js";
import { mountOntologyRoutes } from "./ontology/routes.js";
import { createCrmCapture } from "./crm-capture.js";
import { mountTimeImportRoutes } from "./time-import-routes.js";
import { createPush } from "./push.js";
import type webPush from "web-push";
import { operationalPerson } from "./operational-review.js";
import { mountContractorRoutes } from "./contractor-routes.js";
import { canAccessFinance } from "../shared/permissions.js";
import express from "express";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, existsSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { createStudioAuth } from "./auth.js";
import { fromNodeHeaders } from "better-auth/node";
import { mountStudioDataRoutes } from "./data-transfer.js";
import { DomainError, domainErrorBody, visibleState } from "./domain.js";
import { trustedProxyConfiguration } from "./runtime-config.js";
import { compressDelivery, staticDeliveryHeaders } from "./http-delivery.js";
import type { MailSender } from "./mail.js";
import {
  agentRoutePermitted,
  agentRequestRequiresWrite,
  hasAuthorization,
} from "./agent-auth.js";
import { agentCatalog } from "./agent-catalog.js";
import { agentExpiry } from "../shared/agent-access.js";
import { personAvatarUrl, withPortraits } from "./team-profiles.js";
import { mountPersonAvatarRoutes } from "./person-avatars.js";
import { releaseInfo } from "./releases.js";
import { createIntegrations } from "./integrations.js";
import {
  createStudioChanges,
  type StudioChangeOwner,
} from "./studio-change.js";
import { createTimeIntelligence } from "./time-intelligence.js";
import { mountBriefingWeather } from "./briefing-weather.js";
import { createBriefingGeneration } from "./briefing-generation.js";
import { createAssistant } from "./assistant.js";
import { createAssistantExecution } from "./assistant-execution.js";
import { createCrmEnrichment } from "./crm-enrichment.js";
import { createCrmAutoEnrichment } from "./crm-auto-enrichment.js";
import { createHistoryIndex } from "./history-index.js";
import { computeStateDelta } from "../shared/state-delta.js";
import type { Person } from "../shared/types.js";

export interface AppOptions {
  agentProvider?: AgentProvider;
  agentProviderEnv?: NodeJS.ProcessEnv;
  agentRunSchedule?: boolean;
  crmAutoEnrichmentSchedule?: boolean;
  crmCaptureSchedule?: boolean;
  crmCaptureFetch?: typeof fetch;
  crmCaptureEnv?: NodeJS.ProcessEnv;
  crmGrowthSchedule?: boolean;
  dbPath?: string;
  demo?: boolean;
  now?: () => Date;
  staticDir?: string;
  baseURL?: string;
  authSecret?: string;
  trustedProxies?: string[];
  mailSender?: MailSender | null;
  integrationFetch?: typeof fetch;
  integrationEnv?: NodeJS.ProcessEnv;
  integrationSchedule?: boolean;
  notificationSchedule?: boolean;
  timeIntelligenceFetch?: typeof fetch;
  timeIntelligenceEnv?: NodeJS.ProcessEnv;
  weatherFetch?: typeof fetch;
  weatherEnv?: NodeJS.ProcessEnv;
  briefingFetch?: typeof fetch;
  briefingEnv?: NodeJS.ProcessEnv;
  assistantFetch?: typeof fetch;
  assistantEnv?: NodeJS.ProcessEnv;
  crmEnrichmentFetch?: typeof fetch;
  crmEnrichmentEnv?: NodeJS.ProcessEnv;
  crmEnrichmentTimeoutMs?: number;
  pushEnv?: NodeJS.ProcessEnv;
  pushSend?: typeof webPush.sendNotification;
}
export function createApp(options: AppOptions = {}) {
  const production = process.env.NODE_ENV === "production";
  const trustedProxies = trustedProxyConfiguration(
    options.trustedProxies ?? process.env.RADISH_TRUST_PROXY,
  );
  const staticDir = resolve(options.staticDir ?? "dist");
  const demo = options.demo ?? process.env.RADISH_DEMO === "true";
  const contractorExperience = process.env.HELM_CONTRACTOR_EXPERIENCE !== "off";
  if (production && demo)
    throw new Error("Demo mode is forbidden in production");
  const now = options.now ?? (() => new Date());
  const dbPath =
    options.dbPath ??
    process.env.RADISH_DB_PATH ??
    resolve(demo ? "data/radish.sqlite" : "data/studio.sqlite");
  if (dbPath !== ":memory:")
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  // SQLite inherits the database mode for new journals. Tighten before enabling
  // WAL, and repair existing private sidecars without touching sample records.
  if (!demo && dbPath !== ":memory:")
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(dbPath + suffix)) chmodSync(dbPath + suffix, 0o600);
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY;",
  );
  let account: ReturnType<typeof createStudioAuth> | null = null;
  let integrations: ReturnType<typeof createIntegrations>;
  let studioChanges: StudioChangeOwner;
  let crmCapture: ReturnType<typeof createCrmCapture>;
  try {
    studioChanges = createStudioChanges({
      db,
      demo,
      now,
      account: () => account,
      external: () => integrations?.lookup,
      activity: () => integrations?.lookupActivity,
      capture: () => crmCapture?.lookup,
    });
  } catch (error) {
    db.close();
    throw error;
  }
  const { read, readCached, readAuthorizedSnapshot } = studioChanges;
  account = demo
    ? null
    : createStudioAuth({
        db,
        dbPath,
        read,
        studioChanges,
        now,
        baseURL: options.baseURL,
        authSecret: options.authSecret,
        production,
        mailSender: options.mailSender,
      });
  const ready = account?.ready ?? Promise.resolve();
  const presence = createPresence({
    readAuthorizedSnapshot,
    now,
    allowedOrigin: account?.config.baseURL ?? options.baseURL,
  });
  const historyIndex = createHistoryIndex(db);
  studioChanges.setRevisionListener((revision) => {
    presence.notifyWorkspaceRevision(revision);
  });
  const timeIntelligence = createTimeIntelligence({
    db,
    secret: account?.config.secret ?? null,
    now,
    fetchImpl: options.timeIntelligenceFetch,
    env: options.timeIntelligenceEnv,
  });
  const agentRuns = createAgentRunService({
    db,
    owner: studioChanges,
    account: () => account,
    demo,
    now,
    provider:
      options.agentProvider ??
      createAgentProvider({ env: options.agentProviderEnv }),
  });
  const assistant = createAssistant({
    credentials: timeIntelligence.credentials,
    validate: (req, input) => studioChanges.change(req, input, true),
    execute: createAssistantExecution(db, studioChanges),
    prepareChangeSet: studioChanges.prepareChangeSet,
    agentRuns: {
      listWorkflows: agentRuns.listWorkflows,
      listRuns: agentRuns.listRuns,
      startRun: agentRuns.startAssistantRun,
    },
    fetchImpl: options.assistantFetch,
    env: options.assistantEnv,
    now,
  });
  const crmEnrichment = createCrmEnrichment({
    db,
    secret: account?.config.secret ?? null,
    credentials: timeIntelligence.credentials,
    now,
    fetchImpl: options.crmEnrichmentFetch,
    env: options.crmEnrichmentEnv,
    timeoutMs: options.crmEnrichmentTimeoutMs,
  });
  const crmAutoEnrichment = createCrmAutoEnrichment({
    db,
    now,
    read,
    credentials: crmEnrichment.tregCredentials,
    write: studioChanges.writeCrmEnrichment,
    fetchImpl: options.crmEnrichmentFetch,
    timeoutMs: options.crmEnrichmentTimeoutMs,
  });
  studioChanges.setCrmEnrichmentRecorder(crmAutoEnrichment.recordChange);
  crmCapture = createCrmCapture({
    db,
    secret: account?.config.secret ?? options.authSecret ?? null,
    baseURL:
      account?.config.baseURL ?? options.baseURL ?? "http://127.0.0.1:5187",
    now,
    read,
    env: options.crmCaptureEnv,
    fetchImpl: options.crmCaptureFetch,
    readAuthorizedSnapshot,
    ready,
    schedule: options.crmCaptureSchedule ?? !demo,
  });
  const briefingGeneration = createBriefingGeneration({
    db,
    now,
    fetchImpl: options.briefingFetch,
    env: options.briefingEnv,
    suppressedSignals: (state, actor) =>
      push.notifications.suppressedSignals(state, actor),
  });
  // Demo studios have no stable account secret; their provider credentials last only for this process.
  integrations = createIntegrations({
    db,
    secret: account?.config.secret ?? randomBytes(48).toString("base64url"),
    baseURL:
      account?.config.baseURL ?? options.baseURL ?? "http://127.0.0.1:5187",
    now,
    read,
    fetchImpl: options.integrationFetch,
    env: options.integrationEnv,
  });
  const push = createPush({
    db,
    isFocused: presence.isFocused,
    secret: account?.config.secret ?? randomBytes(48).toString("base64url"),
    read,
    now,
    env: options.pushEnv,
    send: options.pushSend,
    exclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  studioChanges.setNotificationRecorder(push.notifications.recordChange);
  const serial =
    (handler: express.RequestHandler): express.RequestHandler =>
    (req, res, next) =>
      account
        ? account.runExclusive(() => handler(req, res, next))
        : handler(req, res, next);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustedProxies);
  let stopping = false,
    closed = false;
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Content-Security-Policy",
      "base-uri 'self'; object-src 'none'; frame-ancestors 'none'",
    );
    if (production)
      res.setHeader("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  const configuredCorsOrigins = (process.env.STUDIO_ALLOWED_ORIGINS ?? "")
    .split(/[,\s]+/)
    .filter(Boolean);
  const studioOriginAllowed = (origin: string) => {
    if (account && origin === account.config.baseURL) return true;
    if (configuredCorsOrigins.includes(origin)) return true;
    if (production) return false;
    try {
      const url = new URL(origin);
      return (
        ["tauri:", "http:", "https:"].includes(url.protocol) &&
        (["localhost", "127.0.0.1", "tauri.localhost"].includes(url.hostname) ||
          url.hostname.endsWith(".localhost"))
      );
    } catch {
      return origin === "tauri://localhost";
    }
  };
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === "string" && studioOriginAllowed(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,X-Buzz-Identity,X-Studio-Session,X-Helm-Response-Mode,X-Helm-Delegation",
      );
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      );
      if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
      }
    }
    next();
  });
  app.use(compressDelivery());
  crmCapture.mountWebhooks(app);
  app.use(["/api/tools", "/api/vault", "/vault"], (_req, res) => {
    res.setHeader("Link", '</agents/README.md>; rel="successor-version"');
    res
      .status(410)
      .json({
        error: "This integration path is deprecated. See /agents/README.md.",
        code: "ENDPOINT_DEPRECATED",
        documentation: "/agents/README.md",
        recovery: "Read /agents/README.md and reconnect with the current CLI.",
      });
  });
  app.use("/api", async (req, res, next) => {
    res.setHeader("X-Helm-Version", releaseInfo.version);
    if (stopping) {
      res
        .status(503)
        .json({ error: "The server is restarting. Try again shortly." });
      return;
    }
    try {
      await ready;
    } catch {
      res.status(503).json({ error: "Account storage is unavailable" });
      return;
    }
    const bearer = hasAuthorization(req),
      delegated = isDelegationRequest(req);
    if (
      delegated &&
      !delegationRoutePermitted(req.method, req.baseUrl + req.path)
    ) {
      res
        .status(403)
        .json({
          error:
            "Delegated credentials can use only their scoped agent-run routes.",
          code: "AGENT_DELEGATION_ROUTE_DENIED",
        });
      return;
    }
    if (
      delegated &&
      req.headers.origin !== undefined &&
      account &&
      req.headers.origin !== account.config.baseURL
    ) {
      res
        .status(403)
        .json({
          error: "Origin is not permitted",
          code: "ORIGIN_NOT_PERMITTED",
        });
      return;
    }
    const pairingExchange =
      req.method === "POST" &&
      ["/api/agent/pairing/start", "/api/agent/pairing/token"].includes(
        req.baseUrl + req.path,
      );
    if (bearer && !delegated) {
      if (!account) {
        res
          .status(401)
          .json({ error: "Agent tokens require a real studio account" });
        return;
      }
      try {
        if (
          req.headers.origin !== undefined &&
          !studioOriginAllowed(req.headers.origin)
        )
          throw new DomainError(
            403,
            "Origin is not permitted",
            "ORIGIN_NOT_PERMITTED",
            "Use an allowed Studio Hub app origin; CLI requests should omit the Origin header.",
          );
        await account.runExclusive(() => {
          const identity = account.agents.authenticate(
            req,
            read(),
            agentRequestRequiresWrite(req.method, req.baseUrl + req.path),
          );
          if (!agentRoutePermitted(req.method, req.baseUrl + req.path))
            throw new DomainError(
              403,
              "Agent tokens cannot use account or administrative routes",
              "AGENT_ROUTE_NOT_PERMITTED",
              "Use your signed-in browser for account administration.",
            );
          // Validation is intentionally free of persistent metadata changes too.
          if (
            !["/api/actions/validate", "/api/actions"].includes(
              req.baseUrl + req.path,
            ) &&
            !req.path.startsWith("/change-sets/") &&
            !req.path.startsWith("/agent-runs")
          )
            account.agents.touch(identity.record.id);
        });
      } catch (error) {
        res
          .status(error instanceof DomainError ? error.status : 401)
          .json(
            error instanceof DomainError
              ? domainErrorBody(error)
              : {
                  error: "The agent token could not be verified",
                  code: "AGENT_TOKEN_INVALID",
                },
          );
        return;
      }
    }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const origin = req.headers.origin;
      if (account) {
        if (
          ((!bearer && !pairingExchange) || origin !== undefined) &&
          (origin === undefined || !studioOriginAllowed(origin))
        ) {
          res
            .status(403)
            .json({
              error: "Origin is not permitted",
              code: "ORIGIN_NOT_PERMITTED",
              recovery:
                "Use an allowed Studio Hub app origin; CLI requests should omit the Origin header.",
            });
          return;
        }
        if (!req.is("application/json")) {
          res.status(415).json({ error: "Use an application/json request" });
          return;
        }
      } else if (origin) {
        try {
          const url = new URL(origin);
          const host = (req.headers.host ?? "").split(":")[0];
          if (
            !["http:", "https:"].includes(url.protocol) ||
            (url.hostname !== host && !studioOriginAllowed(origin))
          ) {
            res.status(403).json({ error: "Origin is not permitted" });
            return;
          }
        } catch {
          res.status(403).json({ error: "Origin is not permitted" });
          return;
        }
      }
    }
    next();
  });
  account?.mount(app);
  app.use("/api/actions", express.json({ limit: "12mb" }));
  app.use("/api/time/import", express.json({ limit: "12mb" }));
  app.use(express.json({ limit: "256kb" }));
  presence.mount(app);
  mountStickyNotes(app, { db, readAuthorizedSnapshot, now });
  const inlineChat = mountInlineChat(app, {
    db,
    read,
    readAuthorizedSnapshot,
    now,
    demo,
  });
  // In-thread @helm runs the same read tools as Ask Helm and never calls a model.
  const inlineAgentBridge = createInlineAgentBridge({
    store: inlineChat.store,
    read,
    now,
  });
  const tokenHash = (token: string) =>
    createHash("sha256").update(token).digest("hex");
  const cookieToken = (req: express.Request) => {
    const cookie = req.headers.cookie
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("radish_session="));
    return cookie?.slice("radish_session=".length) ?? "";
  };
  const getActor = async (req: express.Request): Promise<Person | null> =>
    (await readAuthorizedSnapshot(req)).actor;
  const publicPerson = (p: Person, state = readCached()) => ({
    id: p.id,
    ...operationalPerson(state, p),
    name: p.name,
    role: p.role,
    type: p.type,
    financeAccess: canAccessFinance(p),
    avatarUrl: personAvatarUrl(p),
  });
  app.get(["/api/health", "/api/ready"], (_req, res) => {
    try {
      if (
        !db.prepare("SELECT revision FROM workspace WHERE id=1").get()
      )
        throw new Error("Storage is unavailable");
      res.json({
        ok: true,
        service: "Helm",
        storage: "SQLite",
        demo,
        productionIdentityConfigured: !demo,
      });
    } catch {
      res
        .status(503)
        .json({
          ok: false,
          service: "Helm",
          error: "The workspace is not ready",
        });
    }
  });
  app.get("/api/session", async (req, res) => {
    const { state, actor, session, agent } = await readAuthorizedSnapshot(req);
    res.json({
      authenticated: !!actor,
      demo,
      contractorExperience,
      mode: demo ? "demo" : "studio",
      setupRequired: !demo && state.people.length === 0,
      recoveryMode: account?.mail.configured ? "email" : "operator",
      authenticationMethod: actor ? (agent ? "agent" : "session") : undefined,
      agent: agent
        ? {
            id: agent.record.id,
            name: agent.record.name,
            scope: agent.record.scope,
            expiresAt: agent.record.expiresAt,
            ...agentExpiry(agent.record.expiresAt, now().getTime()),
          }
        : undefined,
      user:
        agent?.user ??
        (actor && session
          ? { id: session.user.id, email: session.user.email, name: actor.name }
          : undefined),
      person: actor ? publicPerson(actor, state) : undefined,
      personas: demo
        ? state.people
            .filter((p) => p.active !== false)
            .map((p) => publicPerson(p, state))
        : [],
    });
  });
  app.post("/api/demo-login", (req, res) => {
    if (!demo) {
      res.status(403).json({ error: "Demo login is disabled in this studio." });
      return;
    }
    const input = z
      .object({ personId: z.string() })
      .strict()
      .safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "A personId is required" });
      return;
    }
    const state = readCached(),
      person = state.people.find((p) => p.id === input.data.personId);
    if (!person) {
      res.status(404).json({ error: "Demo persona not found" });
      return;
    }
    const old = cookieToken(req);
    if (old)
      db.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash(old));
    const token = randomBytes(32).toString("base64url");
    db.prepare(
      "INSERT INTO sessions (token_hash,person_id,expires_at) VALUES (?,?,?)",
    ).run(tokenHash(token), person.id, now().getTime() + 7 * 86400000);
    res.cookie("radish_session", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: production,
      path: "/",
      maxAge: 7 * 86400000,
    });
    res.json({
      authenticated: true,
      demo,
      person: publicPerson(person, state),
    });
  });
  app.post(
    "/api/logout",
    serial(async (req, res) => {
      await push.revokeRequest(req, await readAuthorizedSnapshot(req));
      if (account) {
        const response = await account.auth.api.signOut({
          headers: fromNodeHeaders(req.headers),
          asResponse: true,
        });
        for (const cookie of response.headers.getSetCookie())
          res.append("Set-Cookie", cookie);
        res.status(response.status).json({ ok: response.ok });
        return;
      }
      const token = cookieToken(req);
      if (token)
        db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
          tokenHash(token),
        );
      res.clearCookie("radish_session", {
        httpOnly: true,
        sameSite: "strict",
        path: "/",
      });
      res.json({ ok: true });
    }),
  );
  mountPersonAvatarRoutes({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  app.get(
    "/api/task-attachments/:attachmentId",
    serial(async (req, res) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) {
        res.status(401).json({ error: "Sign in to view attachments." });
        return;
      }
      const attachment = visibleState(state, actor)
        .assignments.flatMap((task) =>
          (task.comments ?? []).flatMap((comment) => comment.attachments ?? []),
        )
        .find((item) => item.id === req.params.attachmentId);
      const blob =
        attachment &&
        (db
          .prepare("SELECT body FROM task_attachment_blobs WHERE id=?")
          .get(attachment.id) as { body: Uint8Array } | undefined);
      if (!attachment || !blob) {
        res.status(404).json({ error: "Attachment not available." });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Type", attachment.type);
      res.setHeader(
        "Content-Disposition",
        `${attachment.type.startsWith("image/") ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(attachment.name).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      );
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.send(Buffer.from(blob.body));
    }),
  );
  app.get("/api/releases", async (req, res) => {
    const { actor } = await readAuthorizedSnapshot(req);
    if (!actor) {
      res.status(401).json({ error: "Sign in to view release history." });
      return;
    }
    res.json(releaseInfo);
  });
  app.get("/api/state", async (req, res) => {
    const t0 = performance.now();
    const tag = await studioChanges.stateTag(req),
      etag = tag ? `"state-${tag}"` : undefined;
    if (etag) {
      res.setHeader("ETag", etag);
      if (
        String(req.headers["if-none-match"] ?? "")
          .split(",")
          .map((value) => value.trim())
          .includes(etag)
      ) {
        res.setHeader("X-Server-Time", now().toISOString());
        res.setHeader(
          "Server-Timing",
          `etag;dur=${(performance.now() - t0).toFixed(1)}`,
        );
        res.status(304).end();
        return;
      }
    }
    const tRead = performance.now();
    const {
      state,
      actor,
      tag: snapshotTag,
    } = await studioChanges.readAuthorizedSnapshotWithTag(req);
    if (!actor) {
      res
        .status(401)
        .json({
          error: "Sign in to continue",
          code: "AUTH_REQUIRED",
          recovery: "Connect with helm login --pair or sign in to Helm.",
        });
      return;
    }
    if (snapshotTag) res.setHeader("ETag", `"state-${snapshotTag}"`);
    else res.removeHeader("ETag");
    const tProj = performance.now();
    const body = {
      ...withPortraits(visibleState(state, actor)),
      serverTime: now().toISOString(),
    };
    const tEnd = performance.now();
    res.setHeader(
      "Server-Timing",
      `read;dur=${(tProj - tRead).toFixed(1)}, project;dur=${(tEnd - tProj).toFixed(1)}, total;dur=${(tEnd - t0).toFixed(1)}`,
    );
    res.json(body);
  });
  app.get("/api/agent/schema", async (req, res) => {
    const { actor } = await readAuthorizedSnapshot(req);
    if (!actor) {
      res
        .status(401)
        .json({
          error: "Sign in to inspect agent actions",
          code: "AUTH_REQUIRED",
          recovery: "Connect with helm login --pair.",
        });
      return;
    }
    res.json(agentCatalog);
  });
  historyIndex.mount(app, readAuthorizedSnapshot);
  mountOntologyRoutes({ app, readAuthorizedSnapshot, serial });
  agentRuns.mount(app);
  mountStudioDataRoutes({
    app,
    dbPath,
    readAuthorizedSnapshot,
    now,
    runExclusive: account?.runExclusive,
  });
  mountTimeImportRoutes({
    app,
    readAuthorizedSnapshot,
    serial,
    now,
    fetchImpl: options.integrationFetch,
    commit: studioChanges.changeTimeImport,
  });
  mountContractorRoutes({ app, readAuthorizedSnapshot, serial });
  mountBriefingWeather({
    app,
    readAuthorizedSnapshot,
    demo,
    now,
    env: options.weatherEnv,
    fetchImpl: options.weatherFetch,
  });
  briefingGeneration.mount({ app, readAuthorizedSnapshot });
  assistant.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  timeIntelligence.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
    writeAuthorized: studioChanges.writeAccountSettings,
  });
  crmCapture.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  crmEnrichment.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
    writeAuthorized: studioChanges.writeAccountSettings,
  });
  crmAutoEnrichment.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
    writeAuthorized: studioChanges.writeAccountSettings,
  });
  integrations.mount({
    app,
    readAuthorizedSnapshot,
    runExclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  push.mount({
    app,
    snapshot: readAuthorizedSnapshot,
    exclusive: account
      ? (work) => account.runExclusive(work)
      : async (work) => work(),
  });
  if (options.integrationSchedule !== false) integrations.start();
  if (options.notificationSchedule ?? options.integrationSchedule !== false)
    void ready.then(() => push.notifications.start());
  // Keep validation mode on the handler, including Express's accepted URL variants.
  const actionHandler =
    (validation: boolean): express.RequestHandler =>
    async (req, res) => {
      const t0 = performance.now();
      const wantDelta =
        !validation && req.headers["x-helm-response-mode"] === "delta";
      try {
        const result = await studioChanges.change(
          req,
          req.body,
          validation,
          false,
          wantDelta,
        );
        const tEnd = performance.now();
        res.setHeader("Server-Timing", `total;dur=${(tEnd - t0).toFixed(1)}`);
        if ("state" in result) {
          const { tag, beforeVisibleState, ...rest } = result;
          if (tag) res.setHeader("ETag", `"state-${tag}"`);
          const nowIso = now().toISOString();
          const afterWithPortraits = {
            ...withPortraits(rest.state),
            serverTime: nowIso,
          };
          if (wantDelta && beforeVisibleState) {
            const delta = computeStateDelta(
              withPortraits(beforeVisibleState),
              afterWithPortraits,
              nowIso,
            );
            res.json({ receipt: rest.receipt, delta, serverTime: nowIso });
          } else {
            res.json({
              ...rest,
              serverTime: nowIso,
              state: afterWithPortraits,
            });
          }
        } else {
          res.json(result);
        }
      } catch (error) {
        if (error instanceof DomainError)
          res.status(error.status).json(domainErrorBody(error));
        else {
          console.error(
            "Helm action failed",
            error instanceof Error ? error.message : "Unknown error",
          );
          res
            .status(500)
            .json({
              error:
                "The change could not be saved. No partial changes were applied.",
            });
        }
      }
    };
  app.post("/api/actions/validate", actionHandler(true));
  app.post("/api/actions", actionHandler(false));
  app.post(
    "/api/change-sets/prepare",
    serial(async (req, res) => {
      res.json(await studioChanges.prepareChangeSet(req, req.body));
    }),
  );
  app.get(
    "/api/change-sets/:id",
    serial(async (req, res) => {
      res.json(await studioChanges.getChangeSet(req, String(req.params.id)));
    }),
  );
  app.post(
    "/api/change-sets/commit",
    serial(async (req, res) => {
      try {
        const { tag, ...result } = await studioChanges.commitChangeSet(
          req,
          req.body,
        );
        if (tag) res.setHeader("ETag", `"state-${tag}"`);
        res.json({
          ...result,
          serverTime: now().toISOString(),
          state: {
            ...withPortraits(result.state),
            serverTime: now().toISOString(),
          },
        });
      } catch (error) {
        if (error instanceof DomainError)
          res.status(error.status).json(domainErrorBody(error));
        else {
          console.error(
            "Helm coordinated change failed",
            error instanceof Error ? error.message : "Unknown error",
          );
          res
            .status(500)
            .json({
              error:
                "The coordinated change could not be saved. No partial changes were applied.",
            });
        }
      }
    }),
  );
  let agentTickInFlight = false;
  const drainAgentRuns = async () => {
    if (stopping || closed || agentTickInFlight) return;
    agentTickInFlight = true;
    try {
      await ready;
      if (!stopping && !closed) await agentRuns.tick({ limit: 5 });
    } catch {
      console.error(
        "Agent runs deferred; durable status and queued work retained.",
      );
    } finally {
      agentTickInFlight = false;
    }
  };
  const agentRunTimer =
    (options.agentRunSchedule ?? !demo)
      ? setInterval(() => {
          void drainAgentRuns();
        }, 5000)
      : undefined;
  agentRunTimer?.unref();
  if (options.agentRunSchedule ?? !demo) void drainAgentRuns();
  const growthTimer =
    options.crmGrowthSchedule === false
      ? undefined
      : setInterval(() => {
          if (!stopping && !closed)
            void ready
              .then(() =>
                !stopping && !closed ? studioChanges.runGrowthPlaybooks() : 0,
              )
              .catch(() => {
                console.error(
                  "Scheduled CRM review failed; pending jobs retained",
                );
              });
        }, 60_000);
  growthTimer?.unref();
  const enrichmentTimer =
    (options.crmAutoEnrichmentSchedule ?? !demo)
      ? setInterval(() => {
          if (!stopping && !closed)
            void ready
              .then(() => (!stopping && !closed ? crmAutoEnrichment.run() : 0))
              .catch(() => {
                console.error(
                  "Automatic CRM enrichment deferred; saved job status retained",
                );
              });
        }, 5_000)
      : undefined;
  enrichmentTimer?.unref();
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });
  if (existsSync(resolve(staticDir, "index.html"))) {
    app.use(
      express.static(staticDir, {
        dotfiles: "deny",
        etag: false,
        lastModified: false,
        setHeaders: staticDeliveryHeaders(staticDir),
      }),
    );
    app.get("/{*path}", (req, res) => {
      if (req.path.startsWith("/assets/")) {
        res.status(404).end();
        return;
      }
      res.sendFile(resolve(staticDir, "index.html"));
    });
  }
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(error instanceof DomainError ? error.status : 400)
        .json(
          error instanceof DomainError
            ? domainErrorBody(error)
            : {
                error:
                  error instanceof SyntaxError
                    ? "Invalid JSON request"
                    : "Request could not be read",
              },
        );
    },
  );
  return {
    app,
    db,
    ready,
    account,
    read,
    studioChanges,
    historyIndex,
    integrations,
    timeIntelligence,
    assistant,
    crmEnrichment,
    crmAutoEnrichment,
    crmCapture,
    push,
    briefingGeneration,
    getActor,
    readAuthorizedSnapshot,
    agentRuns,
    presence,
    inlineChat,
    inlineAgentBridge,
    beginShutdown: () => {
      stopping = true;
      presence.close();
      inlineAgentBridge.close();
      inlineChat.close();
      clearInterval(agentRunTimer);
      agentRuns.close();
      clearInterval(growthTimer);
      clearInterval(enrichmentTimer);
      crmAutoEnrichment.close();
      crmCapture.close();
      crmEnrichment.close();
      push.notifications.close();
      integrations.stop();
      briefingGeneration.close();
      assistant.close();
    },
    close: () => {
      if (!closed) {
        closed = true;
        presence.close();
        inlineAgentBridge.close();
        inlineChat.close();
        clearInterval(agentRunTimer);
        agentRuns.close();
        clearInterval(growthTimer);
        clearInterval(enrichmentTimer);
        crmAutoEnrichment.close();
        crmCapture.close();
        crmEnrichment.close();
        push.notifications.close();
        briefingGeneration.close();
        assistant.close();
        timeIntelligence.close();
        integrations.stop();
        account?.close();
        db.close();
      }
    },
  };
}
