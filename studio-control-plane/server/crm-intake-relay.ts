import express from "express";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  captureIntakeSchema,
  type CaptureIntakeInput,
} from "./crm-capture-schemas.js";
import { captureRelayOutcome } from "../shared/capture-state.js";
const str = (value: unknown, max = 500) =>
  typeof value === "string" ? value.slice(0, max) : "";
const nativeSchema = z
  .object({
    triggerEvent: z.string().max(100),
    createdAt: z.iso.datetime({ offset: true }),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();
export function verifyCalcomSignature(
  raw: Buffer,
  secret: string,
  signature: string,
) {
  const value = signature.replace(/^sha256=/, "");
  if (!/^[0-9a-f]{64}$/i.test(value)) return false;
  return timingSafeEqual(
    createHmac("sha256", secret).update(raw).digest(),
    Buffer.from(value, "hex"),
  );
}
export function normalizeCalcomBooking(
  raw: unknown,
  externalId: string,
  eventId: string,
  previous?: CaptureIntakeInput,
): CaptureIntakeInput | null {
  const native = nativeSchema.parse(raw);
  const type = (
    {
      BOOKING_CREATED: "booking.created",
      BOOKING_RESCHEDULED: "booking.rescheduled",
      BOOKING_CANCELLED: "booking.cancelled",
    } as const
  )[native.triggerEvent as "BOOKING_CREATED"];
  // Cal.com MEETING_ENDED runs at the scheduled end, independent of attendance.
  if (!type) return null;
  const p = native.payload ?? {};
  if (p.hideCalendarEventDetails === true || Number(p.seatsPerTimeSlot) > 0)
    return null;
  const attendees = z
    .array(
      z
        .object({
          email: z.email().max(254),
          name: z.string().max(200).optional(),
        })
        .passthrough(),
    )
    .min(1)
    .max(30)
    .parse(p.attendees);
  const responses = (
    p.responses && typeof p.responses === "object" ? p.responses : {}
  ) as Record<string, { value?: unknown; isHidden?: boolean }>;
  const answer = (key: string, max = 500) =>
    responses[key]?.isHidden === true ? "" : str(responses[key]?.value, max);
  const guest = attendees[0]!;
  const metadata = (
    p.metadata && typeof p.metadata === "object" ? p.metadata : {}
  ) as Record<string, unknown>;
  const notes =
    p.hideCalendarNotes === true
      ? ""
      : answer("notes", 12000) ||
        answer("message", 12000) ||
        answer("problem", 12000) ||
        str(p.additionalNotes, 12000);
  const campaign = Object.fromEntries(
    [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
    ].flatMap((key) =>
      typeof metadata[key] === "string" ? [[key, str(metadata[key], 300)]] : [],
    ),
  );
  return captureIntakeSchema.parse({
    eventId,
    externalId,
    type,
    occurredAt: native.createdAt,
    email: guest.email,
    name: guest.name ?? previous?.name ?? "",
    company: answer("company", 200) || previous?.company || "",
    subject: str(p.title, 500) || previous?.subject || "Discovery booking",
    content:
      p.hideCalendarNotes === true ? "" : notes || previous?.content || "",
    participants: attendees.map((attendee) => attendee.email),
    referrer: answer("referrer") || previous?.referrer || "",
    campaign: Object.keys(campaign).length
      ? campaign
      : (previous?.campaign ?? {}),
    meetingStartsAt: str(p.startTime) || previous?.meetingStartsAt || null,
    meetingEndsAt: str(p.endTime) || previous?.meetingEndsAt || null,
    ownerId: previous?.ownerId ?? null,
    responseDueAt: previous?.responseDueAt ?? null,
  });
}
export function createCrmIntakeRelay({
  db,
  nativeSecret,
  helmSigningSecret,
  helmOrigin,
  now = () => new Date(),
  fetchImpl = fetch,
}: {
  db: DatabaseSync;
  nativeSecret: string;
  helmSigningSecret: string;
  helmOrigin: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}) {
  if (nativeSecret.length < 32 || helmSigningSecret.length < 32)
    throw Error("Relay signing secrets must have at least 32 characters.");
  const target = new URL(helmOrigin);
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    target.pathname !== "/"
  )
    throw Error("The relay requires a plain HTTPS Helm origin.");
  db.exec(
    `CREATE TABLE IF NOT EXISTS crm_relay_alias(uid TEXT PRIMARY KEY,root_uid TEXT NOT NULL);CREATE TABLE IF NOT EXISTS crm_relay_booking(root_uid TEXT PRIMARY KEY,body TEXT NOT NULL,occurred_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS crm_relay_delivery(event_id TEXT PRIMARY KEY,body TEXT NOT NULL,received_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '');`,
  );
  let stopped = false,
    running = false;
  const abort = new AbortController();
  const existing = (uid: string) =>
    (
      db.prepare("SELECT root_uid FROM crm_relay_alias WHERE uid=?").get(uid) as
        | { root_uid: string }
        | undefined
    )?.root_uid;
  function accept(raw: Buffer, signature: string) {
    if (stopped) return { status: 503, error: "The relay is stopping." };
    if (raw.length > 128000)
      return { status: 413, error: "The webhook is too large." };
    if (!verifyCalcomSignature(raw, nativeSecret, signature))
      return { status: 401, error: "The Cal.com signature is invalid." };
    let native: z.infer<typeof nativeSchema>;
    try {
      native = nativeSchema.parse(JSON.parse(raw.toString("utf8")));
    } catch {
      return { status: 400, error: "The Cal.com webhook is unreadable." };
    }
    const when = Date.parse(native.createdAt);
    if (
      when > now().getTime() + 300000 ||
      when < now().getTime() - 7 * 86400000
    )
      return {
        status: 401,
        error: "The webhook is outside the seven-day delivery window.",
      };
    if (
      !["BOOKING_CREATED", "BOOKING_RESCHEDULED", "BOOKING_CANCELLED"].includes(
        native.triggerEvent,
      )
    )
      return { status: 202, ignored: true };
    const p = native.payload ?? {},
      uid = str(p.uid, 300),
      priorUid = str(p.rescheduleUid, 300);
    if (!uid) return { status: 400, error: "The booking UID is missing." };
    const eventId = `cal-${createHash("sha256").update(raw).digest("hex")}`;
    if (
      db
        .prepare("SELECT event_id FROM crm_relay_delivery WHERE event_id=?")
        .get(eventId)
    )
      return { status: 200, duplicate: true };
    const root = existing(priorUid) || priorUid || existing(uid) || uid;
    const currentRoot = existing(uid);
    if (currentRoot && currentRoot !== root)
      return {
        status: 409,
        error:
          "Booking aliases conflict. Reconcile this booking before retrying.",
      };
    const previous = db
      .prepare(
        "SELECT body,occurred_at FROM crm_relay_booking WHERE root_uid=?",
      )
      .get(root) as { body: string; occurred_at: string } | undefined;
    let envelope: CaptureIntakeInput | null;
    try {
      envelope = normalizeCalcomBooking(
        native,
        root,
        eventId,
        previous ? JSON.parse(previous.body) : undefined,
      );
    } catch {
      return {
        status: 400,
        error: "The booking fields could not be normalized.",
      };
    }
    if (!envelope) return { status: 202, ignored: true };
    const body = JSON.stringify(envelope);
    if (Buffer.byteLength(body) > 32000)
      return { status: 413, error: "The normalized booking is too large." };
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const alias of [uid, priorUid].filter(Boolean))
        db.prepare(
          "INSERT OR IGNORE INTO crm_relay_alias(uid,root_uid) VALUES(?,?)",
        ).run(alias, root);
      if (!previous || previous.occurred_at <= envelope.occurredAt)
        db.prepare(
          "INSERT INTO crm_relay_booking(root_uid,body,occurred_at) VALUES(?,?,?) ON CONFLICT(root_uid) DO UPDATE SET body=excluded.body,occurred_at=excluded.occurred_at",
        ).run(root, body, envelope.occurredAt);
      db.prepare(
        "INSERT INTO crm_relay_delivery(event_id,body,received_at) VALUES(?,?,?)",
      ).run(eventId, body, now().toISOString());
      db.exec("COMMIT");
    } catch {
      db.exec("ROLLBACK");
      return {
        status: 500,
        error: "The webhook could not be stored. Retry delivery.",
      };
    }
    return { status: 202, queued: true };
  }
  async function flush() {
    if (stopped || running) return;
    running = true;
    try {
      const jobs = db
        .prepare(
          "SELECT event_id,body,attempts FROM crm_relay_delivery WHERE state='pending' AND next_at<=? ORDER BY received_at,event_id LIMIT 20",
        )
        .all(now().getTime()) as {
        event_id: string;
        body: string;
        attempts: number;
      }[];
      for (const job of jobs) {
        if (stopped) break;
        const timestamp = String(Math.floor(now().getTime() / 1000)),
          signature = createHmac("sha256", helmSigningSecret)
            .update(timestamp + "." + job.body)
            .digest("hex");
        try {
          const response = await fetchImpl(
            `${target.origin}/api/crm/capture/intake/calcom`,
            {
              method: "POST",
              redirect: "error",
              signal: AbortSignal.any([
                abort.signal,
                AbortSignal.timeout(15000),
              ]),
              headers: {
                "Content-Type": "application/json",
                "X-Helm-Timestamp": timestamp,
                "X-Helm-Signature": `sha256=${signature}`,
              },
              body: job.body,
            },
          );
          void response.body?.cancel();
          if (stopped) break;
          const delivery = captureRelayOutcome({
            type: "response",
            ok: response.ok,
            status: response.status,
          });
          if (delivery === "delivered")
            db.prepare(
              "UPDATE crm_relay_delivery SET state='delivered',body='',attempts=attempts+1,last_error='' WHERE event_id=?",
            ).run(job.event_id);
          else
            db.prepare(
              "UPDATE crm_relay_delivery SET state=?,attempts=attempts+1,next_at=?,last_error=? WHERE event_id=?",
            ).run(
              delivery,
              now().getTime() +
                Math.min(3600, 30 * 2 ** Math.min(job.attempts, 7)) * 1000,
              `Helm intake returned HTTP ${response.status}.`,
              job.event_id,
            );
        } catch {
          if (!stopped)
            db.prepare(
              "UPDATE crm_relay_delivery SET state=?,attempts=attempts+1,next_at=?,last_error='Helm intake is unavailable; delivery will retry.' WHERE event_id=?",
            ).run(
              captureRelayOutcome({ type: "network-error" }),
              now().getTime() +
                Math.min(3600, 30 * 2 ** Math.min(job.attempts, 7)) * 1000,
              job.event_id,
            );
        }
      }
      if (!stopped) {
        db.prepare(
          "DELETE FROM crm_relay_delivery WHERE state='delivered' AND received_at<?",
        ).run(new Date(now().getTime() - 8 * 86400000).toISOString());
        const cutoff = new Date(now().getTime() - 90 * 86400000).toISOString();
        db.prepare(
          "DELETE FROM crm_relay_alias WHERE root_uid IN (SELECT root_uid FROM crm_relay_booking WHERE occurred_at<?)",
        ).run(cutoff);
        db.prepare("DELETE FROM crm_relay_booking WHERE occurred_at<?").run(
          cutoff,
        );
      }
    } finally {
      running = false;
    }
  }
  const app = express();
  app.disable("x-powered-by");
  app.post(
    "/webhooks/calcom",
    express.raw({ type: "application/json", limit: "128kb" }),
    (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        res.status(415).json({ error: "Send application/json." });
        return;
      }
      const { status, ...body } = accept(
        req.body,
        req.get("x-cal-signature-256") ?? "",
      );
      res.status(status).json(body);
      void flush();
    },
  );
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(413)
        .json({
          error: "The webhook could not be read within the payload limit.",
        });
    },
  );
  return {
    app,
    accept,
    flush,
    status: () =>
      db
        .prepare(
          "SELECT state,COUNT(*) AS count FROM crm_relay_delivery GROUP BY state",
        )
        .all(),
    close() {
      stopped = true;
      abort.abort();
    },
  };
}
