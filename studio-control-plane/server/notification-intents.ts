import { weekStart } from "../shared/calculations.js";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.js";
import {
  relationshipFollowUps,
  type RelationshipFollowUp,
} from "../shared/follow-ups.js";
import { canApproveTimeOff, isTimeOffApprover } from "../shared/time-off.js";
import { createHash } from "node:crypto";
import { canProject, visibleState } from "./domain.js";
import type { Person, Receipt, StudioState } from "../shared/types.js";
import type { NotificationCategory } from "../shared/notifications.js";
import { dayInZone, shiftedDay } from "../shared/overview-day.js";
export type NotificationKind =
  | "review"
  | "feedback"
  | "approved"
  | "mention"
  | "comment"
  | "unassigned"
  | "assigned"
  | "plan-changed"
  | "blocked"
  | "unblocked"
  | "due"
  | "planned-review"
  | "meeting"
  | "returned-time"
  | "time-off-request"
  | "time-off-decision"
  | "follow-up-due"
  | "time-edited"
  | "forgotten-timer"
  | "no-time";
export type NotificationIntent = {
  key: string;
  personId: string;
  category: NotificationCategory;
  kind: NotificationKind;
  entityType:
    | "task"
    | "event"
    | "week"
    | "time-off"
    | "follow-up"
    | "time-entry"
    | "timer"
    | "time-day";
  entityId: string;
  version: string;
  createdAt: number;
  expiresAt: number;
  push: boolean;
  immediate?: boolean;
  /** Identifier of the person whose action caused this update. Names are resolved at read time, never stored. */
  actorId?: string;
};
export const notificationVersion = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const category: Record<NotificationKind, NotificationCategory> = {
  review: "reviews",
  feedback: "reviews",
  approved: "progress",
  mention: "mentions",
  comment: "mentions",
  unassigned: "changes",
  assigned: "changes",
  "plan-changed": "changes",
  blocked: "blockers",
  unblocked: "blockers",
  due: "deadlines",
  "planned-review": "deadlines",
  meeting: "meetings",
  "returned-time": "time",
  "time-off-request": "reviews",
  "time-off-decision": "time",
  "follow-up-due": "relationships",
  "time-edited": "time",
  "forgotten-timer": "time",
  "no-time": "time",
};
export function notificationIntent(
  kind: NotificationKind,
  entityType: NotificationIntent["entityType"],
  entityId: string,
  personId: string,
  version: string,
  at: number,
  push = true,
): NotificationIntent {
  return {
    key: [personId, kind, entityId, version].join(":"),
    personId,
    kind,
    category: category[kind],
    entityType,
    entityId,
    version,
    createdAt: at,
    expiresAt: at + 30 * 86400000,
    push,
  };
}
export function changeNotificationIntents(
  state: StudioState,
  before: StudioState | undefined,
  actorId: string | undefined,
  receipt: Receipt,
): NotificationIntent[] {
  const intents: NotificationIntent[] = [],
    at = Date.parse(receipt.createdAt);
  const add = (
    kind: NotificationKind,
    taskId: string,
    personId: string | null | undefined,
    version: string,
    push = true,
  ) => {
    if (personId && personId !== actorId)
      intents.push(
        notificationIntent(kind, "task", taskId, personId, version, at, push),
      );
  };
  if (["assignment.submit", "assignment.review"].includes(receipt.action)) {
    const review = state.reviews.find((r) => r.id === receipt.result.id),
      task = state.assignments.find((t) => t.id === review?.assignmentId);
    if (review && task)
      add(
        receipt.action === "assignment.submit"
          ? "review"
          : review.status === "Approved"
            ? "approved"
            : "feedback",
        task.id,
        receipt.action === "assignment.submit" ? task.reviewerId : task.makerId,
        review.id,
        true,
      );
  }
  const task = state.assignments.find((t) => t.id === receipt.result.id);
  if (task && receipt.action === "assignment.comment") {
    const comment = task.comments?.find(
      (c) => c.id === receipt.result.commentId,
    );
    const mentioned = new Set(comment?.mentions?.map((m) => m.personId));
    for (const personId of mentioned)
      add("mention", task.id, personId, comment!.id);
    if (comment) {
      // The people already in the conversation hear about replies in their inbox; only a direct mention can interrupt.
      const participants = new Set([
        task.makerId,
        task.reviewerId,
        ...(task.comments ?? [])
          .filter((c) => c.id !== comment.id)
          .map((c) => c.authorId),
      ]);
      for (const personId of participants)
        if (
          personId &&
          !mentioned.has(personId) &&
          personId !== comment.authorId
        )
          add("comment", task.id, personId, comment.id, false);
    }
  }
  if (
    task &&
    ["assignment.create", "assignment.update"].includes(receipt.action)
  ) {
    const old = before?.assignments.find((t) => t.id === task.id);
    if (!old || old.makerId !== task.makerId)
      add("assigned", task.id, task.makerId, receipt.id);
    if (old && old.makerId !== task.makerId)
      add("unassigned", task.id, old.makerId, receipt.id, false);
    if (
      old &&
      (old.dueDate !== task.dueDate ||
        old.reviewDate !== task.reviewDate ||
        old.reviewerId !== task.reviewerId)
    )
      for (const personId of new Set([task.makerId, task.reviewerId]))
        add(
          "plan-changed",
          task.id,
          personId,
          notificationVersion([task.dueDate, task.reviewDate, task.reviewerId]),
        );
    if (old && old.blocker !== task.blocker) {
      const project = state.projects.find((p) => p.id === task.projectId);
      if (task.blocker)
        for (const personId of new Set([
          task.makerId,
          project?.deliveryOwnerId,
        ]))
          add("blocked", task.id, personId, notificationVersion(task.blocker));
      else add("unblocked", task.id, task.makerId, receipt.id, false);
    }
  }
  if (receipt.action.startsWith("week."))
    for (const week of state.weekReviews.filter(
      (w) => w.status === "Returned",
    )) {
      const old = before?.weekReviews.find(
        (w) => w.personId === week.personId && w.weekStart === week.weekStart,
      );
      if (
        (old?.status !== "Returned" || old.reason !== week.reason) &&
        week.personId !== actorId
      )
        intents.push(
          notificationIntent(
            "returned-time",
            "week",
            week.weekStart,
            week.personId,
            notificationVersion(week.reason),
            at,
          ),
        );
    }
  if (receipt.action.startsWith("time-off.")) {
    const row = state.timeOff?.find((r) => r.id === receipt.result.id),
      old = before?.timeOff?.find((r) => r.id === row?.id);
    if (row) {
      const version = timeOffNotificationVersion(row);
      if (row.status === "Pending" && (!old || old.status !== "Pending")) {
        for (const approver of state.people.filter(
          (p) => p.id !== actorId && canApproveTimeOff(p, row),
        ))
          intents.push(
            notificationIntent(
              "time-off-request",
              "time-off",
              row.id,
              approver.id,
              version,
              at,
            ),
          );
      } else if (row.status === "Approved" && !old) {
        for (const approver of state.people.filter(
          (p) => p.id !== actorId && isTimeOffApprover(p),
        ))
          intents.push(
            notificationIntent(
              "time-off-decision",
              "time-off",
              row.id,
              approver.id,
              version,
              at,
              false,
            ),
          );
      }
      if (
        old &&
        old.status !== row.status &&
        ["Approved", "Declined", "Cancelled"].includes(row.status) &&
        row.personId !== actorId
      )
        intents.push(
          notificationIntent(
            "time-off-decision",
            "time-off",
            row.id,
            row.personId,
            version,
            at,
          ),
        );
    }
  }
  if (
    receipt.action.startsWith("time.") &&
    ![
      "time.settings.update",
      "time.favorite.toggle",
      "time.reminders.update",
    ].includes(receipt.action)
  ) {
    const previous = new Map(
        before?.timeEntries.map((entry) => [entry.id, entry]) ?? [],
      ),
      current = new Map(state.timeEntries.map((entry) => [entry.id, entry])),
      notified = new Set<string>();
    const changed = before
      ? [
          ...state.timeEntries.filter(
            (entry) =>
              JSON.stringify(previous.get(entry.id)) !== JSON.stringify(entry),
          ),
          ...before.timeEntries.filter((entry) => !current.has(entry.id)),
        ]
      : state.timeEntries.filter((entry) => entry.id === receipt.result.id);
    for (const entry of changed) {
      const key = entry.personId;
      if (entry.personId === actorId || notified.has(key)) continue;
      notified.add(key);
      const deleted = !current.has(entry.id);
      intents.push(
        notificationIntent(
          "time-edited",
          "time-entry",
          entry.id,
          entry.personId,
          (deleted ? "deleted:" + entry.date + ":" : "") + receipt.id,
          at,
        ),
      );
    }
  }
  if (actorId) for (const intent of intents) intent.actorId ??= actorId;
  return intents;
}
export const timeOffNotificationVersion = (
  r: NonNullable<StudioState["timeOff"]>[number],
) =>
  r.status === "Pending"
    ? `Pending:${r.revision}`
    : `${r.status}:${r.status === "Cancelled" ? r.updatedAt : r.decidedAt}`;
const canReadRelationships = (actor: Person) =>
  actor.active !== false && actor.type === "Employee";
/** Stable across unrelated edits, but completing a repeated action starts a new reminder occurrence. */
export function followUpNotificationVersion(
  state: StudioState,
  row: RelationshipFollowUp,
): string {
  const completion = state.followUpCompletions
    ?.filter(
      (c) => c.targetType === row.targetType && c.targetId === row.targetId,
    )
    .at(-1);
  return notificationVersion([
    row.id,
    row.ownerId,
    row.date,
    row.text,
    completion?.id ?? null,
  ]);
}
/** Current-authority projection. Never persist record titles, notes, rates or profile text in the queue. */
export function notificationRecord(
  intent: Pick<
    NotificationIntent,
    "kind" | "entityType" | "entityId" | "version" | "personId" | "actorId"
  >,
  raw: StudioState,
  actor: Person,
): (NotificationRecord & NotificationContext) | null {
  if (actor.id !== intent.personId || actor.active === false) return null;
  const state = visibleState(raw, actor);
  const record = baseNotificationRecord(intent, raw, state, actor);
  return record && withNotificationContext(record, intent, state);
}
function baseNotificationRecord(
  intent: Pick<
    NotificationIntent,
    "kind" | "entityType" | "entityId" | "version" | "personId" | "actorId"
  >,
  raw: StudioState,
  state: StudioState,
  actor: Person,
): NotificationRecord | null {
  if (intent.entityType === "time-entry") {
    const entry = state.timeEntries.find(
        (e) => e.id === intent.entityId && e.personId === actor.id,
      ),
      deletedDate = /^deleted:(\d{4}-\d{2}-\d{2}):/.exec(intent.version)?.[1];
    if (!entry && !deletedDate) return null;
    const date = entry?.date ?? deletedDate!;
    return {
      active: !deletedDate || !entry,
      text: deletedDate
        ? `A manager deleted your time for ${readableDate(date)}. Open Time to review the change.`
        : `A manager edited your time for ${readableDate(date)}. Open the entry to review its edit history.`,
      route: `time/${weekStart(date)}`,
      signalId: "time-entry:" + intent.entityId,
    };
  }
  if (intent.entityType === "timer") {
    const timer = state.timers.find(
      (t) => t.id === intent.entityId && t.personId === actor.id,
    );
    return timer
      ? {
          active: true,
          text: "Your timer is still running. Confirm when you stopped working.",
          route: "time",
          signalId: "timer:" + timer.id,
        }
      : null;
  }
  if (intent.entityType === "time-day") {
    const active =
      !state.timeEntries.some(
        (e) => e.personId === actor.id && e.date === intent.entityId,
      ) && !state.timers.some((t) => t.personId === actor.id);
    return {
      active,
      text: `No time was logged for ${readableDate(intent.entityId)}. Add any work you want to record.`,
      route: `time/${weekStart(intent.entityId)}`,
      signalId: "time-day:" + intent.entityId,
    };
  }
  if (intent.entityType === "follow-up") {
    if (intent.kind !== "follow-up-due" || !canReadRelationships(actor))
      return null;
    const current = relationshipFollowUps(raw).find(
      (row) => row.id === intent.entityId,
    );
    // A completed or inaccessible target has no pending reminder to expose.
    if (!current || current.ownerId !== actor.id) return null;
    const projected = relationshipFollowUps(state).find(
      (row) => row.id === current.id,
    );
    if (!projected) return null;
    const active = intent.version === followUpNotificationVersion(raw, current);
    return {
      active,
      text: active
        ? `Follow up with ${projected.name} · due ${readableDate(current.date)}.`
        : "This follow-up reminder is no longer current.",
      route: projected.route,
      signalId: `follow-up:${current.id}`,
    };
  }
  if (intent.entityType === "time-off") {
    const row = state.timeOff?.find((r) => r.id === intent.entityId);
    if (!row) return null;
    if (intent.kind === "time-off-request" && !canApproveTimeOff(actor, row))
      return null;
    if (
      intent.kind === "time-off-decision" &&
      row.personId !== actor.id &&
      !isTimeOffApprover(actor)
    )
      return null;
    const active =
      intent.version === timeOffNotificationVersion(row) &&
      (intent.kind !== "time-off-request" || row.status === "Pending");
    const own = row.personId === actor.id;
    const text =
      intent.kind === "time-off-request"
        ? "A time off request is waiting for your review."
        : !own
          ? "A time off update was recorded."
          : row.status === "Declined"
            ? "Your time off request was declined."
            : row.status === "Cancelled"
              ? "Your approved time off was cancelled."
              : "Your time off was approved.";
    return {
      active,
      text: active ? text : "This time off update is no longer current.",
      route: `time-off/${encodeURIComponent(row.id)}`,
      signalId: `time-off:${row.id}`,
      actorId: intent.kind === "time-off-request" ? row.personId : undefined,
    };
  }
  if (intent.entityType === "task") {
    const task = state.assignments.find((t) => t.id === intent.entityId);
    if (!task || !canProject(actor, task.projectId)) return null;
    const review = state.reviews.find(
      (r) => r.id === intent.version && r.assignmentId === task.id,
    );
    const currentReview =
      review &&
      review.version === task.version &&
      review.status !== "Superseded";
    const open = !task.abandoned && task.status !== "Done";
    const mine = task.makerId === actor.id,
      reviewer = task.reviewerId === actor.id;
    const owner =
      state.projects.find((p) => p.id === task.projectId)?.deliveryOwnerId ===
      actor.id;
    let active = true,
      text = "",
      relevant = mine || reviewer,
      actorId: string | undefined,
      excerpt: string | undefined;
    switch (intent.kind) {
      case "review":
        relevant = reviewer;
        active =
          !!currentReview &&
          review.status === "Pending" &&
          task.status === "In review" &&
          !task.abandoned;
        text = `${task.title} is ready for your review.`;
        actorId = review?.submittedBy;
        excerpt = review?.note;
        break;
      case "feedback":
        relevant = mine;
        active =
          !!currentReview && review.status === "Changes requested" && open;
        text = `Feedback is ready on ${task.title}. Changes have been requested.`;
        excerpt = review?.decisionNote;
        break;
      case "approved":
        relevant = mine;
        active =
          !!currentReview &&
          review.status === "Approved" &&
          task.status === "Done" &&
          !task.abandoned;
        text = `${task.title} is approved.`;
        break;
      case "mention": {
        const comment = task.comments?.find((c) => c.id === intent.version);
        relevant = !!comment?.mentions?.some((m) => m.personId === actor.id);
        active = relevant && !task.abandoned;
        const author = state.people.find((p) => p.id === comment?.authorId);
        text = `${author?.name ?? "A teammate"} mentioned you on ${task.title}.`;
        actorId = comment?.authorId;
        excerpt = comment?.text;
        break;
      }
      case "comment": {
        const comment = task.comments?.find((c) => c.id === intent.version);
        relevant =
          mine ||
          reviewer ||
          !!task.comments?.some(
            (c) => c.authorId === actor.id && c.id !== comment?.id,
          );
        // Reading the thread past this comment settles it; a mention still waits for a reply or Done.
        const comments = task.comments ?? [],
          read = comments.findIndex(
            (c) => c.id === task.commentReads?.[actor.id],
          );
        active =
          !!comment &&
          !task.abandoned &&
          read < comments.findIndex((c) => c.id === comment.id);
        const author = state.people.find((p) => p.id === comment?.authorId);
        text = `${author?.name ?? "A teammate"} commented on ${task.title}.`;
        actorId = comment?.authorId;
        excerpt = comment?.text;
        break;
      }
      case "unassigned": {
        relevant = true;
        active = open && !mine;
        const maker = state.people.find((p) => p.id === task.makerId);
        text = maker
          ? `${task.title} was reassigned to ${maker.name}.`
          : `${task.title} was reassigned.`;
        break;
      }
      case "assigned":
        relevant = mine;
        active = open;
        text = `${task.title} is now assigned to you.`;
        break;
      case "plan-changed":
        active =
          open &&
          intent.version ===
            notificationVersion([
              task.dueDate,
              task.reviewDate,
              task.reviewerId,
            ]);
        text = `The plan for ${task.title} has changed. Check the current dates and reviewer.`;
        break;
      case "blocked":
        relevant = mine || owner;
        active =
          open &&
          !!task.blocker &&
          intent.version === notificationVersion(task.blocker);
        text = `${task.title} is blocked. Open the task to see what is needed.`;
        break;
      case "unblocked":
        relevant = mine;
        active = open && !task.blocker;
        text = `The blocker on ${task.title} has been cleared.`;
        break;
      case "due":
        relevant = mine;
        active = open && task.dueDate === intent.version;
        text = `${task.title} is due ${readableDate(intent.version)}.`;
        break;
      case "planned-review":
        active = open && task.reviewDate === intent.version;
        text = `A review of ${task.title} is planned for ${readableDate(intent.version)}.`;
        break;
      default:
        return null;
    }
    if (!relevant) return null;
    return {
      active,
      text:
        active || intent.kind === "comment"
          ? text
          : `The update for ${task.title} is no longer current.`,
      route: `work/${encodeURIComponent(task.id)}`,
      signalId: `${intent.kind === "planned-review" ? "planned-review" : "task"}:${task.id}`,
      actorId,
      excerpt,
      title: task.title,
      projectId: task.projectId,
    };
  }
  if (intent.entityType === "event") {
    const event = state.events.find((e) => e.id === intent.entityId);
    if (
      !event ||
      !event.attendeeIds.includes(actor.id) ||
      (event.projectId && !canProject(actor, event.projectId))
    )
      return null;
    const active =
      event.status === "Scheduled" &&
      notificationVersion([event.start, event.end]) === intent.version;
    return {
      title: event.title,
      projectId: event.projectId ?? undefined,
      active,
      text: active
        ? `${event.title} starts at ${new Intl.DateTimeFormat("en-US", { timeZone: state.studio.timezone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(event.start))}.`
        : "This meeting reminder is no longer current.",
      route: `calendar/${encodeURIComponent(event.id)}`,
      signalId: `event:${event.id}`,
    };
  }
  const week = state.weekReviews.find(
    (w) => w.personId === actor.id && w.weekStart === intent.entityId,
  );
  if (!week) return null;
  const active =
    week.status === "Returned" &&
    notificationVersion(week.reason) === intent.version;
  return {
    active,
    text: active
      ? `Your time for the week of ${readableDate(week.weekStart)} was returned with feedback.`
      : "This time update is no longer current.",
    route: `time/${week.weekStart}`,
    signalId: `time:${week.weekStart}`,
  };
}
export type NotificationRecord = {
  active: boolean;
  text: string;
  route: string;
  signalId: string;
  actorId?: string;
  title?: string;
  projectId?: string;
  excerpt?: string;
};
export type NotificationContext = {
  actor: {
    id: string;
    name: string;
    initials: string;
    color: string;
    avatarUrl?: string;
  } | null;
  title?: string;
  context?: string;
  excerpt?: string;
};
const plainExcerpt = (value: string | undefined) => {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text
    ? text.length > 180
      ? text.slice(0, 177).trimEnd() + "…"
      : text
    : undefined;
};
/** Read-time context under the reader's current visibility. Nothing here is written to the queue. */
function withNotificationContext(
  record: NotificationRecord,
  intent: Pick<NotificationIntent, "actorId" | "personId">,
  state: StudioState,
): NotificationRecord & NotificationContext {
  const actorId = record.actorId ?? intent.actorId,
    person =
      actorId && actorId !== intent.personId
        ? state.people.find((p) => p.id === actorId)
        : undefined;
  const project = record.projectId
    ? state.projects.find((p) => p.id === record.projectId)
    : undefined;
  const client = project
    ? state.organizations?.find((o) => o.id === project.clientId)
    : undefined;
  return {
    ...record,
    actor: person
      ? {
          id: person.id,
          name: person.name,
          initials: person.initials,
          color: person.color,
          ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
        }
      : null,
    context: project
      ? [project.name, client?.name].filter(Boolean).join(" · ")
      : undefined,
    excerpt: record.active ? plainExcerpt(record.excerpt) : undefined,
  };
}
const readableDate = (date: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00Z`));
export function scheduledNotificationIntents(
  state: StudioState,
  actor: Person,
  at: Date,
  timeZone: string,
  workingDays: number[] = [1, 2, 3, 4, 5],
): NotificationIntent[] {
  const today = dayInZone(at, timeZone),
    tomorrow = shiftedDay(today, 1),
    result: NotificationIntent[] = [];
  const reminder = state.timeReminders?.[actor.id] ?? {
      eightHours: true,
      endOfDay: null,
      noTime: false,
    },
    studioWall = zonedDateTime(at.getTime(), state.studio.timezone),
    timer = state.timers.find((t) => t.personId === actor.id);
  if (timer) {
    if (
      reminder.eightHours &&
      at.getTime() - Date.parse(timer.startedAt) >= 8 * 3600000
    )
      result.push(
        notificationIntent(
          "forgotten-timer",
          "timer",
          timer.id,
          actor.id,
          timer.startedAt + ":eight-hours",
          at.getTime(),
        ),
      );
    const cutoff = reminder.endOfDay
      ? localTimeInstant(
          studioWall.date,
          reminder.endOfDay,
          state.studio.timezone,
        )
      : null;
    if (
      cutoff &&
      Date.parse(timer.startedAt) < Date.parse(cutoff) &&
      at.getTime() >= Date.parse(cutoff)
    )
      result.push(
        notificationIntent(
          "forgotten-timer",
          "timer",
          timer.id,
          actor.id,
          timer.startedAt + ":end-of-day:" + studioWall.date,
          at.getTime(),
        ),
      );
  }
  const studioWeekday = new Date(studioWall.date + "T12:00:00Z").getUTCDay(),
    onLeave = (state.timeOff ?? []).some(
      (r) =>
        r.personId === actor.id &&
        r.status === "Approved" &&
        r.startDate <= studioWall.date &&
        r.endDate >= studioWall.date,
    );
  if (
    workingDays.includes(studioWeekday) &&
    !onLeave &&
    !timer &&
    reminder.noTime &&
    reminder.endOfDay &&
    studioWall.time.slice(0, 5) >= reminder.endOfDay &&
    !state.timeEntries.some(
      (e) => e.personId === actor.id && e.date === studioWall.date,
    )
  )
    result.push(
      notificationIntent(
        "no-time",
        "time-day",
        studioWall.date,
        actor.id,
        studioWall.date,
        at.getTime(),
      ),
    );
  if (canReadRelationships(actor)) {
    // CRM dates belong to the studio calendar; delivery still respects each person's quiet hours.
    const studioToday = dayInZone(at, state.studio.timezone);
    for (const row of relationshipFollowUps(state)) {
      if (row.ownerId !== actor.id || row.date > studioToday) continue;
      const intent = notificationIntent(
        "follow-up-due",
        "follow-up",
        row.id,
        actor.id,
        followUpNotificationVersion(state, row),
        at.getTime(),
      );
      intent.immediate = true;
      result.push(intent);
    }
  }
  for (const task of state.assignments) {
    if (
      task.abandoned ||
      task.status === "Done" ||
      !canProject(actor, task.projectId)
    )
      continue;
    for (const [kind, date, relevant] of [
      ["due", task.dueDate, task.makerId === actor.id],
      [
        "planned-review",
        task.reviewDate,
        task.makerId === actor.id || task.reviewerId === actor.id,
      ],
    ] as const) {
      if (!date || date < today || date > tomorrow || !relevant) continue;
      const intent = notificationIntent(
        kind,
        "task",
        task.id,
        actor.id,
        date,
        at.getTime(),
      );
      // Routine eligibility ends after the recorded local day; a chosen reminder can still follow it.
      intent.immediate = true;
      result.push(intent);
    }
  }
  for (const event of state.events) {
    if (
      event.status !== "Scheduled" ||
      event.allDay ||
      !event.attendeeIds.includes(actor.id) ||
      (event.projectId && !canProject(actor, event.projectId))
    )
      continue;
    const start = Date.parse(event.start),
      due = start - 10 * 60000;
    if (at.getTime() < due || at.getTime() >= start) continue;
    const intent = notificationIntent(
      "meeting",
      "event",
      event.id,
      actor.id,
      notificationVersion([event.start, event.end]),
      at.getTime(),
    );
    intent.expiresAt = start;
    intent.immediate = true;
    result.push(intent);
  }
  return result;
}
