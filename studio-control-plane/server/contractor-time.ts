import { createHash, randomUUID } from "node:crypto";
import type { Person, StudioState, TimeEntry, Timer } from "../shared/types.js";
import type {
  PendingTimeInterval,
  TimeDisplaySnapshot,
} from "../shared/work-attribution.js";
import { operationalReview, safeWorkflowText } from "./operational-review.js";
import { pendingIntersectsWeek } from "../shared/time-review.js";
export { pendingIntersectsWeek } from "../shared/time-review.js";

export const CONTRACTOR_TIME_SCHEMA_VERSION = 23;
export const isTimeManager = (person: Person) =>
  person.active !== false &&
  person.type !== "Contractor" &&
  ["Partner", "Operations"].includes(person.role);
const permitted = (person: Person, projectId: string | null) =>
  person.active !== false &&
  (person.type !== "Contractor" ||
    (projectId !== null && person.projectIds.includes(projectId)));
function dayAt(value: string, timezone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(value));
  } catch {
    return value.slice(0, 10);
  }
}
export function splitCapturedInterval(
  start: number,
  end: number,
  timezone: string,
) {
  const parts: { date: string; hours: number }[] = [];
  let cursor = start;
  while (cursor < end) {
    const date = dayAt(new Date(cursor).toISOString(), timezone);
    let boundary = end;
    if (dayAt(new Date(end - 1).toISOString(), timezone) !== date) {
      let low = cursor,
        high = end;
      while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (dayAt(new Date(mid).toISOString(), timezone) === date) low = mid;
        else high = mid;
      }
      boundary = high;
    }
    parts.push({ date, hours: (boundary - cursor) / 3600000 });
    cursor = boundary;
  }
  return parts;
}
/** Labels are taken only from the same content-bound publication visible to the worker. */
export function captureTimeDisplay(
  state: StudioState,
  target: Pick<Timer, "projectId" | "assignmentId">,
  at: string,
): TimeDisplaySnapshot {
  const project = state.projects.find((p) => p.id === target.projectId),
    task = state.assignments.find((t) => t.id === target.assignmentId);
  const projectName = project
    ? operationalReview(state, "projects", project)?.fields.name
    : undefined;
  const taskTitle = task
    ? operationalReview(state, "assignments", task)?.fields.title
    : undefined;
  return {
    projectName:
      projectName && safeWorkflowText(projectName)
        ? projectName
        : target.projectId
          ? "Former project"
          : "No project (internal)",
    ...(target.assignmentId
      ? {
          taskTitle:
            taskTitle && safeWorkflowText(taskTitle)
              ? taskTitle
              : "Recorded task",
        }
      : {}),
    capturedAt: at,
  };
}
function intervalIssue(timer: Timer, end: string): string | undefined {
  const start = Date.parse(timer.startedAt),
    stop = Date.parse(end);
  if (!Number.isFinite(start) || !Number.isFinite(stop) || stop < start)
    return "The captured clock needs correction.";
  if (stop - start > 86400000)
    return "The captured timer exceeds 24 hours. Confirm the actual work interval.";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timer.timezone });
  } catch {
    return "The captured timezone needs correction.";
  }
  if (
    timer.attribution &&
    (timer.attribution.projectId !== timer.projectId ||
      timer.attribution.assignmentId !== timer.assignmentId ||
      timer.attribution.deliverableId !== (timer.deliverableId ?? null))
  )
    return "The project or task saved with this timer needs correcting.";
  return undefined;
}
function captureTimer(
  state: StudioState,
  timer: Timer,
  at: string,
  actorId: string | null,
  legacy = false,
) {
  if ((state.pendingTimeIntervals ?? []).some((p) => p.timer.id === timer.id))
    return;
  const issue = legacy
    ? "The original access-removal time is unknown. Confirm the actual work interval."
    : intervalIssue(timer, at);
  const empty = !issue && Date.parse(timer.startedAt) === Date.parse(at);
  const interval: PendingTimeInterval = {
    id: legacy
      ? "capture-" +
        createHash("sha256").update(timer.id).digest("hex").slice(0, 32)
      : randomUUID(),
    timer: structuredClone(timer),
    stoppedAt: at,
    portions:
      issue || empty
        ? []
        : splitCapturedInterval(
            Date.parse(timer.startedAt),
            Date.parse(at),
            timer.timezone,
          ),
    reason: legacy
      ? "Previously inaccessible captured work"
      : "Project or account access ended",
    status: empty ? "dismissed" : issue ? "needs-correction" : "needs-review",
    entryIds: [],
    capture: {
      kind: legacy ? "legacy-access" : "access-removal",
      actorId,
      observedAt: legacy ? null : at,
      cutoffKnown: !legacy,
      ...(issue ? { issue } : {}),
    },
    ...(empty
      ? {
          resolvedBy: actorId ?? undefined,
          resolvedAt: at,
          resolutionReason: "No elapsed time at access removal.",
        }
      : {}),
  };
  (state.pendingTimeIntervals ??= []).push(interval);
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    CONTRACTOR_TIME_SCHEMA_VERSION,
  );
}
/** Call within the grant/deactivation transaction with the pre-change person snapshot. */
export function settleContractorAccessTime(
  state: StudioState,
  previousPerson: Person,
  nextPerson: Person,
  at: string,
  actorId: string,
) {
  const affected = state.timers.filter(
    (t) =>
      t.personId === nextPerson.id &&
      (nextPerson.active === false ||
        (nextPerson.type === "Contractor" &&
          t.projectId !== null &&
          !nextPerson.projectIds.includes(t.projectId))),
  );
  for (const timer of affected) {
    if (!timer.displaySnapshot && permitted(previousPerson, timer.projectId))
      timer.displaySnapshot = captureTimeDisplay(state, timer, at);
    captureTimer(state, timer, at, actorId);
  }
  const removed = new Set(affected.map((t) => t.id));
  state.timers = state.timers.filter((t) => !removed.has(t.id));
}
/** Deterministic startup preflight; the saved studio day is a bound, never an invented revocation instant. */
export function reconcileStrandedContractorTime(state: StudioState) {
  const stranded = state.timers.filter((timer) => {
    const person = state.people.find((p) => p.id === timer.personId);
    return (
      person &&
      (person.active === false ||
        (person.type === "Contractor" &&
          timer.projectId !== null &&
          !person.projectIds.includes(timer.projectId)))
    );
  });
  for (const timer of stranded) {
    const dayBound = Date.parse(state.studio.today + "T23:59:59.999Z"),
      started = Date.parse(timer.startedAt);
    if (!Number.isFinite(dayBound))
      throw new Error(
        "Cannot safely capture a stranded timer without a valid studio date",
      );
    const bound = Number.isFinite(started)
      ? Math.max(started, dayBound)
      : dayBound;
    captureTimer(state, timer, new Date(bound).toISOString(), null, true);
  }
  const removed = new Set(stranded.map((t) => t.id));
  state.timers = state.timers.filter((t) => !removed.has(t.id));
  for (const pending of state.pendingTimeIntervals ?? []) {
    const owner = state.people.find((p) => p.id === pending.timer.personId);
    if (
      !pending.capture &&
      !pending.reasonCode &&
      owner &&
      (owner.active === false ||
        (owner.type === "Contractor" &&
          pending.timer.projectId !== null &&
          !owner.projectIds.includes(pending.timer.projectId)))
    ) {
      pending.capture = {
        kind: "legacy-access",
        actorId: null,
        observedAt: null,
        cutoffKnown: true,
      };
      state.schemaVersion = Math.max(
        state.schemaVersion ?? 1,
        CONTRACTOR_TIME_SCHEMA_VERSION,
      );
    }
  }
}
export function unresolvedTimeForWeek(
  state: StudioState,
  personId: string,
  week: string,
) {
  return (state.pendingTimeIntervals ?? []).filter(
    (p) => p.timer.personId === personId && pendingIntersectsWeek(p, week),
  );
}

/** Closed DTO after normal operational projection, so revoked names/notes cannot be restored by a later projection. */
export function projectContractorTimeHistory(
  view: StudioState,
  raw: StudioState,
  actor: Person,
) {
  if (actor.type !== "Contractor") return;
  const historical = (time: Pick<Timer, "projectId">) =>
    time.projectId !== null && !actor.projectIds.includes(time.projectId);
  const label = (time: Timer | TimeEntry) =>
    time.displaySnapshot
      ? {
          projectName: safeWorkflowText(time.displaySnapshot.projectName)
            ? time.displaySnapshot.projectName
            : "Former project",
          ...(time.displaySnapshot.taskTitle
            ? {
                taskTitle: safeWorkflowText(time.displaySnapshot.taskTitle)
                  ? time.displaySnapshot.taskTitle
                  : "Recorded task",
              }
            : {}),
          capturedAt: time.displaySnapshot.capturedAt,
        }
      : {
          projectName: "Former project",
          ...(time.assignmentId ? { taskTitle: "Recorded task" } : {}),
          capturedAt: null,
        };
  const entriesById = new Map(
      raw.timeEntries.map((entry) => [entry.id, entry]),
    ),
    pendingById = new Map(
      (raw.pendingTimeIntervals ?? []).map((pending) => [pending.id, pending]),
    );
  view.timeEntries = view.timeEntries.map((entry) => {
    const original = entriesById.get(entry.id)!;
    if (!historical(original)) return entry;
    return {
      id: entry.id,
      personId: entry.personId,
      projectId: null,
      assignmentId: null,
      date: entry.date,
      hours: entry.hours,
      note: "",
      billable: false,
      source: entry.source,
      revision: entry.revision,
      readOnlyHistory: true,
      displaySnapshot: label(original),
    };
  });
  view.pendingTimeIntervals = (view.pendingTimeIntervals ?? []).map(
    (pending) => {
      const original = pendingById.get(pending.id)!;
      const hidden = historical(original.timer);
      const timer: Timer = {
        id: pending.timer.id,
        personId: pending.timer.personId,
        projectId: hidden ? null : pending.timer.projectId,
        assignmentId: hidden ? null : pending.timer.assignmentId,
        note: "Captured work",
        billable: hidden ? false : pending.timer.billable,
        startedAt: pending.timer.startedAt,
        timezone: pending.timer.timezone,
        ...(hidden
          ? { readOnlyHistory: true, displaySnapshot: label(original.timer) }
          : {}),
      };
      return {
        id: pending.id,
        timer,
        stoppedAt: pending.stoppedAt,
        portions: pending.portions,
        status: pending.status,
        entryIds: pending.entryIds,
        reason: pending.capture
          ? "Access changed. An internal reviewer will check this time."
          : "Stopped time needs review.",
        ...(pending.capture
          ? {
              capture: {
                kind: pending.capture.kind,
                actorId: null,
                observedAt: pending.capture.observedAt,
                cutoffKnown: pending.capture.cutoffKnown,
                ...(pending.status === "needs-correction"
                  ? {
                      issue:
                        "An internal reviewer must confirm this captured interval.",
                    }
                  : {}),
              },
            }
          : {}),
      };
    },
  );
  for (const review of view.weekReviews) {
    delete review.history;
    if (review.administrativeFinalization)
      review.administrativeFinalization = {
        ...review.administrativeFinalization,
        reason: "Finalized by an internal reviewer",
      };
  }
}
