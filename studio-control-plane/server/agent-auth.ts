import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Request } from "express";
import type { Person, StudioState } from "../shared/types.js";
import type {
  AgentTokenRecord,
  AgentTokenScope,
} from "../shared/auth-types.js";
import { DomainError } from "./domain.js";

type TokenRow = {
  id: string;
  user_id: string;
  person_id: string;
  email: string;
  name: string;
  scope: AgentTokenScope;
  token_hash: string;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
};
export interface AgentIdentity {
  actor: Person;
  user: { id: string; email: string; name: string };
  record: AgentTokenRecord;
}
export const hasAuthorization = (req: Request) =>
  req.headers.authorization !== undefined ||
  req.rawHeaders.some(
    (value, index) =>
      index % 2 === 0 && value.toLowerCase() === "authorization",
  );
const ontologyReadPosts = new Set([
  "/api/objects/query",
  "/api/functions/project.context",
]);
/**
 * Query POSTs are reads; all other POSTs retain existing write-token requirements.
 * `/api/inline/rpc` is body-aware: read tokens must reach the inline handler for
 * `sync.bootstrap`, `sync.difference` and `chat.history`, while that handler
 * rejects mutation methods with AGENT_WRITE_REQUIRED using
 * `inlineRpcMutationMethods`. This generic preflight runs before the JSON body is
 * parsed, so it cannot classify individual RPC calls.
 */
export const agentRequestRequiresWrite = (method: string, path: string) =>
  method === "POST" &&
  !ontologyReadPosts.has(path) &&
  path !== "/api/inline/rpc";
export function agentRoutePermitted(method: string, path: string) {
  return (
    (method === "GET" &&
      [
        "/api/session",
        "/api/state",
        "/api/agent/schema",
        "/api/work/resolve",
        "/api/studio-data/export",
        "/api/studio-data/status",
        "/api/time/export",
        "/api/ontology",
      ].includes(path)) ||
    (method === "GET" &&
      /^\/api\/agent-runs(?:\/workflows|\/[a-f0-9-]{36}(?:\/(?:plan|context|report))?)?$/.test(
        path,
      )) ||
    (method === "POST" &&
      /^\/api\/agent-runs(?:\/delegate|\/[a-f0-9-]{36}\/(?:cancel|retry))?$/.test(
        path,
      )) ||
    (method === "GET" && /^\/api\/change-sets\/[a-f0-9-]{36}$/.test(path)) ||
    (method === "POST" && path === "/api/inline/rpc") ||
    (method === "POST" &&
      ([
        "/api/actions",
        "/api/actions/validate",
        "/api/change-sets/prepare",
        "/api/change-sets/commit",
      ].includes(path) ||
        ontologyReadPosts.has(path)))
  );
}

export function createAgentAuth({
  db,
  now,
}: {
  db: DatabaseSync;
  now: () => Date;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS helm_agent_tokens(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,person_id TEXT NOT NULL,email TEXT NOT NULL,
    name TEXT NOT NULL,scope TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,last_used_at INTEGER,revoked_at INTEGER);
    CREATE INDEX IF NOT EXISTS helm_agent_owner ON helm_agent_tokens(user_id,created_at);`);
  const publicRecord = (row: TokenRow): AgentTokenRecord => ({
    id: row.id,
    name: row.name,
    scope: row.scope,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    lastUsedAt:
      row.last_used_at === null
        ? null
        : new Date(row.last_used_at).toISOString(),
    revokedAt:
      row.revoked_at === null ? null : new Date(row.revoked_at).toISOString(),
  });
  function boundIdentity(
    userId: string,
    state: StudioState,
    expected?: { person_id: string; email: string },
  ) {
    const binding = db
      .prepare(
        "SELECT person_id,email FROM radish_auth_bindings WHERE user_id=?",
      )
      .get(userId) as { person_id: string; email: string } | undefined;
    const user = db
      .prepare("SELECT id,email,name FROM user WHERE id=?")
      .get(userId) as { id: string; email: string; name: string } | undefined;
    if (
      !binding ||
      !user ||
      (expected &&
        (expected.person_id !== binding.person_id ||
          expected.email !== binding.email))
    )
      return null;
    const actor = state.people.find(
      (person) =>
        person.id === binding.person_id &&
        person.active !== false &&
        person.email?.trim().toLowerCase() === binding.email,
    );
    return actor && user.email.trim().toLowerCase() === binding.email
      ? { actor, user }
      : null;
  }
  function authenticate(
    req: Request,
    state: StudioState,
    write = false,
  ): AgentIdentity {
    const header = req.headers.authorization;
    const occurrences = req.rawHeaders.filter(
      (value, index) =>
        index % 2 === 0 && value.toLowerCase() === "authorization",
    ).length;
    const match =
      typeof header === "string" && occurrences <= 1
        ? /^Bearer (helm_[A-Za-z0-9_-]{43})$/i.exec(header)
        : null;
    if (!match)
      throw new DomainError(
        401,
        "Use a valid Bearer agent token.",
        "AGENT_TOKEN_INVALID",
        "Connect again with helm login --pair.",
      );
    const hash = createHash("sha256").update(match[1]!).digest("hex");
    const row = db
      .prepare("SELECT * FROM helm_agent_tokens WHERE token_hash=?")
      .get(hash) as TokenRow | undefined;
    if (!row || !["read", "write"].includes(row.scope))
      throw new DomainError(
        401,
        "The agent token is not recognized.",
        "AGENT_TOKEN_INVALID",
        "Connect again with helm login --pair.",
      );
    if (row.revoked_at !== null)
      throw new DomainError(
        401,
        "This agent token was revoked.",
        "AGENT_TOKEN_REVOKED",
        "Ask the owner to approve a new connection in Settings > Agent access.",
      );
    if (row.expires_at <= now().getTime())
      throw new DomainError(
        401,
        "This agent token has expired.",
        "AGENT_TOKEN_EXPIRED",
        "Connect again with helm login --pair.",
      );
    const identity = boundIdentity(row.user_id, state, row);
    if (!identity)
      throw new DomainError(
        401,
        "The agent token no longer has active studio access",
        "AGENT_ACCESS_INACTIVE",
        "Ask a studio Partner to review your account access.",
      );
    if (write && row.scope !== "write")
      throw new DomainError(
        403,
        "This agent token has read-only access",
        "AGENT_WRITE_REQUIRED",
        "Ask the owner to approve a Read & write connection.",
      );
    return { ...identity, record: publicRecord(row) };
  }
  function touch(id: string) {
    db.prepare(
      "UPDATE helm_agent_tokens SET last_used_at=? WHERE id=? AND revoked_at IS NULL AND expires_at>?",
    ).run(now().getTime(), id, now().getTime());
  }
  function list(userId: string) {
    return (
      db
        .prepare(
          "SELECT * FROM helm_agent_tokens WHERE user_id=? ORDER BY created_at DESC,id",
        )
        .all(userId) as TokenRow[]
    ).map(publicRecord);
  }
  function create(
    userId: string,
    state: StudioState,
    input: { name: string; scope: AgentTokenScope; expiresInDays: 7 | 30 | 90 },
  ) {
    const identity = boundIdentity(userId, state);
    if (!identity)
      throw new DomainError(401, "Studio access changed. Sign in again.");
    const token = `helm_${randomBytes(32).toString("base64url")}`,
      at = now().getTime();
    const row: TokenRow = {
      id: randomUUID(),
      user_id: userId,
      person_id: identity.actor.id,
      email: identity.user.email.trim().toLowerCase(),
      name: input.name,
      scope: input.scope,
      token_hash: createHash("sha256").update(token).digest("hex"),
      created_at: at,
      expires_at: at + input.expiresInDays * 86400000,
      last_used_at: null,
      revoked_at: null,
    };
    db.prepare(
      "INSERT INTO helm_agent_tokens(id,user_id,person_id,email,name,scope,token_hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(
      row.id,
      row.user_id,
      row.person_id,
      row.email,
      row.name,
      row.scope,
      row.token_hash,
      row.created_at,
      row.expires_at,
    );
    return { token, record: publicRecord(row) };
  }
  function revoke(userId: string, id: string) {
    const changed = db
      .prepare(
        "UPDATE helm_agent_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND user_id=?",
      )
      .run(now().getTime(), id, userId);
    if (changed.changes !== 1)
      throw new DomainError(404, "Agent token not found");
  }
  function revokeUser(userId: string) {
    db.prepare(
      "UPDATE helm_agent_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE user_id=?",
    ).run(now().getTime(), userId);
    if (
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_grants'",
        )
        .get()
    )
      db.prepare(
        "UPDATE agent_grants SET revoked_at=COALESCE(revoked_at,?) WHERE user_id=?",
      ).run(now().getTime(), userId);
  }
  return {
    authenticate,
    touch,
    list,
    create,
    revoke,
    revokeUser,
    boundIdentity,
  };
}
