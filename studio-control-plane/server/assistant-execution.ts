import type { DatabaseSync } from "node:sqlite";
import type { Request } from "express";
import { z } from "zod";
import { DomainError } from "./domain.js";
import type { StudioChangeOwner } from "./studio-change.js";

const envelope = z
  .object({
    action: z.string().min(1).max(80),
    payload: z.record(z.string(), z.unknown()),
    expectedRevision: z.number().int().positive(),
    idempotencyKey: z.string().regex(/^assistant:[a-f0-9]{64}$/),
  })
  .strict();

/** Preserve the first exact payload across model/browser retries, including its
 * original record revisions. The ordinary command ledger still authorizes and
 * replays the result. A failed stale attempt is never silently rebased. */
export function createAssistantExecution(
  db: DatabaseSync,
  changes: StudioChangeOwner,
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS assistant_action_requests (actor_id TEXT NOT NULL, retry_key TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(actor_id,retry_key))",
  );
  const insert = db.prepare(
    "INSERT OR IGNORE INTO assistant_action_requests (actor_id,retry_key,body) VALUES (?,?,?)",
  );
  const read = db.prepare(
    "SELECT body FROM assistant_action_requests WHERE actor_id=? AND retry_key=?",
  );
  return async (request: Request, input: unknown) => {
    const parsed = envelope.parse(input);
    const snapshot = await changes.readAuthorizedSnapshot(request);
    if (!snapshot.actor || snapshot.actor.active === false)
      throw new DomainError(401, "Sign in to continue.");
    insert.run(
      snapshot.actor.id,
      parsed.idempotencyKey,
      JSON.stringify(parsed),
    );
    const original = read.get(snapshot.actor.id, parsed.idempotencyKey) as {
      body: string;
    };
    return changes.change(request, JSON.parse(original.body), false);
  };
}
