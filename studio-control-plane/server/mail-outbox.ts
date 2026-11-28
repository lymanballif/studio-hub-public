import { AsyncResource } from "node:async_hooks";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { MailMessage, MailSender } from "./mail.js";
import { mailResultEvent, mailTransition } from "./infrastructure-state.js";

export type SecurityMailKind = "reset" | "invitation" | "bootstrap";
type Row = {
  id: string;
  kind: SecurityMailKind;
  ref_id: string;
  ciphertext: string;
  attempts: number;
  expires_at: number;
};
type Gate = <T>(work: () => T | Promise<T>) => Promise<T>;

export function createMailOutbox(options: {
  db: DatabaseSync;
  secret: string;
  sender: MailSender | null;
  now: () => Date;
  runExclusive: Gate;
  eligible: (kind: SecurityMailKind, refId: string) => boolean;
  deliveryTimeoutMs?: number;
}) {
  const { db, sender, now, runExclusive, eligible } = options;
  db.exec(`CREATE TABLE IF NOT EXISTS helm_mail_outbox(id TEXT PRIMARY KEY,kind TEXT NOT NULL,ref_id TEXT NOT NULL,ciphertext TEXT,
    status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
    lease_until INTEGER,created_at INTEGER NOT NULL,delivered_at INTEGER,last_error TEXT);
    CREATE INDEX IF NOT EXISTS helm_mail_due ON helm_mail_outbox(status,next_at);`);
  const key = createHash("sha256")
    .update("helm-security-mail-v1\0")
    .update(options.secret)
    .digest();
  // Created outside the request gate: timers and provider continuations must not
  // inherit its reentrant AsyncLocalStorage marker after that request finishes.
  const background = new AsyncResource("HelmMailOutbox");
  let closed = false,
    running: Promise<void> | null = null,
    timer: NodeJS.Timeout | undefined,
    controller: AbortController | undefined;
  function encrypt(id: string, kind: string, message: MailMessage) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(`${id}:${kind}`));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(message), "utf8"),
      cipher.final(),
    ]);
    return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${encrypted.toString("base64")}`;
  }
  function decrypt(row: Row): MailMessage {
    const [version, iv, tag, data, extra] = row.ciphertext.split(":");
    if (version !== "v1" || !iv || !tag || !data || extra !== undefined)
      throw new Error("Unreadable email payload");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(iv, "base64"),
    );
    decipher.setAAD(Buffer.from(`${row.id}:${row.kind}`));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(data, "base64")),
        decipher.final(),
      ]).toString("utf8"),
    ) as MailMessage;
  }
  /** Caller includes this insert in the same transaction as token creation. */
  function enqueue(
    kind: SecurityMailKind,
    refId: string,
    message: MailMessage,
    expiresAt: number,
  ) {
    if (!sender) return false;
    const id = randomUUID(),
      at = now().getTime();
    db.prepare(
      "INSERT INTO helm_mail_outbox(id,kind,ref_id,ciphertext,next_at,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(id, kind, refId, encrypt(id, kind, message), at, expiresAt, at);
    return true;
  }
  function cancel(kind: SecurityMailKind, refId: string) {
    db.prepare(
      "UPDATE helm_mail_outbox SET status=?,ciphertext=NULL,lease_until=NULL WHERE kind=? AND ref_id=? AND status IN ('pending','sending')",
    ).run(mailTransition("pending", "cancel"), kind, refId);
  }
  function claim(): Row | null {
    const at = now().getTime();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE helm_mail_outbox SET status=?,ciphertext=NULL,lease_until=NULL WHERE status IN ('pending','sending') AND expires_at<=?",
      ).run(mailTransition("pending", "expire"), at);
      db.prepare(
        "UPDATE helm_mail_outbox SET status=?,lease_until=NULL WHERE status='sending' AND lease_until<=?",
      ).run(mailTransition("sending", "lease-expired"), at);
      const row = db
        .prepare(
          "SELECT id,kind,ref_id,ciphertext,attempts,expires_at FROM helm_mail_outbox WHERE status='pending' AND next_at<=? ORDER BY created_at,id LIMIT 1",
        )
        .get(at) as Row | undefined;
      if (!row) {
        db.exec("COMMIT");
        return null;
      }
      if (row.attempts >= 5) {
        db.prepare(
          "UPDATE helm_mail_outbox SET status=?,ciphertext=NULL,lease_until=NULL,last_error='delivery_failed' WHERE id=?",
        ).run(mailTransition("pending", "fail"), row.id);
        db.exec("COMMIT");
        return null;
      }
      if (!eligible(row.kind, row.ref_id)) {
        cancel(row.kind, row.ref_id);
        db.exec("COMMIT");
        return null;
      }
      row.attempts++;
      db.prepare(
        "UPDATE helm_mail_outbox SET status=?,attempts=?,lease_until=? WHERE id=?",
      ).run(
        mailTransition("pending", "claim"),
        row.attempts,
        at + 60000,
        row.id,
      );
      db.exec("COMMIT");
      return row;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  async function work() {
    if (!sender || closed) return;
    for (let batch = 0; batch < 20 && !closed; batch++) {
      const row = await runExclusive(() => (closed ? null : claim()));
      if (!row || closed) return;
      let delivered = false,
        unreadable = false;
      controller = new AbortController();
      const signal = controller.signal;
      let timeout: NodeJS.Timeout | undefined;
      try {
        let message: MailMessage;
        try {
          message = decrypt(row);
        } catch {
          unreadable = true;
          throw new Error("Unreadable email payload");
        }
        await Promise.race([
          sender.send(message, { idempotencyKey: row.id, signal }),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              controller?.abort();
              reject(new Error("Email delivery timed out"));
            }, options.deliveryTimeoutMs ?? 20000);
            timeout.unref();
          }),
        ]);
        delivered = true;
      } catch {
        /* No provider messages, addresses or tokens are logged. */
      } finally {
        if (timeout) clearTimeout(timeout);
        controller = undefined;
      }
      if (closed) return;
      await runExclusive(() => {
        if (closed) return;
        const expired =
          !delivered &&
          !unreadable &&
          row.attempts < 5 &&
          now().getTime() >= row.expires_at;
        const event = mailResultEvent({
            delivered,
            unreadable,
            attempts: row.attempts,
            expired,
          }),
          status = mailTransition("sending", event);
        if (event === "delivered")
          db.prepare(
            "UPDATE helm_mail_outbox SET status=?,ciphertext=NULL,lease_until=NULL,delivered_at=?,last_error=NULL WHERE id=? AND status='sending'",
          ).run(status, now().getTime(), row.id);
        else if (event === "fail")
          db.prepare(
            "UPDATE helm_mail_outbox SET status=?,ciphertext=NULL,lease_until=NULL,last_error=? WHERE id=? AND status='sending'",
          ).run(
            status,
            unreadable ? "payload_unavailable" : "delivery_failed",
            row.id,
          );
        else
          db.prepare(
            "UPDATE helm_mail_outbox SET status=?,lease_until=NULL,next_at=?,last_error='delivery_failed' WHERE id=? AND status='sending'",
          ).run(
            status,
            now().getTime() +
              [60000, 300000, 900000, 1800000][row.attempts - 1]!,
            row.id,
          );
      });
    }
  }
  function kick(): Promise<void> {
    if (running || closed) return running ?? Promise.resolve();
    running = background
      .runInAsyncScope(work)
      .catch(() => {
        /* Retry a database lock on the next bounded poll. */
      })
      .finally(() => {
        running = null;
      });
    return running;
  }
  function start() {
    if (!sender || timer || closed) return;
    timer = background.runInAsyncScope(() =>
      setInterval(() => {
        void kick();
      }, 1000),
    );
    timer.unref();
    void kick();
  }
  function close() {
    closed = true;
    if (timer) clearInterval(timer);
    controller?.abort();
    background.emitDestroy();
  }
  function counts() {
    return db
      .prepare(
        "SELECT status,count(*) count FROM helm_mail_outbox GROUP BY status",
      )
      .all() as unknown as Array<{ status: string; count: number }>;
  }
  return { configured: !!sender, enqueue, cancel, kick, start, close, counts };
}
