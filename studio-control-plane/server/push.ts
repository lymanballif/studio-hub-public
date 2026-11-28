import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Request } from "express";
import webPush from "web-push";
import { z } from "zod";
import { canProject, DomainError } from "./domain.js";
import type { AuthorizedStudioSnapshot } from "./studio-change.js";
import { createNotifications } from "./notifications.js";
import type { Receipt, StudioState } from "../shared/types.js";

type Subscription = webPush.PushSubscription;
type Saved = {
  id: string;
  person_id: string;
  session_id: string;
  body: string;
  last_sent: number;
  selected_at: number;
};
type Gate = <T>(work: () => T | Promise<T>) => Promise<T>;
type Sender = (
  subscription: Subscription,
  payload: string,
  options: webPush.RequestOptions,
) => Promise<unknown>;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const testPayload = JSON.stringify({ kind: "test" });
/** An endpoint is a capability. Accept only supported push services, never arbitrary fetch targets. */
export function validPushEndpoint(value: string) {
  try {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.hash &&
      (!u.port || u.port === "443") &&
      (u.hostname === "fcm.googleapis.com" ||
        u.hostname === "updates.push.services.mozilla.com" ||
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.push\.apple\.com$/.test(u.hostname) ||
        /^[a-z0-9-]+\.notify\.windows\.com$/.test(u.hostname))
    );
  } catch {
    return false;
  }
}
const deviceInput = z
  .object({ endpoint: z.string().max(2000).nullable() })
  .strict();
const input = z
  .object({
    endpoint: z.string().max(2000).refine(validPushEndpoint),
    keys: z
      .object({
        p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=$|^[A-Za-z0-9_-]{87}$/),
        auth: z.string().regex(/^[A-Za-z0-9_-]{22}(?:==)?$/),
      })
      .strict(),
    expirationTime: z.number().nullable().optional(),
  })
  .strict();
export function createPush({
  db,
  secret,
  read,
  now,
  env = process.env,
  send = webPush.sendNotification,
  exclusive = async (work) => work(),
  isFocused = () => false,
}: {
  db: DatabaseSync;
  secret: string;
  read: () => StudioState;
  now: () => Date;
  env?: NodeJS.ProcessEnv;
  send?: Sender;
  exclusive?: Gate;
  isFocused?: (personId: string) => boolean;
}) {
  const publicKey = env.HELM_PUSH_VAPID_PUBLIC_KEY,
    privateKey = env.HELM_PUSH_VAPID_PRIVATE_KEY,
    subject = env.HELM_PUSH_SUBJECT;
  const configured = !!(
    publicKey &&
    /^[A-Za-z0-9_-]{87}$/.test(publicKey) &&
    privateKey &&
    /^[A-Za-z0-9_-]{43}$/.test(privateKey) &&
    subject &&
    (/^mailto:[^\s@]+@[^\s@]+$/.test(subject) || /^https:\/\//.test(subject))
  );
  const key = Buffer.from(
    hkdfSync("sha256", secret, "helm-push", "subscription-v1", 32),
  );
  db.exec(`CREATE TABLE IF NOT EXISTS helm_push_subscriptions(id TEXT PRIMARY KEY,person_id TEXT NOT NULL,session_id TEXT NOT NULL,body TEXT NOT NULL,last_sent INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS helm_push_events(receipt_id TEXT PRIMARY KEY,created_at INTEGER NOT NULL);`);
  if (
    !(
      db.prepare("PRAGMA table_info(helm_push_subscriptions)").all() as {
        name: string;
      }[]
    ).some((column) => column.name === "selected_at")
  )
    db.exec(
      "ALTER TABLE helm_push_subscriptions ADD COLUMN selected_at INTEGER NOT NULL DEFAULT 0",
    );
  function seal(value: Subscription) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    const bytes = Buffer.concat([
      cipher.update(JSON.stringify(value)),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
  }
  function open(value: string): Subscription {
    const bytes = Buffer.from(value, "base64"),
      cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString(),
    );
  }
  function sessionId(req: Request, snapshot: AuthorizedStudioSnapshot) {
    if (snapshot.agent || !snapshot.actor)
      throw new DomainError(401, "Sign in to manage this device.");
    if (snapshot.session) return snapshot.session.session.id;
    const token = req.headers.cookie
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("radish_session="))
      ?.slice("radish_session=".length);
    if (snapshot.state.demo && token) return "demo:" + hash(token);
    throw new DomainError(401, "Sign in to manage this device.");
  }
  function eligible(row: Saved, state = read()) {
    const person = state.people.find(
      (p) => p.id === row.person_id && p.active !== false,
    );
    if (!person) return false;
    if (row.session_id.startsWith("demo:"))
      return (
        state.demo &&
        !!db
          .prepare(
            "SELECT 1 FROM sessions WHERE token_hash=? AND person_id=? AND expires_at>?",
          )
          .get(row.session_id.slice(5), row.person_id, now().getTime())
      );
    // This lookup checks current session, current binding and current identity on every delivery.
    const session = db
      .prepare("SELECT userId FROM session WHERE id=? AND expiresAt>?")
      .get(row.session_id, now().getTime()) as { userId: string } | undefined;
    if (!session) return false;
    const binding = db
      .prepare(
        "SELECT email FROM radish_auth_bindings WHERE user_id=? AND person_id=?",
      )
      .get(session.userId, row.person_id) as { email: string } | undefined;
    return !!binding && binding.email === person.email?.trim().toLowerCase();
  }
  const remove = (id: string) =>
    db.prepare("DELETE FROM helm_push_subscriptions WHERE id=?").run(id);
  function prune() {
    for (const row of db
      .prepare("SELECT * FROM helm_push_subscriptions")
      .all() as Saved[])
      if (!eligible(row)) remove(row.id);
    db.prepare("DELETE FROM helm_push_events WHERE created_at<?").run(
      now().getTime() - 30 * 86400000,
    );
  }
  async function deliver(
    row: Saved,
    batchId?: string,
  ): Promise<"sent" | "retry" | "gone" | "deferred"> {
    if (!configured) return "gone";
    if (batchId && isFocused(row.person_id)) return "deferred";
    const pending = await exclusive(() => {
      const current = db
        .prepare("SELECT * FROM helm_push_subscriptions WHERE id=?")
        .get(row.id) as Saved | undefined;
      if (!current || current.session_id !== row.session_id) return null;
      if (!eligible(current)) {
        remove(row.id);
        return null;
      }
      // Focus can change while this delivery waits for the account gate. Keep
      // that interruption pending instead of treating its device as gone.
      if (batchId && isFocused(row.person_id))
        return { deferred: true as const };
      if (batchId && !notifications.canSend(batchId, row.person_id))
        return null;
      if (!batchId && now().getTime() - current.last_sent < 60000) return null;
      db.prepare(
        "UPDATE helm_push_subscriptions SET last_sent=? WHERE id=?",
      ).run(now().getTime(), row.id);
      try {
        return {
          body: current.body,
          promise: send(
            open(current.body),
            batchId
              ? JSON.stringify({ kind: "update", id: batchId })
              : testPayload,
            {
              TTL: 300,
              timeout: 10000,
              urgency: "normal",
              ...(batchId ? { topic: hash(batchId).slice(0, 32) } : {}),
              vapidDetails: {
                subject: subject!,
                publicKey: publicKey!,
                privateKey: privateKey!,
              },
            },
          ),
        };
      } catch {
        return {
          body: current.body,
          promise: Promise.reject(new Error("Push request unavailable")),
        };
      }
    });
    if (!pending) return "gone";
    if ("deferred" in pending) return "deferred";
    try {
      await pending.promise;
      return "sent";
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await exclusive(() =>
          db
            .prepare(
              "DELETE FROM helm_push_subscriptions WHERE id=? AND body=?",
            )
            .run(row.id, pending.body),
        );
        return "gone";
      }
      return "retry";
    }
  }
  const notifications = createNotifications({
    db,
    read,
    now,
    exclusive,
    isFocused,
    transport: {
      select(personId) {
        if (!configured) return null;
        prune();
        return (
          (
            db
              .prepare(
                "SELECT id FROM helm_push_subscriptions WHERE person_id=? ORDER BY selected_at DESC,rowid DESC LIMIT 1",
              )
              .get(personId) as { id: string } | undefined
          )?.id ?? null
        );
      },
      async send(subscriptionId, personId, batchId) {
        const row = db
          .prepare(
            "SELECT * FROM helm_push_subscriptions WHERE id=? AND person_id=?",
          )
          .get(subscriptionId, personId) as Saved | undefined;
        return row ? deliver(row, batchId) : "gone";
      },
    },
  });
  notifications.scan();
  function mount({
    app,
    snapshot,
    exclusive,
  }: {
    app: Express;
    snapshot: (req: Request) => Promise<AuthorizedStudioSnapshot>;
    exclusive: <T>(work: () => T | Promise<T>) => Promise<T>;
  }) {
    const route =
      (fn: (req: Request) => Promise<unknown>) =>
      async (req: Request, res: import("express").Response) => {
        try {
          res.json(await fn(req));
        } catch (error) {
          res
            .status(error instanceof DomainError ? error.status : 400)
            .json({
              error:
                error instanceof DomainError
                  ? error.message
                  : "The notification request could not be completed.",
            });
        }
      };
    app.get(
      "/api/push/status",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            id = sessionId(req, s);
          prune();
          return {
            configured,
            publicKey: configured ? publicKey : null,
            subscribed: !!db
              .prepare(
                "SELECT 1 FROM helm_push_subscriptions WHERE session_id=? AND person_id=?",
              )
              .get(id, s.actor!.id),
          };
        }),
      ),
    );
    app.post(
      "/api/push/status",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            session = sessionId(req, s);
          const { endpoint } = deviceInput.parse(req.body);
          prune();
          const subscribed =
            !!endpoint &&
            !!db
              .prepare(
                "SELECT 1 FROM helm_push_subscriptions WHERE id=? AND session_id=? AND person_id=?",
              )
              .get(hash(endpoint), session, s.actor!.id);
          return {
            configured,
            publicKey: configured ? publicKey : null,
            subscribed,
          };
        }),
      ),
    );
    notifications.mount(app, snapshot, sessionId);
    app.get(
      "/api/push/message/:id",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            session = sessionId(req, s);
          prune();
          const rows = db
            .prepare(
              "SELECT id FROM helm_push_subscriptions WHERE person_id=? AND session_id=?",
            )
            .all(s.actor!.id, session) as { id: string }[];
          return notifications.message(
            String(req.params.id),
            s.actor!.id,
            rows.map((row) => row.id),
          );
        }),
      ),
    );
    app.get(
      "/api/push/permission",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            id = sessionId(req, s);
          prune();
          return {
            allowed:
              configured &&
              !!db
                .prepare(
                  "SELECT 1 FROM helm_push_subscriptions WHERE session_id=? AND person_id=?",
                )
                .get(id, s.actor!.id),
          };
        }),
      ),
    );
    app.post(
      "/api/push/subscribe",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            session = sessionId(req, s);
          if (!configured)
            throw new DomainError(
              503,
              "Notifications need approved server configuration.",
            );
          const parsed = input.safeParse(req.body);
          if (!parsed.success)
            throw new DomainError(
              400,
              "Use a supported browser push subscription.",
            );
          prune();
          const id = hash(parsed.data.endpoint),
            old = db
              .prepare("SELECT * FROM helm_push_subscriptions WHERE id=?")
              .get(id) as Saved | undefined;
          if (
            old &&
            (old.person_id !== s.actor!.id || old.session_id !== session)
          )
            throw new DomainError(
              409,
              "Disable notifications on this device before connecting another account.",
            );
          db.prepare(
            "INSERT INTO helm_push_subscriptions(id,person_id,session_id,body) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
          ).run(id, s.actor!.id, session, seal(parsed.data));
          db.prepare(
            "UPDATE helm_push_subscriptions SET selected_at=? WHERE id=?",
          ).run(now().getTime(), id);
          return { subscribed: true };
        }),
      ),
    );
    app.post(
      "/api/push/unsubscribe",
      route((req) =>
        exclusive(async () => {
          const s = await snapshot(req),
            session = sessionId(req, s);
          const parsed = z
            .object({ endpoint: z.string().max(2000) })
            .strict()
            .safeParse(req.body);
          if (!parsed.success)
            throw new DomainError(400, "A device subscription is required.");
          db.prepare(
            "DELETE FROM helm_push_subscriptions WHERE id=? AND person_id=? AND session_id=?",
          ).run(hash(parsed.data.endpoint), s.actor!.id, session);
          return { subscribed: false };
        }),
      ),
    );
    app.post(
      "/api/push/test",
      route(async (req) => {
        const rows = await exclusive(async () => {
          const s = await snapshot(req),
            session = sessionId(req, s);
          prune();
          if (!configured)
            throw new DomainError(
              503,
              "Notifications need approved server configuration.",
            );
          const { endpoint } = deviceInput.parse({
            endpoint: req.body?.endpoint ?? null,
          });
          const rows = db
            .prepare(
              "SELECT * FROM helm_push_subscriptions WHERE session_id=? AND person_id=?",
            )
            .all(session, s.actor!.id) as Saved[];
          return endpoint
            ? rows.filter((row) => row.id === hash(endpoint))
            : rows;
        });
        const chosen = rows.sort((a, b) => b.selected_at - a.selected_at)[0];
        const sent = chosen ? (await deliver(chosen)) === "sent" : false;
        return { sent };
      }),
    );
  }
  async function revokeRequest(
    req: Request,
    snapshot: AuthorizedStudioSnapshot,
  ) {
    if (!snapshot.actor) return;
    const session = sessionId(req, snapshot);
    db.prepare("DELETE FROM helm_push_subscriptions WHERE session_id=?").run(
      session,
    );
  }
  async function afterAction(receipt: Receipt) {
    await exclusive(() =>
      notifications.recordChange(read(), undefined, undefined, receipt),
    );
  }
  return {
    mount,
    revokeRequest,
    afterAction,
    prune,
    configured,
    notifications,
  };
}
