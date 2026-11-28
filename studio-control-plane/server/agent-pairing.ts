import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { StudioState } from "../shared/types.js";
import type { AgentPairingReview } from "../shared/agent-access.js";
import type { createAgentAuth } from "./agent-auth.js";
import { DomainError } from "./domain.js";
import {
  pairingState,
  pairingTransition,
  type PairingStatus,
} from "./infrastructure-state.js";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const lifetime = 10 * 60 * 1000;
const intervalSeconds = 5;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
type Pairing = {
  device_hash: string;
  code_hash: string;
  name: string;
  scope: "read" | "write";
  expires_in_days: 7 | 30 | 90;
  expires_at: number;
  last_poll_at: number | null;
  status: PairingStatus;
  user_id: string | null;
  person_id: string | null;
  email: string | null;
};

/** Call under the account database gate; approval and redemption also need a transaction. */
export function createAgentPairing(
  db: DatabaseSync,
  now: () => Date,
  agents: ReturnType<typeof createAgentAuth>,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS helm_agent_pairings (
    device_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, scope TEXT NOT NULL,
    expires_in_days INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_poll_at INTEGER, status TEXT NOT NULL,
    user_id TEXT, person_id TEXT, email TEXT);
    CREATE INDEX IF NOT EXISTS helm_agent_pairing_expiry ON helm_agent_pairings(expires_at);`);
  const unavailable = () =>
    new DomainError(
      400,
      "This pairing code is invalid, expired, or already used.",
      "PAIRING_UNAVAILABLE",
      "Start a new pairing request from the agent.",
    );
  function active(row: Pairing | undefined): Pairing {
    const state = pairingState(row, now().getTime());
    if (
      !row ||
      state === "expired" ||
      state === "consumed" ||
      state === "missing"
    )
      throw unavailable();
    return row;
  }
  function byCode(code: string) {
    return active(
      db
        .prepare("SELECT * FROM helm_agent_pairings WHERE code_hash=?")
        .get(hash(code)) as Pairing | undefined,
    );
  }
  function review(code: string): AgentPairingReview {
    const row = byCode(code);
    if (row.status !== "pending") throw unavailable();
    return {
      name: row.name,
      scope: row.scope,
      expiresInDays: row.expires_in_days,
      expiresAt: new Date(row.expires_at).toISOString(),
    };
  }
  function start(
    input: {
      name: string;
      scope: "read" | "write";
      expiresInDays: 7 | 30 | 90;
    },
    origin: string,
  ) {
    const at = now().getTime();
    db.prepare("DELETE FROM helm_agent_pairings WHERE expires_at<=?").run(at);
    if (
      (
        db.prepare("SELECT count(*) n FROM helm_agent_pairings").get() as {
          n: number;
        }
      ).n >= 1000
    ) {
      throw new DomainError(
        429,
        "Too many pending connections. Try again later.",
        "PAIRING_LIMIT",
      );
    }
    const deviceCode = randomBytes(32).toString("base64url");
    // 40 bits of human-code entropy, separate from the 256-bit exchange credential.
    let code: string;
    do {
      code = [...randomBytes(8)].map((byte) => alphabet[byte & 31]).join("");
    } while (
      db
        .prepare("SELECT 1 FROM helm_agent_pairings WHERE code_hash=?")
        .get(hash(code))
    );
    db.prepare(
      "INSERT INTO helm_agent_pairings(device_hash,code_hash,name,scope,expires_in_days,expires_at,status) VALUES(?,?,?,?,?,?,'pending')",
    ).run(
      hash(deviceCode),
      hash(code),
      input.name,
      input.scope,
      input.expiresInDays,
      at + lifetime,
    );
    return {
      deviceCode,
      userCode: `${code.slice(0, 4)}-${code.slice(4)}`,
      verificationUri: `${origin}/#/settings`,
      expiresInSeconds: lifetime / 1000,
      intervalSeconds,
    };
  }
  function decide(
    code: string,
    userId: string,
    state: StudioState,
    input: {
      approve: boolean;
      name: string;
      scope: "read" | "write";
      expiresInDays: 7 | 30 | 90;
    },
  ) {
    const row = byCode(code);
    const next = pairingTransition(
      row.status,
      input.approve ? "approve" : "deny",
    );
    if (!next) throw unavailable();
    const identity = agents.boundIdentity(userId, state);
    if (!identity)
      throw new DomainError(
        401,
        "Studio access changed. Sign in again.",
        "AUTH_REQUIRED",
      );
    if (
      (input.scope === "write" && row.scope !== "write") ||
      input.expiresInDays > row.expires_in_days
    ) {
      throw new DomainError(
        400,
        "Approval cannot increase the requested access or lifetime.",
        "PAIRING_GRANT_INVALID",
      );
    }
    db.prepare(
      "UPDATE helm_agent_pairings SET status=?,user_id=?,person_id=?,email=?,name=?,scope=?,expires_in_days=? WHERE device_hash=?",
    ).run(
      next,
      userId,
      identity.actor.id,
      identity.user.email.trim().toLowerCase(),
      input.name,
      input.scope,
      input.expiresInDays,
      row.device_hash,
    );
    return { approved: input.approve, name: input.name };
  }
  function poll(deviceCode: string, state: StudioState) {
    const row = active(
      db
        .prepare("SELECT * FROM helm_agent_pairings WHERE device_hash=?")
        .get(hash(deviceCode)) as Pairing | undefined,
    );
    if (row.status === "denied")
      throw new DomainError(
        403,
        "The connection was declined.",
        "PAIRING_DENIED",
        "Start again only if the owner wants to connect this agent.",
      );
    const at = now().getTime();
    if (
      row.last_poll_at !== null &&
      at - row.last_poll_at < intervalSeconds * 1000
    )
      return { status: "slow_down" as const, intervalSeconds };
    db.prepare(
      "UPDATE helm_agent_pairings SET last_poll_at=? WHERE device_hash=?",
    ).run(at, row.device_hash);
    if (row.status === "pending")
      return { status: "pending" as const, intervalSeconds };
    if (
      !row.user_id ||
      !row.person_id ||
      !row.email ||
      !agents.boundIdentity(row.user_id, state, {
        person_id: row.person_id,
        email: row.email,
      })
    ) {
      throw new DomainError(
        401,
        "The approving account no longer has active studio access.",
        "AGENT_ACCESS_INACTIVE",
      );
    }
    const next = pairingTransition(row.status, "consume");
    if (!next) throw unavailable();
    const receipt = agents.create(row.user_id, state, {
      name: row.name,
      scope: row.scope,
      expiresInDays: row.expires_in_days,
    });
    db.prepare(
      "UPDATE helm_agent_pairings SET status=? WHERE device_hash=?",
    ).run(next, row.device_hash);
    return { status: "connected" as const, ...receipt };
  }
  return { start, review, decide, poll };
}
