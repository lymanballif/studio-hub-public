import { createHash, randomUUID } from "node:crypto";
import {
  autoEnrichmentSettlement,
  autoEnrichmentTransition,
  canRetryAutoEnrichment,
} from "../shared/crm-auto-state.js";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import type { Contact } from "../shared/crm.js";
import { publicResearchUrl } from "../shared/crm-enrichment.js";
import { canonicalCrmId, crmAliasIds } from "../shared/crm-records.js";
import type {
  CrmAutoEnrichmentProfile,
  CrmAutoEnrichmentProfileStatus,
  CrmAutoEnrichmentSettings,
  CrmAutoEnrichmentStatus,
} from "../shared/crm-auto-enrichment.js";
import { hasAuthorization } from "./agent-auth.js";
import { applyAction, DomainError, visibleState } from "./domain.js";
import { canAccessFinance } from "../shared/permissions.js";

type Gate = <T>(work: () => T | Promise<T>) => Promise<T>;
type Snapshot = { state: StudioState; actor: Person | null };
type Credentials = { token: string; generation: string };
type Job = {
  id: string;
  contact_id: string;
  identity_hash: string;
  generation: string;
  status: CrmAutoEnrichmentProfileStatus;
  profile: string;
  attempts: number;
  run_key: string | null;
};
class ProviderError extends Error {
  constructor(
    message: string,
    readonly cooldownMs: number,
    readonly confirmedCost: number | null = null,
    readonly retryableBudgetLimit = false,
    readonly callId: string | null = null,
    readonly servedBy: string | null = null,
  ) {
    super(message);
  }
}
type Options = {
  db: DatabaseSync;
  now: () => Date;
  read: () => StudioState;
  credentials: () => Credentials | null;
  write: <T>(
    ownerId: string,
    work: (state: StudioState, actor: Person) => T,
  ) => Promise<T>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const DEFAULT_DAILY = 1_000_000;
const DEFAULT_MONTHLY = 5_000_000;
const MAX_CONTACT = 20_000;
const FIRST_CALL_CAP = 10_000;
const DEFAULT_TIMEOUT_MS = 135_000;
const idSchema = z.string().trim().min(1).max(200);
const configSchema = z
  .object({
    enabled: z.boolean(),
    dailyBudgetUsd: z.number().min(0.01).max(1),
    rolling30DayBudgetUsd: z.number().min(0.01).max(5),
  })
  .strict();
const configPatchSchema = z
  .object({
    enabled: z.boolean(),
    dailyBudgetUsd: z.number().min(0.01).max(1).optional(),
    rolling30DayBudgetUsd: z.number().min(0.01).max(5).optional(),
  })
  .strict();
const emptyProfile = (
  contactId: string,
  status: CrmAutoEnrichmentProfileStatus,
  reason: string | null = null,
): CrmAutoEnrichmentProfile => ({
  contactId,
  status,
  checkedAt: null,
  provider: null,
  servedBy: null,
  callId: null,
  fullName: null,
  title: null,
  company: null,
  companyDomain: null,
  linkedinUrl: null,
  location: null,
  appliedFields: [],
  reason,
  retryAvailable: canRetryAutoEnrichment(status),
});
const json = (value: unknown) => JSON.stringify(value);
const hash = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : json(value))
    .digest("hex");
const norm = (value: unknown) =>
  typeof value === "string"
    ? value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()
    : "";
const host = (value: string | undefined) => {
  if (!value) return null;
  const safe = publicResearchUrl(value);
  return safe
    ? new URL(safe).hostname.toLowerCase().replace(/^www\./, "")
    : null;
};
const groupedContact = (state: StudioState, id: string) =>
  canonicalCrmId(state, "contact", id) !== id;
const GROUPED_REASON =
  "This contact is grouped with another record. Research the canonical contact instead.";
const retryable = canRetryAutoEnrichment;
const consumerDomains = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "fastmail.com",
  "hey.com",
  "msn.com",
  "comcast.net",
  "att.net",
  "verizon.net",
]);
const roleLocal =
  /^(?:info|hello|contact|support|sales|office|admin|team|hr|careers|billing|press|media|legal|no-?reply|noreply|webmaster|service|customerservice|marketing|jobs|accounts|reception|mail)$/i;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const fail = (message: string, status = 400): never => {
  throw new DomainError(status, message);
};
const managed = (actor: Person) =>
  actor.active !== false &&
  actor.type === "Employee" &&
  ["Partner", "Operations"].includes(actor.role);
const owner = (actor: Person) =>
  actor.active !== false &&
  actor.type === "Employee" &&
  actor.role === "Partner" &&
  canAccessFinance(actor);
function safeLinkedIn(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.toLowerCase();
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      !["linkedin.com", "www.linkedin.com"].includes(hostname) ||
      parsed.username ||
      parsed.password ||
      !/^\/(?:in|company)\/[A-Za-z0-9_%.-]+\/?$/.test(parsed.pathname)
    )
      return null;
    parsed.protocol = "https:";
    parsed.port = "";
    parsed.hash = "";
    parsed.search = "";
    return parsed.href;
  } catch {
    return null;
  }
}
function publicEmail(
  value: unknown,
  expectedDomain: string | null,
): string | null {
  if (typeof value !== "string" || !emailPattern.test(value)) return null;
  const email = value.trim().toLowerCase(),
    [local, domain] = email.split("@");
  if (
    !local ||
    !domain ||
    roleLocal.test(local) ||
    consumerDomains.has(domain) ||
    (expectedDomain && domain !== expectedDomain)
  )
    return null;
  return email;
}

/** Low-cost, provider-only enrichment. Jobs, budget reservations and profiles live outside studio data. */
export function createCrmAutoEnrichment(options: Options) {
  const { db, now, read, credentials, write } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  // Profile lookup and optional email verification can each spend up to 60s in Treg routing.
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  db.exec(`CREATE TABLE IF NOT EXISTS helm_crm_auto_settings(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL,owner_id TEXT,daily_budget_micro INTEGER NOT NULL,rolling_budget_micro INTEGER NOT NULL,settings_generation TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_crm_auto_jobs(id TEXT PRIMARY KEY,contact_id TEXT NOT NULL,identity_hash TEXT NOT NULL,generation TEXT NOT NULL,status TEXT NOT NULL,profile TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,run_key TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(contact_id,identity_hash,generation));
    CREATE TABLE IF NOT EXISTS helm_crm_auto_budget(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,created_at TEXT NOT NULL,amount_micro INTEGER NOT NULL,status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_crm_auto_circuit(generation TEXT PRIMARY KEY,blocked_until TEXT NOT NULL,reason TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS helm_crm_auto_jobs_status_idx ON helm_crm_auto_jobs(status,created_at);
    CREATE INDEX IF NOT EXISTS helm_crm_auto_budget_date_idx ON helm_crm_auto_budget(created_at,status);`);
  if (
    !(
      db.prepare("PRAGMA table_info(helm_crm_auto_settings)").all() as {
        name: string;
      }[]
    ).some((row) => row.name === "settings_generation")
  )
    db.exec(
      "ALTER TABLE helm_crm_auto_settings ADD COLUMN settings_generation TEXT NOT NULL DEFAULT 'legacy'",
    );
  // Any request interrupted by a process restart may have reached Treg. Never issue it again automatically.
  const interrupted = db
    .prepare(
      "SELECT id,contact_id,profile FROM helm_crm_auto_jobs WHERE status='running'",
    )
    .all() as { id: string; contact_id: string; profile: string }[];
  for (const row of interrupted) {
    const profile = parseProfile(row.profile, row.contact_id);
    profile.status = autoEnrichmentTransition("running", "interrupt")!;
    profile.reason =
      "The provider result was interrupted; its charge is being retained to avoid a duplicate request.";
    profile.retryAvailable = false;
    db.prepare(
      "UPDATE helm_crm_auto_jobs SET status=?,profile=?,updated_at=? WHERE id=?",
    ).run(profile.status, json(profile), now().toISOString(), row.id);
    db.prepare(
      "UPDATE helm_crm_auto_budget SET status='uncertain' WHERE job_id=? AND status='reserved'",
    ).run(row.id);
  }
  let closed = false,
    running = false,
    active: AbortController | null = null;

  function settings(): CrmAutoEnrichmentSettings {
    const row = db
      .prepare(
        "SELECT enabled,owner_id,daily_budget_micro,rolling_budget_micro FROM helm_crm_auto_settings WHERE id=1",
      )
      .get() as
      | {
          enabled: number;
          owner_id: string | null;
          daily_budget_micro: number;
          rolling_budget_micro: number;
        }
      | undefined;
    return row
      ? {
          enabled: !!row.enabled,
          ownerId: row.owner_id,
          dailyBudgetUsd: row.daily_budget_micro / 1_000_000,
          rolling30DayBudgetUsd: row.rolling_budget_micro / 1_000_000,
        }
      : {
          enabled: false,
          ownerId: null,
          dailyBudgetUsd: 1,
          rolling30DayBudgetUsd: 5,
        };
  }
  const settingsGeneration = () =>
    (
      db
        .prepare(
          "SELECT settings_generation FROM helm_crm_auto_settings WHERE id=1",
        )
        .get() as { settings_generation: string } | undefined
    )?.settings_generation ?? "none";
  function usedSince(since: number): number {
    const row = db
      .prepare(
        "SELECT COALESCE(SUM(amount_micro),0) AS total FROM helm_crm_auto_budget WHERE status IN ('reserved','uncertain','settled') AND created_at>=?",
      )
      .get(new Date(since).toISOString()) as { total: number };
    return Number(row.total ?? 0);
  }
  function status(): CrmAutoEnrichmentStatus {
    const configured = settings(),
      at = now().getTime(),
      connection = credentials();
    const state = read();
    const latest = db
      .prepare(
        "SELECT contact_id,status FROM helm_crm_auto_jobs j WHERE rowid=(SELECT j2.rowid FROM helm_crm_auto_jobs j2 WHERE j2.contact_id=j.contact_id ORDER BY j2.created_at DESC,j2.rowid DESC LIMIT 1)",
      )
      .all() as {
      contact_id: string;
      status: CrmAutoEnrichmentProfileStatus;
    }[];
    const visible = latest.filter(
      (job) => !groupedContact(state, job.contact_id),
    );
    const counts = {
      pending: visible.filter((job) => job.status === "queued").length,
      running: visible.filter((job) => job.status === "running").length,
      failed: visible.filter((job) =>
        [
          "ambiguous",
          "not-found",
          "needs-identity",
          "error",
          "budget-limited",
          "pending-cost",
        ].includes(job.status),
      ).length,
    };
    const circuit = connection
      ? (db
          .prepare(
            "SELECT blocked_until,reason FROM helm_crm_auto_circuit WHERE generation=?",
          )
          .get(connection.generation) as
          | { blocked_until: string; reason: string }
          | undefined)
      : undefined;
    const activeCircuit =
      circuit && Date.parse(circuit.blocked_until) > at ? circuit : undefined;
    return {
      ...configured,
      connected: !!connection,
      dailyUsedUsd: usedSince(at - 86_400_000) / 1_000_000,
      rolling30DayUsedUsd: usedSince(at - 30 * 86_400_000) / 1_000_000,
      pausedUntil: activeCircuit?.blocked_until ?? null,
      pauseReason: activeCircuit?.reason ?? null,
      pending: Number(counts.pending ?? 0),
      running: Number(counts.running ?? 0),
      failed: Number(counts.failed ?? 0),
    };
  }
  function circuit(
    generation: string,
  ): { blockedUntil: string; reason: string } | null {
    const row = db
      .prepare(
        "SELECT blocked_until,reason FROM helm_crm_auto_circuit WHERE generation=?",
      )
      .get(generation) as { blocked_until: string; reason: string } | undefined;
    return row && Date.parse(row.blocked_until) > now().getTime()
      ? { blockedUntil: row.blocked_until, reason: row.reason }
      : null;
  }
  function tripCircuit(generation: string, reason: string, duration: number) {
    const until = new Date(now().getTime() + duration).toISOString();
    db.prepare(
      "INSERT INTO helm_crm_auto_circuit(generation,blocked_until,reason) VALUES(?,?,?) ON CONFLICT(generation) DO UPDATE SET blocked_until=excluded.blocked_until,reason=excluded.reason",
    ).run(generation, until, reason);
  }
  function parseProfile(
    value: string,
    contactId: string,
  ): CrmAutoEnrichmentProfile {
    try {
      const parsed = JSON.parse(value);
      if (
        parsed &&
        parsed.contactId === contactId &&
        typeof parsed.status === "string"
      )
        return parsed as CrmAutoEnrichmentProfile;
    } catch {
      /* recover below */
    }
    return emptyProfile(
      contactId,
      "error",
      "The saved enrichment profile could not be read.",
    );
  }
  function latestJob(contactId: string): Job | undefined {
    return db
      .prepare(
        "SELECT id,contact_id,identity_hash,generation,status,profile,attempts,run_key FROM helm_crm_auto_jobs WHERE contact_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1",
      )
      .get(contactId) as Job | undefined;
  }
  function identity(contact: Contact, state: StudioState) {
    const currentLinks = contact.affiliations.filter(
      (link) => link.status === "Current",
    );
    const affiliation = currentLinks.length === 1 ? currentLinks[0] : undefined;
    const organization = affiliation
      ? state.organizations.find((row) => row.id === affiliation.organizationId)
      : undefined;
    const name = contact.name.trim();
    const candidateEmails = [
      ...contact.emails,
      ...(affiliation?.emails ?? []),
    ].filter(
      (value) =>
        emailPattern.test(value) &&
        !consumerDomains.has(value.toLowerCase().split("@")[1]!) &&
        !roleLocal.test(value.toLowerCase().split("@")[0]!),
    );
    const candidateEmailDomains = [
      ...new Set(
        candidateEmails.map((value) => value.toLowerCase().split("@")[1]!),
      ),
    ];
    const domain =
      host(organization?.website) ??
      (candidateEmailDomains.length === 1 ? candidateEmailDomains[0]! : null);
    const email =
      candidateEmailDomains.length === 1 && candidateEmailDomains[0] === domain
        ? (candidateEmails[0]?.trim().toLowerCase() ?? null)
        : null;
    const company = organization?.name?.trim() || null;
    return { name, domain, email, company, affiliation, organization };
  }
  function enqueue(
    contact: Contact,
    state: StudioState,
    at = now().toISOString(),
  ): CrmAutoEnrichmentProfile {
    if (groupedContact(state, contact.id)) {
      const previous = latestJob(contact.id);
      return {
        ...(previous
          ? parseProfile(previous.profile, contact.id)
          : emptyProfile(contact.id, "error")),
        reason: GROUPED_REASON,
        retryAvailable: false,
      };
    }
    const input = identity(contact, state),
      fingerprint = hash([
        norm(input.name),
        input.domain,
        norm(input.email),
        norm(input.company),
      ]),
      config = credentials();
    const prior = db
      .prepare(
        "SELECT id,profile FROM helm_crm_auto_jobs WHERE contact_id=? AND identity_hash=? AND generation=?",
      )
      .get(contact.id, fingerprint, config?.generation ?? "unconfigured") as
      | { id: string; profile: string }
      | undefined;
    if (prior) return parseProfile(prior.profile, contact.id);
    const enough =
      !!input.name &&
      input.name.trim().split(/\s+/).length >= 2 &&
      (!!input.domain || !!input.email);
    const initialStatus: CrmAutoEnrichmentProfileStatus =
      config && enough ? "queued" : "needs-identity";
    const profile = emptyProfile(
      contact.id,
      initialStatus,
      initialStatus === "needs-identity"
        ? !input.name || input.name.split(/\s+/).length < 2
          ? "Add the person’s full name."
          : "Add a current company website or non-consumer work email to identify the right person."
        : null,
    );
    const jobId = randomUUID();
    db.prepare(
      "INSERT INTO helm_crm_auto_jobs(id,contact_id,identity_hash,generation,status,profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      jobId,
      contact.id,
      fingerprint,
      config?.generation ?? "unconfigured",
      initialStatus,
      json(profile),
      at,
      at,
    );
    return profile;
  }
  function recordChange(
    state: StudioState,
    before: string,
    actorId: string,
  ): void {
    const configured = settings();
    if (!configured.enabled || !configured.ownerId || !credentials()) return;
    let previous: StudioState;
    try {
      previous = JSON.parse(before) as StudioState;
    } catch {
      return;
    }
    const oldIds = new Set(
      (previous.contacts ?? []).map((contact) => contact.id),
    );
    const people = (state.contacts ?? []).filter(
      (contact) => !groupedContact(state, contact.id),
    );
    for (const contact of people) {
      if (oldIds.has(contact.id)) continue;
      enqueue(contact, state);
    }
    // A user can complete identity after an earlier no-identity state. Requeue once the fingerprint changes.
    for (const contact of people) {
      if (!oldIds.has(contact.id)) continue;
      const old = previous.contacts?.find((row) => row.id === contact.id);
      if (!old) continue;
      const oldFp = hash([
        norm(old.name),
        identity(old, previous).domain,
        norm(identity(old, previous).email),
        norm(identity(old, previous).company),
      ]);
      const newIdentity = identity(contact, state),
        newFp = hash([
          norm(contact.name),
          newIdentity.domain,
          norm(newIdentity.email),
          norm(newIdentity.company),
        ]);
      if (oldFp === newFp) continue;
      const latest = latestJob(contact.id);
      if (latest?.status !== "needs-identity") continue;
      enqueue(contact, state);
    }
    void actorId;
  }
  function configure(
    actorId: string,
    patch: unknown,
  ): CrmAutoEnrichmentSettings {
    const parsed = configSchema.parse(patch);
    const at = now().toISOString();
    db.prepare(
      "INSERT INTO helm_crm_auto_settings(id,enabled,owner_id,daily_budget_micro,rolling_budget_micro,settings_generation,updated_at) VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,owner_id=excluded.owner_id,daily_budget_micro=excluded.daily_budget_micro,rolling_budget_micro=excluded.rolling_budget_micro,settings_generation=excluded.settings_generation,updated_at=excluded.updated_at",
    ).run(
      Number(parsed.enabled),
      actorId,
      Math.round(parsed.dailyBudgetUsd * 1_000_000),
      Math.round(parsed.rolling30DayBudgetUsd * 1_000_000),
      randomUUID(),
      at,
    );
    if (!parsed.enabled) {
      const interrupted = autoEnrichmentTransition("running", "interrupt")!;
      db.prepare(
        "UPDATE helm_crm_auto_jobs SET status=?,profile=json_set(profile,'$.status',?,'$.reason','Automatic research was paused before its provider result was confirmed.','$.retryAvailable',false),updated_at=? WHERE status='running'",
      ).run(interrupted, interrupted, at);
      for (const controller of controllers)
        controller.abort(new Error("Automatic research was paused."));
    }
    return settings();
  }
  const controllers = new Set<AbortController>();
  function completeBeforeDispatch(
    job: Job,
    profile: CrmAutoEnrichmentProfile,
    at = now().toISOString(),
  ): void {
    if (profile.status === "queued" || profile.status === "running")
      throw new Error("A completed enrichment profile needs an outcome");
    const completed = autoEnrichmentTransition(job.status, {
      type: "complete",
      result: profile.status,
    });
    if (!completed)
      throw new Error("Cannot complete an unclaimed enrichment job");
    profile.status = completed;
    db.prepare(
      "UPDATE helm_crm_auto_jobs SET status=?,profile=?,updated_at=? WHERE id=?",
    ).run(completed, json(profile), at, job.id);
  }
  function retireGroupedJob(job: Job): void {
    const saved = parseProfile(job.profile, job.contact_id);
    saved.status = "error";
    saved.reason = GROUPED_REASON;
    saved.retryAvailable = false;
    // Keep the retained profile, original job identity, attempts, and every charge.
    completeBeforeDispatch(job, saved);
  }
  function reserve(job: Job, at: Date): number | null {
    const state = read();
    if (groupedContact(state, job.contact_id)) return null;
    const identityIds = crmAliasIds(state, "contact", job.contact_id);
    const conf = settings(),
      perDay = Math.round(conf.dailyBudgetUsd * 1_000_000),
      perMonth = Math.round(conf.rolling30DayBudgetUsd * 1_000_000);
    db.exec("BEGIN IMMEDIATE");
    try {
      const usedContact = db
        .prepare(
          "SELECT COALESCE(SUM(b.amount_micro),0) AS total FROM helm_crm_auto_budget b JOIN helm_crm_auto_jobs j ON j.id=b.job_id WHERE j.contact_id IN (SELECT value FROM json_each(?)) AND b.status IN ('reserved','uncertain','settled')",
        )
        .get(json(identityIds)) as { total: number };
      const amount = Math.max(0, MAX_CONTACT - Number(usedContact.total));
      const remainingDaily = perDay - usedSince(at.getTime() - 86_400_000),
        remainingMonthly = perMonth - usedSince(at.getTime() - 30 * 86_400_000);
      if (
        amount < 1000 ||
        remainingDaily < amount ||
        remainingMonthly < amount
      ) {
        db.exec("ROLLBACK");
        return null;
      }
      const id = randomUUID();
      db.prepare(
        "INSERT INTO helm_crm_auto_budget(id,job_id,created_at,amount_micro,status) VALUES(?,?,?,?, 'reserved')",
      ).run(id, job.id, at.toISOString(), amount);
      db.exec("COMMIT");
      return amount;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }
  function chargedMicro(
    response: globalThis.Response,
    body: any,
  ): number | null {
    const header = response.headers.get("x-treg-cost-micro");
    if (header && /^\d+$/.test(header)) return Number(header);
    const valid = (raw: unknown): number | null =>
      typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
        ? raw
        : null;
    if (!response.ok) {
      // Treg-owned refusal envelopes are marked; their detail is trusted, while a
      // provider's arbitrary non-2xx body is not accounting data.
      if (response.headers.get("x-treg-error") === "1")
        return valid(body?.detail?.charged_micro);
      return null;
    }
    return valid(body?._treg?.charged_micro) ?? valid(body?.charged_micro);
  }
  function retryAfterMs(
    response: globalThis.Response,
    body: any,
    fallback: number,
  ): number {
    const value = response.headers.get("retry-after");
    const seconds = value === null ? NaN : Number(value);
    let requested =
      Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000
        : value
          ? Date.parse(value) - now().getTime()
          : NaN;
    if (
      !Number.isFinite(requested) &&
      response.headers.get("x-treg-error") === "1"
    ) {
      const bodySeconds = body?.detail?.retry_after_s ?? body?.retry_after_s;
      if (
        typeof bodySeconds === "number" &&
        Number.isFinite(bodySeconds) &&
        bodySeconds >= 0
      )
        requested = bodySeconds * 1000;
    }
    if (
      !Number.isFinite(requested) &&
      response.status === 429 &&
      response.headers.get("x-treg-error") === "1"
    ) {
      const detail = body?.detail;
      const code = String(detail?.error ?? detail?.code ?? "").toLowerCase();
      const message =
        typeof detail === "string"
          ? detail.toLowerCase()
          : String(detail?.message ?? "").toLowerCase();
      if (
        [
          "daily_cap_reached",
          "platform_daily_cap_reached",
          "trial_allowance_reached",
        ].includes(code) ||
        message.includes("daily usage limit reached")
      ) {
        const midnight = new Date(now());
        midnight.setUTCHours(24, 0, 0, 0);
        requested = midnight.getTime() - now().getTime();
      }
    }
    return Number.isFinite(requested)
      ? Math.max(1000, Math.min(24 * 60 * 60_000, requested))
      : fallback;
  }
  async function bounded(response: globalThis.Response): Promise<any> {
    const length = Number(response.headers.get("content-length"));
    if (length > 256_000) {
      void response.body?.cancel();
      throw new Error("Treg returned too much data.");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Treg returned an unreadable response.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.length;
        if (size > 256_000) throw new Error("Treg returned too much data.");
        chunks.push(next.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } finally {
      void reader.cancel().catch(() => {});
    }
  }
  async function tregCall(
    token: string,
    endpoint: string,
    payload: unknown,
    signal: AbortSignal,
    cap: number,
    idempotencyKey: string,
  ): Promise<{
    body: any;
    cost: number | null;
    callId: string | null;
    servedBy: string | null;
    pending: boolean;
  }> {
    if (!Number.isInteger(cap) || cap <= 0)
      throw new Error("The reserved provider cap is too small.");
    let response: globalThis.Response;
    try {
      response = await fetchImpl(`https://treg.to/call/${endpoint}`, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "X-Treg-Token": token,
          "X-Treg-Route-Max-Cost": (cap / 1_000_000).toFixed(6),
          "Idempotency-Key": idempotencyKey,
          ...(endpoint === "treg.people.email.find"
            ? { "X-Treg-Route-Verify": "true" }
            : {}),
          "Content-Type": "application/json",
        },
        body: json(payload),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ProviderError(
        "Treg research is temporarily unavailable.",
        60_000,
      );
    }
    const body = await bounded(response).catch((error) => {
      if (!response.ok) return { _readError: true };
      throw error;
    });
    const cost = chargedMicro(response, body);
    if (!response.ok) {
      const callId = response.headers.get("x-treg-call-id"),
        servedBy = response.headers.get("x-treg-served-by");
      if ([401, 403].includes(response.status))
        throw new ProviderError(
          "Treg rejected its connection.",
          900_000,
          cost,
          false,
          callId,
          servedBy,
        );
      if (response.status === 402)
        throw new ProviderError(
          "Treg credits are unavailable.",
          retryAfterMs(response, body, 900_000),
          cost,
          cost === 0,
          callId,
          servedBy,
        );
      if (response.status === 429)
        throw new ProviderError(
          "Treg is busy. Try again later.",
          retryAfterMs(response, body, 60_000),
          cost,
          cost === 0,
          callId,
          servedBy,
        );
      throw new ProviderError(
        "Treg research is unavailable.",
        retryAfterMs(response, body, 60_000),
        cost,
        false,
        callId,
        servedBy,
      );
    }
    return {
      body,
      cost,
      callId:
        response.headers.get("x-treg-call-id") ??
        (typeof body?._treg?.call_id === "string" ? body._treg.call_id : null),
      servedBy:
        response.headers.get("x-treg-served-by") ??
        (typeof body?._treg?.served_by === "string"
          ? body._treg.served_by
          : null),
      pending: response.status === 202 || body?._treg?.pending === true,
    };
  }
  function outputOf(body: any): any {
    return body?.output && typeof body.output === "object" ? body.output : body;
  }
  function findVerifiedEmail(
    body: any,
    domain: string,
    name: string,
  ): string | null {
    const record = outputOf(body),
      meta = body?._treg ?? record?._treg ?? {};
    const verdict = meta.verification;
    const verified =
      record?.verified === true ||
      (verdict?.verdict === "valid" && verdict?.checked === true) ||
      (verdict?.status === "valid" && verdict?.checked === true);
    const address = publicEmail(record?.email ?? record?.work_email, domain);
    const verdictName =
      typeof verdict?.verdict === "string"
        ? verdict.verdict.toLowerCase().replace(/[- ]/g, "_")
        : "";
    const catchAll =
      record?.catch_all === true ||
      verdict?.catch_all === true ||
      verdict?.is_catch_all === true ||
      ["catch_all", "catchall"].includes(verdictName);
    const [expectedFirst, ...expectedRest] = name.trim().split(/\s+/),
      expectedLast = expectedRest.at(-1) ?? "";
    const nameMatch =
      (!record?.full_name || norm(record.full_name) === norm(name)) &&
      (!record?.first_name ||
        norm(record.first_name) === norm(expectedFirst)) &&
      (!record?.last_name || norm(record.last_name) === norm(expectedLast));
    const domainMatch =
      !record?.domain ||
      norm(String(record.domain).replace(/^@/, "")) === domain;
    return verified && !catchAll && nameMatch && domainMatch ? address : null;
  }
  async function process(job: Job): Promise<void> {
    const conf = settings(),
      config = credentials();
    if (!conf.enabled || !conf.ownerId || !config) {
      const released = autoEnrichmentTransition(job.status, "release")!;
      db.prepare(
        "UPDATE helm_crm_auto_jobs SET status=?,updated_at=? WHERE id=? AND status='running'",
      ).run(released, now().toISOString(), job.id);
      return;
    }
    if (config.generation !== job.generation) {
      const p = emptyProfile(
        job.contact_id,
        "error",
        "The Treg connection changed. Retry this contact to use the current connection.",
      );
      completeBeforeDispatch(job, p);
      return;
    }
    const currentState = read(),
      contact = (currentState.contacts ?? []).find(
        (row) => row.id === job.contact_id,
      );
    if (groupedContact(currentState, job.contact_id)) {
      retireGroupedJob(job);
      return;
    }
    if (!contact) {
      const p = emptyProfile(
        job.contact_id,
        "not-found",
        "The contact was removed before research began.",
      );
      completeBeforeDispatch(job, p);
      return;
    }
    const input = identity(contact, currentState),
      currentHash = hash([
        norm(input.name),
        input.domain,
        norm(input.email),
        norm(input.company),
      ]);
    if (currentHash !== job.identity_hash) {
      const p = emptyProfile(
        contact.id,
        "needs-identity",
        "The contact identity changed before research began.",
      );
      completeBeforeDispatch(job, p);
      return;
    }
    if (
      !input.name ||
      input.name.split(/\s+/).length < 2 ||
      (!input.domain && !input.email)
    ) {
      const p = emptyProfile(
        contact.id,
        "needs-identity",
        "Add a full name and current employer website or non-consumer work email.",
      );
      completeBeforeDispatch(job, p);
      return;
    }
    const capturedSettingsGeneration = settingsGeneration();
    try {
      const authorized = await write(conf.ownerId, (state, actor) => {
        if (!owner(actor) || actor.id !== conf.ownerId)
          throw new DomainError(
            403,
            "Automatic enrichment owner access changed.",
          );
        if (
          !settings().enabled ||
          settings().ownerId !== conf.ownerId ||
          settingsGeneration() !== capturedSettingsGeneration
        )
          throw new DomainError(409, "Automatic research settings changed.");
        const fresh = (state.contacts ?? []).find(
          (row) => row.id === contact.id,
        );
        if (!fresh || groupedContact(state, contact.id)) return false;
        const check = identity(fresh, state);
        return (
          hash([
            norm(fresh.name),
            check.domain,
            norm(check.email),
            norm(check.company),
          ]) === job.identity_hash
        );
      });
      if (!authorized) {
        if (groupedContact(read(), contact.id)) {
          retireGroupedJob(job);
          return;
        }
        const p = emptyProfile(
          contact.id,
          "needs-identity",
          "The contact identity changed before research began.",
        );
        completeBeforeDispatch(job, p);
        return;
      }
    } catch (error) {
      const p = emptyProfile(
        contact.id,
        "error",
        error instanceof Error
          ? error.message
          : "Automatic research authorization changed.",
      );
      completeBeforeDispatch(job, p);
      return;
    }
    const at = now(),
      reservation = reserve(job, at);
    if (reservation === null) {
      if (groupedContact(read(), contact.id)) {
        retireGroupedJob(job);
        return;
      }
      const p = emptyProfile(
        contact.id,
        "budget-limited",
        "The automatic enrichment budget is reserved for earlier contacts.",
      );
      completeBeforeDispatch(job, p, at.toISOString());
      return;
    }
    const runKey = job.run_key ?? randomUUID();
    db.prepare(
      "UPDATE helm_crm_auto_jobs SET attempts=attempts+1,run_key=?,updated_at=? WHERE id=?",
    ).run(runKey, at.toISOString(), job.id);
    const controller = new AbortController();
    active = controller;
    controllers.add(controller);
    const timer = setTimeout(
      () => controller.abort(new Error("Treg research timed out.")),
      timeoutMs,
    );
    timer.unref();
    const currentConfig = credentials();
    if (groupedContact(read(), contact.id)) {
      db.prepare(
        "UPDATE helm_crm_auto_budget SET amount_micro=0,status='settled' WHERE job_id=? AND status='reserved'",
      ).run(job.id);
      retireGroupedJob(job);
      clearTimeout(timer);
      controllers.delete(controller);
      if (active === controller) active = null;
      return;
    }
    if (
      closed ||
      !settings().enabled ||
      settings().ownerId !== conf.ownerId ||
      settingsGeneration() !== capturedSettingsGeneration ||
      controller.signal.aborted ||
      !currentConfig ||
      currentConfig.generation !== config.generation
    ) {
      const released = autoEnrichmentTransition(job.status, "release")!;
      db.prepare(
        "UPDATE helm_crm_auto_budget SET amount_micro=0,status='settled' WHERE job_id=? AND status='reserved'",
      ).run(job.id);
      db.prepare(
        "UPDATE helm_crm_auto_jobs SET status=?,profile=?,generation=?,updated_at=? WHERE id=?",
      ).run(
        released,
        json(emptyProfile(contact.id, released)),
        currentConfig?.generation ?? job.generation,
        now().toISOString(),
        job.id,
      );
      clearTimeout(timer);
      controllers.delete(controller);
      if (active === controller) active = null;
      return;
    }
    let costs = 0,
      unknownCost = false,
      receivedProfileResult = false;
    try {
      const profileCap = Math.min(FIRST_CALL_CAP, reservation);
      const call = await tregCall(
        config.token,
        "treg.people.enrich",
        {
          full_name: input.name,
          ...(input.domain ? { domain: input.domain } : {}),
          ...(input.email ? { email: input.email } : {}),
        },
        controller.signal,
        profileCap,
        runKey + ":profile",
      );
      receivedProfileResult = true;
      if (call.cost === null || call.pending) {
        unknownCost = true;
        const pending = emptyProfile(
          contact.id,
          "pending-cost",
          "Treg accepted the request but has not confirmed a final result or charge. It will not be repeated automatically.",
        );
        pending.provider = "Treg";
        pending.callId = call.callId;
        pending.servedBy = call.servedBy;
        pending.checkedAt = now().toISOString();
        await settle(job, reservation, null, pending, config.generation);
        return;
      } else costs += call.cost;
      const raw = outputOf(call.body),
        rawName =
          typeof raw?.full_name === "string" ? raw.full_name.trim() : "",
        rawDomain =
          typeof raw?.company_domain === "string"
            ? raw.company_domain
                .toLowerCase()
                .replace(/^www\./, "")
                .replace(/\/$/, "")
            : typeof raw?.domain === "string"
              ? raw.domain
                  .toLowerCase()
                  .replace(/^www\./, "")
                  .replace(/\/$/, "")
              : null;
      const providerEmail =
        typeof raw?.email === "string"
          ? raw.email
          : typeof raw?.work_email === "string"
            ? raw.work_email
            : null;
      const rawEmailEcho =
        !!providerEmail &&
        !!input.email &&
        norm(providerEmail) === norm(input.email);
      const rawEmailDomain =
        providerEmail?.toLowerCase().split("@").at(-1) ?? null;
      const rawEmailConflict =
        !!providerEmail && !!input.email && !rawEmailEcho;
      const rawEmailDomainConflict =
        !!providerEmail && !!input.domain && rawEmailDomain !== input.domain;
      const domainMatched = !!input.domain && rawDomain === input.domain;
      const emailAnchored = !!rawEmailEcho && !!input.email;
      const nameExact = !!rawName && norm(rawName) === norm(input.name);
      const nameConflict = !!rawName && !nameExact;
      const domainConflict =
        !!input.domain && !!rawDomain && rawDomain !== input.domain;
      const companyExact =
        !input.company ||
        !raw?.company ||
        norm(raw.company) === norm(input.company);
      const companyConflict =
        !!raw?.company && !!input.company && !companyExact;
      const linkedinUrl = safeLinkedIn(raw?.linkedin_url);
      const ambiguous =
        nameConflict ||
        companyConflict ||
        domainConflict ||
        rawEmailConflict ||
        rawEmailDomainConflict ||
        (!!rawName && nameExact && !domainMatched && !emailAnchored);
      if (ambiguous) {
        const p = emptyProfile(
          contact.id,
          "ambiguous",
          "The provider returned a similar person without a matching employer or exact email.",
        );
        p.provider = "Treg";
        p.callId = call.callId;
        p.servedBy = call.servedBy;
        p.checkedAt = now().toISOString();
        p.fullName = rawName || null;
        p.company = typeof raw?.company === "string" ? raw.company : null;
        p.companyDomain = rawDomain;
        p.linkedinUrl = linkedinUrl;
        p.location =
          typeof raw?.location === "string" ? raw.location.slice(0, 200) : null;
        await settle(
          job,
          reservation,
          unknownCost ? null : costs,
          p,
          config.generation,
        );
        return;
      }
      if (!nameExact || (!domainMatched && !emailAnchored)) {
        const p = emptyProfile(
          contact.id,
          "not-found",
          "Treg did not confirm this exact professional identity.",
        );
        p.provider = "Treg";
        p.checkedAt = now().toISOString();
        p.callId = call.callId;
        p.servedBy = call.servedBy;
        await settle(
          job,
          reservation,
          unknownCost ? null : costs,
          p,
          config.generation,
        );
        return;
      }
      const profile: CrmAutoEnrichmentProfile = {
        contactId: contact.id,
        status: "matched",
        checkedAt: now().toISOString(),
        provider: "Treg",
        servedBy: call.servedBy,
        callId: call.callId,
        fullName: rawName,
        title:
          typeof raw?.title === "string"
            ? raw.title.trim().slice(0, 200)
            : null,
        company:
          typeof raw?.company === "string"
            ? raw.company.trim().slice(0, 200)
            : null,
        companyDomain: rawDomain,
        linkedinUrl,
        location:
          typeof raw?.location === "string"
            ? raw.location.trim().slice(0, 200)
            : null,
        appliedFields: [],
        reason: null,
        retryAvailable: false,
      };
      let email: string | null = null;
      if (groupedContact(read(), contact.id)) {
        profile.reason = GROUPED_REASON;
        await settle(job, reservation, costs, profile, config.generation);
        return;
      }
      if (
        !input.email &&
        (linkedinUrl || input.domain) &&
        reservation - profileCap >= 1000
      ) {
        try {
          const found = await tregCall(
            config.token,
            "treg.people.email.find",
            {
              full_name: input.name,
              ...(input.domain ? { domain: input.domain } : {}),
              ...(linkedinUrl ? { linkedin_url: linkedinUrl } : {}),
            },
            controller.signal,
            reservation - profileCap,
            runKey + ":email",
          );
          if (found.cost === null || found.pending) unknownCost = true;
          else costs += found.cost;
          email = findVerifiedEmail(
            found.body,
            input.domain ?? rawDomain ?? "",
            input.name,
          );
        } catch (error) {
          const failure =
            error instanceof ProviderError
              ? error
              : new ProviderError(
                  "Treg email verification is temporarily unavailable.",
                  60_000,
                );
          if (failure.confirmedCost === null) unknownCost = true;
          else costs += failure.confirmedCost;
          if (
            !(
              controller.signal.aborted &&
              (!settings().enabled ||
                settingsGeneration() !== capturedSettingsGeneration)
            )
          )
            tripCircuit(config.generation, failure.message, failure.cooldownMs);
        }
      }
      const freshConfig = credentials();
      if (
        closed ||
        !freshConfig ||
        freshConfig.generation !== config.generation ||
        !settings().enabled ||
        settings().ownerId !== conf.ownerId ||
        settingsGeneration() !== capturedSettingsGeneration
      ) {
        const wasCostUnknown = unknownCost;
        profile.status = wasCostUnknown ? "pending-cost" : "error";
        profile.reason =
          "The provider connection or automatic research settings changed before results could be saved.";
        profile.retryAvailable = !wasCostUnknown;
        await settle(
          job,
          reservation,
          wasCostUnknown ? null : costs,
          profile,
          config.generation,
        );
        return;
      }
      if (unknownCost) {
        profile.status = "pending-cost";
        profile.retryAvailable = false;
        profile.reason =
          "The provider charge is not confirmed. This lookup will not be repeated automatically.";
        await settle(job, reservation, null, profile, config.generation);
        return;
      }
      const applied = await write(conf.ownerId, (state, actor) => {
        if (!owner(actor) || actor.id !== conf.ownerId)
          throw new DomainError(
            403,
            "Automatic enrichment owner access changed.",
          );
        const currentCredentials = credentials();
        if (
          !currentCredentials ||
          currentCredentials.generation !== config.generation ||
          !settings().enabled ||
          settings().ownerId !== conf.ownerId ||
          settingsGeneration() !== capturedSettingsGeneration
        )
          throw new DomainError(409, "Automatic research settings changed.");
        const fresh = (state.contacts ?? []).find(
          (row) => row.id === contact.id,
        );
        if (!fresh || groupedContact(state, contact.id)) return [];
        const nowIdentity = identity(fresh, state),
          fingerprint = hash([
            norm(fresh.name),
            nowIdentity.domain,
            norm(nowIdentity.email),
            norm(nowIdentity.company),
          ]);
        if (fingerprint !== job.identity_hash) return [];
        const fields: string[] = [];
        const actions: Array<[string, Record<string, unknown>]> = [];
        const titleLink =
          input.affiliation &&
          fresh.affiliations.find(
            (link) =>
              link.id === input.affiliation!.id && link.status === "Current",
          );
        if (profile.title && titleLink && !titleLink.title.trim())
          actions.push([
            "contact.affiliation.update",
            {
              id: fresh.id,
              expectedContactRevision: fresh.revision,
              affiliationId: titleLink.id,
              title: profile.title,
            },
          ]);
        if (
          email &&
          !fresh.emails.some((value) => norm(value) === norm(email)) &&
          !fresh.emails.length &&
          !fresh.affiliations.some((link) => link.emails.length > 0) &&
          !emailExists(state, email, fresh.id)
        )
          actions.push([
            "contact.update",
            {
              id: fresh.id,
              expectedContactRevision: fresh.revision,
              emails: [email],
            },
          ]);
        for (const [action, payload] of actions) {
          payload.expectedContactRevision = fresh.revision;
          const result = applyAction(
            state,
            actor,
            action,
            payload,
            now(),
            undefined,
            undefined,
            undefined,
          );
          if (action === "contact.affiliation.update" && payload.title)
            fields.push("title");
          if (action === "contact.update" && Array.isArray(payload.emails))
            fields.push("email");
          const revised = (state.contacts ?? []).find(
            (row) => row.id === fresh.id,
          );
          if (revised) payload.expectedContactRevision = revised.revision;
          void result;
        }
        return fields;
      });
      profile.appliedFields = applied;
      if (groupedContact(read(), contact.id)) profile.reason = GROUPED_REASON;
      await settle(
        job,
        reservation,
        unknownCost ? null : costs,
        profile,
        config.generation,
      );
    } catch (error) {
      if (closed) return;
      const failure =
        error instanceof ProviderError
          ? error
          : new ProviderError(
              "Treg research is temporarily unavailable.",
              60_000,
            );
      if (!receivedProfileResult && failure.confirmedCost !== null) {
        receivedProfileResult = true;
        costs += failure.confirmedCost;
      }
      if (!receivedProfileResult) unknownCost = true;
      if (
        !(
          controller.signal.aborted &&
          (!settings().enabled ||
            settingsGeneration() !== capturedSettingsGeneration)
        )
      )
        tripCircuit(config.generation, failure.message, failure.cooldownMs);
      const status: CrmAutoEnrichmentProfileStatus = unknownCost
        ? "pending-cost"
        : failure.retryableBudgetLimit
          ? "budget-limited"
          : "error";
      const profile = emptyProfile(
        contact.id,
        status,
        error instanceof Error
          ? error.message
          : "Treg research could not be completed.",
      );
      profile.provider = "Treg";
      profile.callId = failure.callId;
      profile.servedBy = failure.servedBy;
      profile.checkedAt = now().toISOString();
      profile.retryAvailable = retryable(profile.status);
      await settle(
        job,
        reservation,
        unknownCost ? null : costs,
        profile,
        config.generation,
      );
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
      if (active === controller) active = null;
    }
  }
  async function settle(
    job: Job,
    reserved: number,
    actual: number | null,
    profile: CrmAutoEnrichmentProfile,
    generation: string,
  ) {
    const at = now().toISOString();
    const outcome = autoEnrichmentSettlement(profile.status, reserved, actual);
    if (
      outcome.profileStatus === "queued" ||
      outcome.profileStatus === "running"
    )
      throw new Error("A settled enrichment profile needs an outcome");
    const completed = autoEnrichmentTransition(job.status, {
      type: "complete",
      result: outcome.profileStatus,
    });
    if (!completed)
      throw new Error("Cannot settle an unclaimed enrichment job");
    if (actual === null) {
      profile.status = outcome.profileStatus;
      profile.retryAvailable = false;
      profile.reason =
        profile.reason ??
        "The provider charge is not confirmed. This lookup will not be repeated automatically.";
      db.prepare(
        "UPDATE helm_crm_auto_budget SET status=? WHERE job_id=? AND status='reserved'",
      ).run(outcome.budgetStatus, job.id);
    } else {
      const boundedCost = Math.max(0, actual);
      db.prepare(
        "UPDATE helm_crm_auto_budget SET amount_micro=?,status=? WHERE job_id=? AND status='reserved'",
      ).run(boundedCost, outcome.budgetStatus, job.id);
      if (outcome.pause) {
        profile.status = outcome.profileStatus;
        profile.retryAvailable = false;
        profile.reason =
          "The provider charge exceeded the reserved lookup budget; automatic research has been paused.";
        db.prepare(
          "UPDATE helm_crm_auto_settings SET enabled=0,settings_generation=?,updated_at=? WHERE id=1",
        ).run(randomUUID(), at);
      }
    }
    profile.status = completed;
    db.prepare(
      "UPDATE helm_crm_auto_jobs SET status=?,profile=?,updated_at=?,generation=? WHERE id=?",
    ).run(profile.status, json(profile), at, generation, job.id);
  }
  function emailExists(
    state: StudioState,
    email: string,
    exceptId: string,
  ): boolean {
    return (state.contacts ?? []).some(
      (row) =>
        row.id !== exceptId &&
        [
          ...row.emails,
          ...row.affiliations.flatMap((link) => link.emails),
        ].some((value) => norm(value) === norm(email)),
    );
  }
  async function run(): Promise<number> {
    if (closed || running) return 0;
    running = true;
    let count = 0;
    try {
      while (!closed) {
        const conf = settings(),
          config = credentials();
        if (
          !conf.enabled ||
          !conf.ownerId ||
          !config ||
          circuit(config.generation)
        )
          break;
        const row = db
          .prepare(
            "SELECT id,contact_id,identity_hash,generation,status,profile,attempts,run_key FROM helm_crm_auto_jobs j WHERE status IN ('queued','budget-limited') AND rowid=(SELECT j2.rowid FROM helm_crm_auto_jobs j2 WHERE j2.contact_id=j.contact_id ORDER BY j2.created_at DESC,j2.rowid DESC LIMIT 1) ORDER BY created_at,rowid LIMIT 1",
          )
          .get() as Job | undefined;
        if (!row || count >= 5) break;
        const nextStatus = autoEnrichmentTransition(row.status, "claim");
        if (!nextStatus) continue;
        const claimed = db
          .prepare(
            "UPDATE helm_crm_auto_jobs SET status=?,profile=json_set(profile,'$.status',?),updated_at=? WHERE id=? AND status IN ('queued','budget-limited')",
          )
          .run(nextStatus, nextStatus, now().toISOString(), row.id);
        if (!claimed.changes) continue;
        row.status = nextStatus;
        await process(row);
        count++;
        if (
          latestJob(row.contact_id)?.status === "budget-limited" ||
          circuit(config.generation)
        )
          break;
      }
    } finally {
      running = false;
    }
    return count;
  }
  function profile(contactId: string): CrmAutoEnrichmentProfile | null {
    const row = db
      .prepare(
        "SELECT profile FROM helm_crm_auto_jobs WHERE contact_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1",
      )
      .get(contactId) as { profile: string } | undefined;
    return row ? parseProfile(row.profile, contactId) : null;
  }
  function retry(contactId: string): CrmAutoEnrichmentProfile {
    const state = read(),
      found = (state.contacts ?? []).find((row) => row.id === contactId);
    if (!found) fail("Contact not found.", 404);
    const contact = found!;
    if (groupedContact(state, contactId)) fail(GROUPED_REASON, 409);
    const last = latestJob(contactId);
    if (last && !retryable(last.status))
      fail("This enrichment profile cannot be retried yet.", 409);
    const conf = settings(),
      config = credentials();
    if (!conf.enabled || !config)
      fail("Automatic CRM research is paused or disconnected.", 409);
    const connected = config!;
    const input = identity(contact, state),
      fingerprint = hash([
        norm(input.name),
        input.domain,
        norm(input.email),
        norm(input.company),
      ]),
      at = now().toISOString();
    const existing = db
      .prepare(
        "SELECT id,status FROM helm_crm_auto_jobs WHERE contact_id=? AND identity_hash=? AND generation=?",
      )
      .get(contactId, fingerprint, connected.generation) as
      | { id: string; status: CrmAutoEnrichmentProfileStatus }
      | undefined;
    if (existing) {
      if (!retryable(existing.status)) return profile(contactId)!;
      const nextStatus = autoEnrichmentTransition(existing.status, "retry")!;
      db.prepare(
        "UPDATE helm_crm_auto_jobs SET status=?,profile=?,run_key=NULL,updated_at=? WHERE id=?",
      ).run(
        nextStatus,
        json(emptyProfile(contactId, nextStatus)),
        at,
        existing.id,
      );
    } else enqueue(contact, state, at);
    void run().catch(() => {});
    return profile(contactId)!;
  }
  function mount({
    app,
    readAuthorizedSnapshot,
    runExclusive,
    writeAuthorized,
  }: {
    app: Express;
    readAuthorizedSnapshot: (req: Request) => Promise<Snapshot>;
    runExclusive: Gate;
    writeAuthorized: <T>(
      req: Request,
      work: (state: StudioState, actor: Person) => T,
    ) => Promise<T>;
  }) {
    const authorized = async (req: Request) => {
      if (closed) fail("The server is restarting.", 503);
      if (hasAuthorization(req))
        fail("Use a signed-in browser for automatic CRM research.", 403);
      const snapshot = await readAuthorizedSnapshot(req);
      if (!snapshot.actor || snapshot.actor.active === false)
        fail("Sign in to continue.", 401);
      return snapshot as Snapshot & { actor: Person };
    };
    const route =
      (handler: (req: Request, res: Response) => Promise<void>) =>
      (req: Request, res: Response) => {
        void handler(req, res).catch((error) => {
          if (!res.destroyed)
            res
              .status(error instanceof DomainError ? error.status : 500)
              .json({
                error:
                  error instanceof DomainError
                    ? error.message
                    : "Automatic research could not be completed.",
              });
        });
      };
    app.get(
      "/api/crm/enrichment/automatic",
      route(async (req, res) => {
        const result = await runExclusive(async () => {
          const snapshot = await authorized(req);
          if (!managed(snapshot.actor))
            fail(
              "Only internal Partners and Operations can view automatic research.",
              403,
            );
          return status();
        });
        res.json(result);
      }),
    );
    app.post(
      "/api/crm/enrichment/automatic",
      route(async (req, res) => {
        const parsed = configPatchSchema.safeParse(req.body);
        if (!parsed.success) fail("Choose valid automatic research settings.");
        const patch = parsed.data!;
        const saved = settings();
        const data = {
          enabled: patch.enabled,
          dailyBudgetUsd: patch.dailyBudgetUsd ?? saved.dailyBudgetUsd,
          rolling30DayBudgetUsd:
            patch.rolling30DayBudgetUsd ?? saved.rolling30DayBudgetUsd,
        };
        const result = await writeAuthorized(req, (_state, actor) => {
          if (!owner(actor))
            fail(
              "Only a Partner with financial access can configure automatic research.",
              403,
            );
          if (data.enabled && !credentials())
            fail("Connect Treg before enabling automatic research.", 409);
          return configure(actor.id, data);
        });
        res.json(result);
      }),
    );
    app.post(
      "/api/crm/enrichment/automatic/run",
      route(async (req, res) => {
        if (!z.object({}).strict().safeParse(req.body).success)
          fail("Use an empty request body.");
        const result = await runExclusive(async () => {
          const snapshot = await authorized(req);
          if (
            !owner(snapshot.actor) ||
            settings().ownerId !== snapshot.actor.id
          )
            fail(
              "Only the configured Partner can run automatic research.",
              403,
            );
          const connection = credentials();
          return {
            accepted:
              settings().enabled &&
              !!connection &&
              !circuit(connection.generation),
          };
        });
        if (result.accepted) void run().catch(() => {});
        res
          .status(result.accepted ? 202 : 409)
          .json({ accepted: result.accepted, status: status() });
      }),
    );
    app.get(
      "/api/crm/enrichment/contacts/:id",
      route(async (req, res) => {
        const contactId = idSchema.parse(req.params.id);
        const result = await runExclusive(async () => {
          const snapshot = await authorized(req);
          if (!managed(snapshot.actor))
            fail(
              "Only internal Partners and Operations can view enrichment profiles.",
              403,
            );
          if (
            !visibleState(snapshot.state, snapshot.actor).contacts?.some(
              (row) => row.id === contactId,
            )
          )
            fail("Contact not found.", 404);
          const saved = profile(contactId),
            connection = credentials();
          return saved
            ? {
                ...saved,
                retryAvailable:
                  !groupedContact(snapshot.state, contactId) &&
                  owner(snapshot.actor) &&
                  settings().ownerId === snapshot.actor.id &&
                  settings().enabled &&
                  !!connection &&
                  retryable(saved.status) &&
                  !circuit(connection.generation),
              }
            : null;
        });
        res.json({ profile: result });
      }),
    );
    app.post(
      "/api/crm/enrichment/contacts/:id/retry",
      route(async (req, res) => {
        if (!z.object({}).strict().safeParse(req.body).success)
          fail("Use an empty request body.");
        const contactId = idSchema.parse(req.params.id);
        const result = await runExclusive(async () => {
          const snapshot = await authorized(req);
          if (
            !owner(snapshot.actor) ||
            settings().ownerId !== snapshot.actor.id
          )
            fail(
              "Only the configured Partner can retry automatic research.",
              403,
            );
          if (
            !visibleState(snapshot.state, snapshot.actor).contacts?.some(
              (row) => row.id === contactId,
            )
          )
            fail("Contact not found.", 404);
          return retry(contactId);
        });
        res.status(202).json({ profile: result });
      }),
    );
  }
  return {
    mount,
    recordChange,
    run,
    retry,
    close: () => {
      closed = true;
      for (const controller of controllers)
        controller.abort(new Error("Server is restarting."));
    },
    configure,
    profile,
    status,
  };
}
