import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Request } from "express";
import { z } from "zod";
import { DomainError } from "./domain.js";
import type { AuthorizedStudioSnapshot } from "./studio-change.js";
import type { Person, Receipt, StudioState } from "../shared/types.js";
import {
  defaultNotificationPreferences,
  notificationCategories,
  notificationLocalTime,
  nextNotificationTime,
  nextNotificationWorkday,
  type NotificationPreferences,
  type NotificationItem,
} from "../shared/notifications.js";
import {
  changeNotificationIntents,
  notificationIntent,
  notificationRecord,
  notificationVersion,
  scheduledNotificationIntents,
  type NotificationIntent,
  type NotificationKind,
} from "./notification-intents.js";
import {
  initialNotificationPushState,
  notificationBatchTransition,
  notificationInteraction,
  notificationPushTransition,
  notificationUnread,
  type BatchState,
  type NotificationPushState,
} from "./infrastructure-state.js";

type Gate = <T>(work: () => T | Promise<T>) => Promise<T>;
type Row = {
  id: string;
  person_id: string;
  body: string;
  created_at: number;
  expires_at: number;
  due_at: number;
  push_state: NotificationPushState;
  batch_id: string | null;
  displayed_at: number | null;
  opened_at: number | null;
  acknowledged_at: number | null;
  snoozed_until: number | null;
  explicit: number;
};
export const notificationPushTexts: Record<NotificationKind, string> = {
  review: "There’s work ready for your review.",
  feedback: "Feedback is ready on your work.",
  approved: "Your work has been approved.",
  mention: "A teammate mentioned you.",
  comment: "A teammate commented on your work.",
  unassigned: "One of your assignments moved to a teammate.",
  assigned: "You have a new assignment.",
  "plan-changed": "A plan affecting your work has changed.",
  blocked: "A blocker affecting your work needs attention.",
  unblocked: "A blocker on your work has been cleared.",
  due: "A due date for your work is coming up.",
  "planned-review": "You have a planned review coming up.",
  meeting: "A meeting on your calendar is starting soon.",
  "returned-time": "Your time was returned with feedback.",
  "time-off-request": "A time off request is waiting for your review.",
  "time-off-decision": "There is an update on your time off.",
  "follow-up-due": "You have a CRM follow-up due.",
  "time-edited": "A manager changed your time.",
  "forgotten-timer": "Your timer is still running.",
  "no-time": "No time has been logged for the day.",
};
export const notificationCategorySummaries: Record<
  (typeof notificationCategories)[number],
  string
> = {
  reviews: "reviews and feedback",
  mentions: "mentions and comments from teammates",
  changes: "changes to your work",
  blockers: "blocker updates",
  deadlines: "upcoming dates",
  meetings: "meeting reminders",
  progress: "approved work",
  time: "time updates and reminders",
  relationships: "CRM follow-ups",
};
type Batch = {
  id: string;
  person_id: string;
  subscription_id: string;
  item_ids: string;
  status: BatchState;
  attempts: number;
  next_at: number;
  lease_until: number;
  budget_day: string;
  explicit: number;
  shown_at: number | null;
};
type Transport = {
  select(personId: string): string | null;
  send(
    subscriptionId: string,
    personId: string,
    batchId: string,
  ): Promise<"sent" | "retry" | "gone" | "deferred">;
};
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const preferencesSchema = z
  .object({
    mode: z.enum(["important", "summary", "off"]),
    timeZone: z
      .string()
      .max(100)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }),
    workingDays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length),
    workStart: clock,
    workEnd: clock,
    summaryTime: clock,
    pausedUntil: z.string().datetime().nullable(),
    categories: z
      .object({
        ...(Object.fromEntries(
          notificationCategories
            .filter((category) => category !== "relationships")
            .map((category) => [category, z.boolean()]),
        ) as Record<
          Exclude<(typeof notificationCategories)[number], "relationships">,
          z.ZodBoolean
        >),
        relationships: z.boolean().default(true),
      })
      .strict(),
  })
  .strict()
  .refine(
    (value) =>
      value.workStart < value.workEnd &&
      (value.mode !== "summary" ||
        (value.summaryTime >= value.workStart &&
          value.summaryTime < value.workEnd)),
    "Choose a work window and a summary time within it.",
  );
const iso = (value: number | null) =>
  value === null ? null : new Date(value).toISOString();
const decode = (row: Row) => JSON.parse(row.body) as NotificationIntent;
export function createNotifications({
  db,
  read,
  now,
  exclusive,
  transport,
  isFocused = () => false,
}: {
  db: DatabaseSync;
  read: () => StudioState;
  now: () => Date;
  exclusive: Gate;
  transport: Transport;
  isFocused?: (personId: string) => boolean;
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS helm_notification_preferences(person_id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_notification_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS helm_notifications(id TEXT PRIMARY KEY,event_key TEXT NOT NULL UNIQUE,person_id TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,due_at INTEGER NOT NULL,push_state TEXT NOT NULL,batch_id TEXT,displayed_at INTEGER,opened_at INTEGER,acknowledged_at INTEGER,snoozed_until INTEGER,explicit INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS helm_notifications_person ON helm_notifications(person_id,created_at);
    CREATE INDEX IF NOT EXISTS helm_notifications_due ON helm_notifications(push_state,due_at);
    CREATE TABLE IF NOT EXISTS helm_notification_batches(id TEXT PRIMARY KEY,person_id TEXT NOT NULL,subscription_id TEXT NOT NULL,item_ids TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,lease_until INTEGER NOT NULL DEFAULT 0,budget_day TEXT NOT NULL,explicit INTEGER NOT NULL DEFAULT 0,shown_at INTEGER);
    CREATE INDEX IF NOT EXISTS helm_notification_batch_due ON helm_notification_batches(status,next_at);`);
  const background = new AsyncResource("HelmNotifications");
  let timer: NodeJS.Timeout | undefined,
    running: Promise<void> | null = null,
    closed = false;
  function preferences(
    personId: string,
    state = read(),
  ): NotificationPreferences {
    const saved = db
      .prepare(
        "SELECT body FROM helm_notification_preferences WHERE person_id=?",
      )
      .get(personId) as { body: string } | undefined;
    return saved
      ? preferencesSchema.parse(JSON.parse(saved.body))
      : defaultNotificationPreferences(state.studio.timezone);
  }
  function atomic<T>(fn: () => T): T {
    db.exec("SAVEPOINT notification_change");
    try {
      const result = fn();
      db.exec("RELEASE notification_change");
      return result;
    } catch (error) {
      db.exec("ROLLBACK TO notification_change; RELEASE notification_change");
      throw error;
    }
  }
  function enqueue(intent: NotificationIntent, state: StudioState) {
    if (
      db
        .prepare("SELECT 1 FROM helm_notifications WHERE event_key=?")
        .get(intent.key)
    )
      return;
    const actor = state.people.find((p) => p.id === intent.personId);
    if (!actor || !notificationRecord(intent, state, actor)?.active) return;
    const prefs = preferences(actor.id, state),
      enabled =
        intent.push &&
        prefs.mode !== "off" &&
        prefs.categories[intent.category];
    let due = nextNotificationTime(
      new Date(intent.createdAt + (intent.immediate ? 0 : 10 * 60000)),
      prefs,
      prefs.mode === "summary",
    );
    if (enabled && !intent.immediate && prefs.mode === "important") {
      // Subsequent events join the first event's window instead of starting a new interruption.
      const pending = db
        .prepare(
          "SELECT min(due_at) due FROM helm_notifications WHERE person_id=? AND push_state='pending' AND batch_id IS NULL AND explicit=0 AND due_at>=?",
        )
        .get(actor.id, intent.createdAt) as { due: number | null };
      if (pending.due !== null) due = Math.min(due, pending.due);
    }
    db.prepare(
      "INSERT OR IGNORE INTO helm_notifications(id,event_key,person_id,body,created_at,expires_at,due_at,push_state) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      randomUUID(),
      intent.key,
      actor.id,
      JSON.stringify(intent),
      intent.createdAt,
      intent.expiresAt,
      due,
      initialNotificationPushState(enabled),
    );
  }
  function recordChange(
    state: StudioState,
    before: string | undefined,
    actorId: string | undefined,
    receipt: Receipt,
  ) {
    if (
      !/^(assignment\.(submit|review|comment|create|update)|week\.return|time-off\.(save|decide|cancel)|time\.(create|update|delete|bulk|sheet\.set|restore|import\.batch))$/.test(
        receipt.action,
      )
    )
      return;
    // Called inside the workspace transaction: business change and notification either both commit or neither does.
    for (const intent of changeNotificationIntents(
      state,
      before ? (JSON.parse(before) as StudioState) : undefined,
      actorId,
      receipt,
    )) {
      if (
        [
          "assigned",
          "unassigned",
          "plan-changed",
          "blocked",
          "unblocked",
        ].includes(intent.kind)
      )
        intent.key += ":" + receipt.id;
      enqueue(intent, state);
    }
  }
  function scan() {
    const state = read(),
      at = now(),
      first = !db
        .prepare("SELECT 1 FROM helm_notification_meta WHERE key='initialized'")
        .get(),
      firstFollowUps = !db
        .prepare(
          "SELECT 1 FROM helm_notification_meta WHERE key='crm-follow-ups-initialized'",
        )
        .get();
    atomic(() => {
      for (const actor of state.people.filter((p) => p.active !== false)) {
        const prefs = preferences(actor.id, state);
        if (first) {
          for (const review of state.reviews.filter(
            (r) =>
              r.status === "Pending" &&
              r.reviewerId === actor.id &&
              r.submittedBy !== actor.id,
          )) {
            const intent = notificationIntent(
              "review",
              "task",
              review.assignmentId,
              actor.id,
              review.id,
              Date.parse(review.submittedAt),
              false,
            );
            intent.expiresAt = at.getTime() + 30 * 86400000;
            enqueue(intent, state);
          }
          for (const task of state.assignments.filter(
            (t) =>
              t.blocker &&
              (t.makerId === actor.id ||
                state.projects.find((p) => p.id === t.projectId)
                  ?.deliveryOwnerId === actor.id),
          ))
            enqueue(
              notificationIntent(
                "blocked",
                "task",
                task.id,
                actor.id,
                notificationVersion(task.blocker),
                at.getTime(),
                false,
              ),
              state,
            );
        }
        for (const intent of scheduledNotificationIntents(
          state,
          actor,
          at,
          prefs.timeZone,
          prefs.workingDays,
        )) {
          if (first || (firstFollowUps && intent.entityType === "follow-up"))
            intent.push = false;
          enqueue(intent, state);
        }
      }
      db.prepare(
        "INSERT OR IGNORE INTO helm_notification_meta(key,value) VALUES('initialized','1'),('crm-follow-ups-initialized','1')",
      ).run();
      for (const row of db
        .prepare("SELECT * FROM helm_notifications WHERE expires_at<?")
        .all(at.getTime() - 30 * 86400000) as Row[]) {
        const intent = decode(row),
          actor = state.people.find((p) => p.id === row.person_id);
        // Retain a dedupe tombstone while an overdue action is unchanged. Pruning must not send it again.
        if (
          intent.entityType === "follow-up" &&
          actor &&
          notificationRecord(intent, state, actor)?.active
        )
          continue;
        db.prepare("DELETE FROM helm_notifications WHERE id=?").run(row.id);
      }
      db.prepare(
        "DELETE FROM helm_notification_batches WHERE next_at<? AND status NOT IN ('sending','retry')",
      ).run(at.getTime() - 60 * 86400000);
    });
  }
  function live(row: Row, state: StudioState) {
    const actor = state.people.find(
        (p) => p.id === row.person_id && p.active !== false,
      ),
      intent = decode(row);
    const record = actor && notificationRecord(intent, state, actor);
    const newer =
      [
        "assigned",
        "unassigned",
        "plan-changed",
        "blocked",
        "unblocked",
      ].includes(intent.kind) &&
      (
        db
          .prepare(
            "SELECT id FROM helm_notifications WHERE person_id=? AND json_extract(body,'$.entityId')=? AND json_extract(body,'$.kind')=? ORDER BY rowid DESC LIMIT 1",
          )
          .get(row.person_id, intent.entityId, intent.kind) as
          | { id: string }
          | undefined
      )?.id !== row.id;
    let active = !newer && !!record?.active && row.expires_at > now().getTime();
    if (
      active &&
      !row.explicit &&
      ["due", "planned-review"].includes(intent.kind)
    )
      active =
        intent.version >=
        notificationLocalTime(now(), preferences(row.person_id, state).timeZone)
          .date;
    if (!record) return null;
    let text = record.text;
    if (
      record.active &&
      ["due", "planned-review"].includes(intent.kind) &&
      intent.version <
        notificationLocalTime(now(), preferences(row.person_id, state).timeZone)
          .date
    )
      text =
        intent.kind === "due"
          ? text.replace(" is due ", " was due ")
          : text.replace(" is planned for ", " was planned for ");
    return { ...record, text, active };
  }
  function item(row: Row, state: StudioState): NotificationItem | null {
    const record = live(row, state);
    if (!record) return null;
    const intent = decode(row);
    return {
      id: row.id,
      category: intent.category,
      kind: intent.kind,
      text: record.text,
      route: record.route,
      entityId: intent.entityId,
      entityType: intent.entityType,
      actor: record.actor ?? null,
      ...(record.title ? { title: record.title } : {}),
      ...(record.context ? { context: record.context } : {}),
      ...(record.excerpt ? { excerpt: record.excerpt } : {}),
      createdAt: iso(row.created_at)!,
      displayedAt: iso(row.displayed_at),
      openedAt: iso(row.opened_at),
      acknowledgedAt: iso(row.acknowledged_at),
      snoozedUntil: iso(row.snoozed_until),
      resolved: !record.active,
    };
  }
  function feed(personId: string, state: StudioState) {
    const rows = db
      .prepare(
        "SELECT * FROM helm_notifications WHERE person_id=? ORDER BY created_at DESC,rowid DESC",
      )
      .all(personId) as Row[];
    const items = rows
      .map((row) => item(row, state))
      .filter((value): value is NotificationItem => value !== null);
    return {
      items,
      suppressedSignals: state.people.find((person) => person.id === personId)
        ? suppressedSignals(
            state,
            state.people.find((person) => person.id === personId)!,
          )
        : [],
      unread: items.filter((value) =>
        notificationUnread(value, now().getTime()),
      ).length,
    };
  }
  function viewRows(batch: Batch, state: StudioState) {
    return (JSON.parse(batch.item_ids) as string[])
      .map(
        (id) =>
          db
            .prepare(
              "SELECT * FROM helm_notifications WHERE id=? AND person_id=?",
            )
            .get(id, batch.person_id) as Row | undefined,
      )
      .filter(
        (row): row is Row =>
          !!row &&
          row.batch_id === batch.id &&
          row.push_state === "pending" &&
          !row.displayed_at &&
          !row.opened_at &&
          !row.acknowledged_at &&
          (!row.snoozed_until || row.snoozed_until <= now().getTime()) &&
          !!live(row, state)?.active,
      );
  }
  function allowed(row: Row, prefs: NotificationPreferences) {
    return (
      prefs.mode !== "off" &&
      (row.explicit === 1 || prefs.categories[decode(row).category])
    );
  }
  function claim(): Batch | null {
    return atomic(() => {
      const at = now().getTime(),
        state = read();
      db.prepare(
        "UPDATE helm_notification_batches SET status=? WHERE status='sending' AND lease_until<=?",
      ).run(notificationBatchTransition("sending", "lease-expired"), at);
      const retry = db
        .prepare(
          "SELECT * FROM helm_notification_batches WHERE status='retry' AND next_at<=? ORDER BY next_at LIMIT 1",
        )
        .get(at) as Batch | undefined;
      if (retry) {
        if (isFocused(retry.person_id)) {
          db.prepare(
            "UPDATE helm_notification_batches SET next_at=? WHERE id=?",
          ).run(at + 30000, retry.id);
          return null;
        }
        if (retry.shown_at) {
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE id=?",
          ).run(
            notificationBatchTransition("retry", "observed-shown"),
            retry.id,
          );
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE batch_id=? AND push_state='pending'",
          ).run(notificationPushTransition("pending", "delivered"), retry.id);
          return null;
        }
        const prefs = preferences(retry.person_id, state),
          rows = viewRows(retry, state).filter((row) => allowed(row, prefs));
        if (!rows.length || retry.attempts >= 5) {
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE id=?",
          ).run(
            notificationBatchTransition(
              "retry",
              rows.length ? "fail" : "cancel",
            ),
            retry.id,
          );
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE batch_id=? AND push_state='pending'",
          ).run(notificationPushTransition("pending", "suppress"), retry.id);
          return null;
        }
        const due = retry.explicit
          ? Math.max(at, prefs.pausedUntil ? Date.parse(prefs.pausedUntil) : 0)
          : nextNotificationTime(now(), prefs);
        const day = notificationLocalTime(new Date(due), prefs.timeZone).date;
        const count = (
          db
            .prepare(
              "SELECT count(*) n FROM helm_notification_batches WHERE person_id=? AND budget_day=? AND explicit=0 AND id<>? AND status IN ('sending','retry','delivered')",
            )
            .get(retry.person_id, day, retry.id) as { n: number }
        ).n;
        if (!retry.explicit && count >= (prefs.mode === "summary" ? 1 : 2)) {
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE id=?",
          ).run(notificationBatchTransition("retry", "cancel"), retry.id);
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE batch_id=? AND push_state='pending'",
          ).run(notificationPushTransition("pending", "suppress"), retry.id);
          return null;
        }
        if (due > at) {
          db.prepare(
            "UPDATE helm_notification_batches SET next_at=? WHERE id=?",
          ).run(due, retry.id);
          return null;
        }
        db.prepare(
          "UPDATE helm_notification_batches SET status=?,attempts=attempts+1,lease_until=?,budget_day=?,item_ids=? WHERE id=?",
        ).run(
          notificationBatchTransition("retry", "claim-retry"),
          at + 60000,
          day,
          JSON.stringify(rows.map((row) => row.id)),
          retry.id,
        );
        return {
          ...retry,
          attempts: retry.attempts + 1,
          item_ids: JSON.stringify(rows.map((row) => row.id)),
        };
      }
      const candidates = db
        .prepare(
          "SELECT * FROM helm_notifications WHERE push_state='pending' AND batch_id IS NULL AND due_at<=? ORDER BY due_at,created_at LIMIT 500",
        )
        .all(at) as Row[];
      for (const first of candidates) {
        if (isFocused(first.person_id)) {
          db.prepare("UPDATE helm_notifications SET due_at=? WHERE id=?").run(
            at + 30000,
            first.id,
          );
          continue;
        }
        if (
          !live(first, state)?.active ||
          first.displayed_at ||
          first.opened_at ||
          first.acknowledged_at
        ) {
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE id=?",
          ).run(
            notificationPushTransition(first.push_state, "cancel"),
            first.id,
          );
          continue;
        }
        const prefs = preferences(first.person_id, state);
        if (!allowed(first, prefs)) {
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE id=?",
          ).run(
            notificationPushTransition(first.push_state, "suppress"),
            first.id,
          );
          continue;
        }
        const due = first.explicit
          ? Math.max(at, prefs.pausedUntil ? Date.parse(prefs.pausedUntil) : 0)
          : nextNotificationTime(now(), prefs);
        if (due > at) {
          db.prepare("UPDATE helm_notifications SET due_at=? WHERE id=?").run(
            due,
            first.id,
          );
          continue;
        }
        const day = notificationLocalTime(now(), prefs.timeZone).date;
        const count = (
          db
            .prepare(
              "SELECT count(*) n FROM helm_notification_batches WHERE person_id=? AND budget_day=? AND explicit=0 AND status IN ('sending','retry','delivered')",
            )
            .get(first.person_id, day) as { n: number }
        ).n;
        if (!first.explicit && count >= (prefs.mode === "summary" ? 1 : 2)) {
          // The budget is a cap. Overflow is available in-app, not a tomorrow backlog.
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE id=?",
          ).run(
            notificationPushTransition(first.push_state, "suppress"),
            first.id,
          );
          continue;
        }
        const subscriptionId = transport.select(first.person_id);
        if (!subscriptionId) {
          db.prepare("UPDATE helm_notifications SET due_at=? WHERE id=?").run(
            at + 15 * 60000,
            first.id,
          );
          continue;
        }
        const rows = candidates.filter(
          (row) =>
            row.person_id === first.person_id &&
            row.explicit === first.explicit &&
            !row.displayed_at &&
            !row.opened_at &&
            !row.acknowledged_at &&
            (!row.snoozed_until || row.snoozed_until <= at) &&
            allowed(row, prefs) &&
            live(row, state)?.active,
        );
        const batch: Batch = {
          id: randomUUID(),
          person_id: first.person_id,
          subscription_id: subscriptionId,
          item_ids: JSON.stringify(rows.map((row) => row.id)),
          status: "sending",
          attempts: 1,
          next_at: at,
          lease_until: at + 60000,
          budget_day: day,
          explicit: first.explicit,
          shown_at: null,
        };
        db.prepare(
          "INSERT INTO helm_notification_batches(id,person_id,subscription_id,item_ids,status,attempts,next_at,lease_until,budget_day,explicit) VALUES(?,?,?,?,?,?,?,?,?,?)",
        ).run(
          batch.id,
          batch.person_id,
          subscriptionId,
          batch.item_ids,
          batch.status,
          1,
          at,
          batch.lease_until,
          day,
          batch.explicit,
        );
        for (const row of rows)
          db.prepare("UPDATE helm_notifications SET batch_id=? WHERE id=?").run(
            batch.id,
            row.id,
          );
        return batch;
      }
      return null;
    });
  }
  async function work() {
    await exclusive(() => {
      if (!closed) scan();
    });
    for (let index = 0; index < 20 && !closed; index++) {
      const batch = await exclusive(() => (closed ? null : claim()));
      if (!batch) break;
      const result = await transport.send(
        batch.subscription_id,
        batch.person_id,
        batch.id,
      );
      await exclusive(() => {
        if (closed) return;
        const current = db
          .prepare("SELECT status FROM helm_notification_batches WHERE id=?")
          .get(batch.id) as { status: string } | undefined;
        if (current?.status !== "sending") return;
        if (result === "deferred") {
          // Focus prevented a provider attempt; keep the same pending batch and
          // refund its claim, including when it was the final allowed retry.
          db.prepare(
            "UPDATE helm_notification_batches SET status='retry',attempts=max(0,attempts-1),next_at=? WHERE id=?",
          ).run(now().getTime() + 30000, batch.id);
        } else if (result === "sent") {
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE id=?",
          ).run(notificationBatchTransition("sending", "sent"), batch.id);
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE batch_id=? AND push_state='pending'",
          ).run(notificationPushTransition("pending", "delivered"), batch.id);
        } else if (result === "gone" || batch.attempts >= 5) {
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE id=?",
          ).run(notificationBatchTransition("sending", "fail"), batch.id);
          // A replacement device can receive later events; never fan this event out to other devices.
          db.prepare(
            "UPDATE helm_notifications SET push_state=? WHERE batch_id=? AND push_state='pending'",
          ).run(notificationPushTransition("pending", "suppress"), batch.id);
        } else
          db.prepare(
            "UPDATE helm_notification_batches SET status=?,next_at=? WHERE id=?",
          ).run(
            notificationBatchTransition("sending", "retry"),
            now().getTime() +
              [60000, 300000, 900000, 1800000][batch.attempts - 1]!,
            batch.id,
          );
      });
    }
  }
  function flush() {
    if (closed || running) return running ?? Promise.resolve();
    running = background.runInAsyncScope(work).finally(() => {
      running = null;
    });
    return running;
  }
  function start() {
    if (closed || timer) return;
    timer = background.runInAsyncScope(() =>
      setInterval(() => {
        void flush().catch(() => {});
      }, 30000),
    );
    timer.unref();
    void flush().catch(() => {});
  }
  function close() {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    background.emitDestroy();
  }
  function canSend(batchId: string, personId: string) {
    const batch = db
      .prepare(
        "SELECT * FROM helm_notification_batches WHERE id=? AND person_id=?",
      )
      .get(batchId, personId) as Batch | undefined;
    if (!batch || batch.status !== "sending" || isFocused(personId))
      return false;
    const state = read(),
      prefs = preferences(personId, state);
    if (prefs.pausedUntil && Date.parse(prefs.pausedUntil) > now().getTime())
      return false;
    if (!batch.explicit && nextNotificationTime(now(), prefs) > now().getTime())
      return false;
    return viewRows(batch, state).some((row) => allowed(row, prefs));
  }
  function message(
    batchId: string,
    personId: string,
    subscriptionIds: string[],
  ) {
    const batch = db
      .prepare(
        "SELECT * FROM helm_notification_batches WHERE id=? AND person_id=?",
      )
      .get(batchId, personId) as Batch | undefined;
    if (
      isFocused(personId) ||
      !batch ||
      !subscriptionIds.includes(batch.subscription_id) ||
      !["sending", "delivered", "retry"].includes(batch.status) ||
      batch.shown_at
    )
      return { allowed: false };
    const state = read(),
      prefs = preferences(personId, state);
    const rows = (JSON.parse(batch.item_ids) as string[])
      .map(
        (id) =>
          db
            .prepare(
              "SELECT * FROM helm_notifications WHERE id=? AND person_id=?",
            )
            .get(id, personId) as Row | undefined,
      )
      .filter(
        (row): row is Row =>
          !!row &&
          row.batch_id === batch.id &&
          !row.opened_at &&
          !row.displayed_at &&
          !row.acknowledged_at &&
          (!row.snoozed_until || row.snoozed_until <= now().getTime()) &&
          !!live(row, state)?.active &&
          allowed(row, prefs),
      );
    if (
      !rows.length ||
      (prefs.pausedUntil && Date.parse(prefs.pausedUntil) > now().getTime())
    )
      return { allowed: false };
    if (!batch.explicit && nextNotificationTime(now(), prefs) > now().getTime())
      return { allowed: false };
    db.prepare(
      "UPDATE helm_notification_batches SET shown_at=? WHERE id=? AND shown_at IS NULL",
    ).run(now().getTime(), batch.id);
    const kinds = new Set(rows.map((row) => decode(row).kind));
    const categories = [
      ...new Set(rows.map((row) => decode(row).category)),
    ].map((category) => notificationCategorySummaries[category]);
    const body = batch.explicit
      ? "Here’s the reminder you asked for."
      : rows.length === 1
        ? ["time-off", "time-day", "time-entry"].includes(
            decode(rows[0]!).entityType,
          )
          ? live(rows[0]!, state)!.text
          : notificationPushTexts[decode(rows[0]!).kind]
        : kinds.size === 1 && kinds.has("review")
          ? `${rows.length} items are ready for your review.`
          : `Your updates include ${categories.slice(0, 2).join(" and ")}${categories.length > 2 ? ", plus other changes" : ""}.`;
    return {
      allowed: true,
      id: batch.id,
      body,
      explicit: !!batch.explicit,
      path: `/#/notifications/${batch.id}`,
    };
  }
  function suppressedSignals(state: StudioState, actor: Person) {
    const rows = db
      .prepare(
        "SELECT * FROM helm_notifications WHERE person_id=? ORDER BY created_at DESC,rowid DESC",
      )
      .all(actor.id) as Row[];
    const seen = new Set<string>(),
      suppressed: string[] = [];
    for (const row of rows) {
      const record = live(row, state);
      if (!record?.active || seen.has(record.signalId)) continue;
      seen.add(record.signalId);
      if (
        row.acknowledged_at ||
        (decode(row).entityType === "time-off" && row.opened_at) ||
        (row.snoozed_until && row.snoozed_until > now().getTime())
      )
        suppressed.push(record.signalId);
    }
    return suppressed;
  }
  function mount(
    app: Express,
    snapshot: (req: Request) => Promise<AuthorizedStudioSnapshot>,
    requireHuman: (req: Request, snapshot: AuthorizedStudioSnapshot) => string,
  ) {
    const route =
      (
        fn: (
          req: Request,
          s: AuthorizedStudioSnapshot & { actor: Person },
        ) => unknown,
      ) =>
      async (req: Request, res: import("express").Response) => {
        try {
          const result = await exclusive(async () => {
            const s = await snapshot(req);
            requireHuman(req, s);
            return fn(req, s as AuthorizedStudioSnapshot & { actor: Person });
          });
          res.json(result);
        } catch (error) {
          res
            .status(
              error instanceof DomainError
                ? error.status
                : error instanceof z.ZodError
                  ? 422
                  : 400,
            )
            .json({
              error:
                error instanceof DomainError
                  ? error.message
                  : error instanceof z.ZodError
                    ? "Check the notification settings and try again."
                    : "The notification request could not be completed.",
            });
        }
      };
    app.get(
      "/api/notifications",
      route((_req, s) => feed(s.actor.id, s.state)),
    );
    app.get(
      "/api/notifications/preferences",
      route((_req, s) => preferences(s.actor.id, s.state)),
    );
    app.post(
      "/api/notifications/preferences",
      route((req, s) => {
        const prefs = preferencesSchema.parse(req.body);
        if (
          prefs.pausedUntil &&
          Date.parse(prefs.pausedUntil) > now().getTime() + 366 * 86400000
        )
          throw new DomainError(422, "Choose a pause within the next year.");
        return atomic(() => {
          db.prepare(
            "INSERT INTO helm_notification_preferences(person_id,body) VALUES(?,?) ON CONFLICT(person_id) DO UPDATE SET body=excluded.body",
          ).run(s.actor.id, JSON.stringify(prefs));
          db.prepare(
            "UPDATE helm_notification_batches SET status=? WHERE person_id=? AND status IN ('sending','retry') AND shown_at IS NULL",
          ).run(notificationBatchTransition("sending", "cancel"), s.actor.id);
          for (const row of db
            .prepare(
              "SELECT * FROM helm_notifications WHERE person_id=? AND push_state='pending'",
            )
            .all(s.actor.id) as Row[]) {
            if (
              row.batch_id &&
              db
                .prepare(
                  "SELECT 1 FROM helm_notification_batches WHERE id=? AND shown_at IS NOT NULL",
                )
                .get(row.batch_id)
            ) {
              db.prepare(
                "UPDATE helm_notifications SET push_state=? WHERE id=?",
              ).run(
                notificationPushTransition(row.push_state, "delivered"),
                row.id,
              );
              continue;
            }
            const due = row.explicit
              ? row.snoozed_until!
              : nextNotificationTime(
                  new Date(Math.max(now().getTime(), row.created_at + 600000)),
                  prefs,
                  prefs.mode === "summary",
                );
            db.prepare(
              "UPDATE helm_notifications SET due_at=?,push_state=?,batch_id=NULL WHERE id=?",
            ).run(
              due,
              notificationPushTransition(row.push_state, {
                type: "preferences",
                allowed: allowed(row, prefs),
              }),
              row.id,
            );
          }
          return prefs;
        });
      }),
    );
    app.post(
      "/api/notifications/seen",
      route((req, s) => {
        const input = z
          .object({
            entityType: z.enum([
              "task",
              "event",
              "week",
              "time-off",
              "follow-up",
            ]),
            entityId: z.string().min(1).max(200),
          })
          .strict()
          .parse(req.body);
        for (const row of db
          .prepare("SELECT * FROM helm_notifications WHERE person_id=?")
          .all(s.actor.id) as Row[]) {
          const intent = decode(row);
          if (
            intent.entityType === input.entityType &&
            intent.entityId === input.entityId &&
            live(row, s.state)
          )
            db.prepare(
              "UPDATE helm_notifications SET opened_at=?,snoozed_until=NULL,explicit=0,push_state=? WHERE id=?",
            ).run(
              now().getTime(),
              notificationPushTransition(row.push_state, "mark"),
              row.id,
            );
        }
        return { ok: true };
      }),
    );
    app.post(
      "/api/notifications/acknowledge-all",
      route((req, s) => {
        // Only the updates the person was looking at: anything that arrived after the list rendered stays current.
        const input = z
          .object({ ids: z.array(z.string().min(1).max(100)).min(1).max(1000) })
          .strict()
          .parse(req.body);
        const at = now().getTime(),
          ids = new Set(input.ids);
        let acknowledged = 0;
        atomic(() => {
          for (const row of db
            .prepare(
              "SELECT * FROM helm_notifications WHERE person_id=? AND acknowledged_at IS NULL",
            )
            .all(s.actor.id) as Row[]) {
            if (
              !ids.has(row.id) ||
              (row.snoozed_until && row.snoozed_until > at)
            )
              continue;
            const value = item(row, s.state);
            if (!value || value.resolved) continue;
            db.prepare(
              "UPDATE helm_notifications SET acknowledged_at=?,snoozed_until=NULL,explicit=0,push_state=? WHERE id=?",
            ).run(
              at,
              notificationPushTransition(row.push_state, "mark"),
              row.id,
            );
            acknowledged++;
          }
        });
        return { acknowledged };
      }),
    );
    app.post(
      "/api/notifications/restore",
      route((req, s) => {
        // Undo for Done. Delivery state is left as it was, so a restored update never pushes again.
        const input = z
          .object({ ids: z.array(z.string().min(1).max(100)).min(1).max(1000) })
          .strict()
          .parse(req.body);
        const ids = new Set(input.ids);
        let restored = 0;
        atomic(() => {
          for (const row of db
            .prepare(
              "SELECT * FROM helm_notifications WHERE person_id=? AND acknowledged_at IS NOT NULL",
            )
            .all(s.actor.id) as Row[]) {
            if (!ids.has(row.id) || !item(row, s.state)) continue;
            db.prepare(
              "UPDATE helm_notifications SET acknowledged_at=NULL WHERE id=?",
            ).run(row.id);
            restored++;
          }
        });
        return { restored };
      }),
    );
    app.get(
      "/api/notifications/delivery/:id",
      route((req, s) => {
        const batch = db
          .prepare(
            "SELECT * FROM helm_notification_batches WHERE id=? AND person_id=?",
          )
          .get(String(req.params.id), s.actor.id) as Batch | undefined;
        if (!batch)
          throw new DomainError(404, "This update is no longer available.");
        const items = (JSON.parse(batch.item_ids) as string[])
          .map(
            (id) =>
              db
                .prepare(
                  "SELECT * FROM helm_notifications WHERE id=? AND person_id=?",
                )
                .get(id, s.actor.id) as Row | undefined,
          )
          .filter((row): row is Row => !!row)
          .map((row) => item(row, s.state))
          .filter((value): value is NotificationItem => !!value);
        return { items };
      }),
    );
    app.post(
      "/api/notifications/:id/:action",
      route((req, s) => {
        const row = db
          .prepare(
            "SELECT * FROM helm_notifications WHERE id=? AND person_id=?",
          )
          .get(String(req.params.id), s.actor.id) as Row | undefined;
        const value = row && item(row, s.state);
        if (!row || !value)
          throw new DomainError(404, "This update is no longer available.");
        const action = notificationInteraction(String(req.params.action));
        if (action?.kind === "snooze") {
          if (value.resolved)
            throw new DomainError(409, "This update is no longer current.");
          const input = z
            .object({
              until: z.string().datetime().optional(),
              nextWorkday: z.boolean().optional(),
            })
            .strict()
            .refine((v) => Boolean(v.until) !== Boolean(v.nextWorkday))
            .parse(req.body);
          const until = input.nextWorkday
            ? nextNotificationWorkday(now(), preferences(s.actor.id, s.state))
            : Date.parse(input.until!);
          if (
            until < now().getTime() + 60000 ||
            until > now().getTime() + 30 * 86400000 ||
            until >= row.expires_at
          )
            throw new DomainError(
              422,
              "Choose a reminder at least a minute from now and before this update expires.",
            );
          db.prepare(
            "UPDATE helm_notifications SET snoozed_until=?,due_at=?,explicit=1,batch_id=NULL,displayed_at=NULL,opened_at=NULL,acknowledged_at=NULL,push_state=? WHERE id=?",
          ).run(
            until,
            until,
            notificationPushTransition(row.push_state, "snooze"),
            row.id,
          );
        } else if (action?.kind === "mark") {
          z.object({}).strict().parse(req.body);
          const field = action.field;
          db.prepare(
            `UPDATE helm_notifications SET ${field}=COALESCE(${field},?),push_state=?${action.clearReminder ? ",snoozed_until=NULL,explicit=0" : ""} WHERE id=?`,
          ).run(
            now().getTime(),
            notificationPushTransition(row.push_state, "mark"),
            row.id,
          );
        } else
          throw new DomainError(
            404,
            "That notification action is unavailable.",
          );
        return item(
          db
            .prepare("SELECT * FROM helm_notifications WHERE id=?")
            .get(row.id) as Row,
          s.state,
        );
      }),
    );
  }
  return {
    preferences,
    recordChange,
    scan,
    flush,
    start,
    close,
    mount,
    feed,
    message,
    canSend,
    suppressedSignals,
  };
}
