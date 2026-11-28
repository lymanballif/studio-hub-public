import type { StudioState, TimeEntry, Timer } from "../shared/types.js";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.js";
import { intervalConflict, intervalPlan } from "./time-intervals.js";

type Input = Pick<TimeEntry, "date" | "hours" | "projectId" | "note"> &
  Partial<
    Pick<TimeEntry, "assignmentId" | "phase" | "deliverableId" | "billable">
  > & {
    intervalStart?: string | null;
    intervalEnd?: string | null;
    intervalTimezone?: string | null;
    allowOverlap?: boolean;
  };
export function planTimeEntryEdit(
  state: StudioState,
  old: TimeEntry | null,
  input: Input,
  timer: Omit<Timer, "startedAt" | "timezone">,
  now: Date,
  split: (
    start: number,
    end: number,
    zone: string,
  ) => { date: string; hours: number }[],
) {
  let {
    intervalStart: start,
    intervalEnd: end,
    intervalTimezone: timezone,
  } = input;
  const explicit =
    start !== undefined || end !== undefined || timezone !== undefined;
  if (
    explicit &&
    !(start === null && end === null && timezone === null) &&
    (!start || !end || !timezone)
  )
    throw new Error("Provide start time, end time, and timezone together.");
  // A legacy entry may cross midnight without a split group. Metadata edits
  // must retain that original record, including its date and exact interval.
  const sameInstant = (
    a: string | undefined | null,
    b: string | undefined | null,
  ) =>
    a === b ||
    (!!a &&
      !!b &&
      Number.isFinite(Date.parse(a)) &&
      Date.parse(a) === Date.parse(b));
  const unchanged =
    old &&
    old.intervalStart &&
    old.intervalEnd &&
    input.date === old.date &&
    input.hours === old.hours &&
    timer.projectId === old.projectId &&
    timer.assignmentId === old.assignmentId &&
    (timer.deliverableId ?? null) === (old.deliverableId ?? null) &&
    (!explicit ||
      (sameInstant(start, old.intervalStart) &&
        sameInstant(end, old.intervalEnd) &&
        timezone === old.intervalTimezone));
  const single =
    old &&
    (!old.splitGroupId ||
      !state.timeEntries.some(
        (entry) =>
          entry.id !== old.id && entry.splitGroupId === old.splitGroupId,
      ));
  if (unchanged && single)
    return {
      locked: false,
      parts: [
        {
          date: old.date,
          hours: old.hours,
          intervalStart: old.intervalStart,
          intervalEnd: old.intervalEnd,
          intervalTimezone: old.intervalTimezone,
          periodIds: old.attribution?.servicePeriodIds,
        },
      ],
    };
  // Older clients still submit duration alone. Keep the captured start and move the end with that duration.
  if (!explicit && old?.intervalStart && old.intervalEnd) {
    timezone = old.intervalTimezone ?? state.studio.timezone;
    const wall = zonedDateTime(old.intervalStart, timezone);
    start =
      input.date === wall.date
        ? old.intervalStart
        : (localTimeInstant(
            input.date,
            wall.time,
            timezone,
            old.intervalStart,
          ) ?? undefined);
    if (!start)
      throw new Error(
        "The start time does not exist on that date in this timezone.",
      );
    end =
      input.date === old.date &&
      input.hours === old.hours &&
      Math.abs(
        (Date.parse(old.intervalEnd) - Date.parse(old.intervalStart)) /
          3600000 -
          input.hours,
      ) < 1e-6
        ? old.intervalEnd
        : new Date(Date.parse(start) + input.hours * 3600000).toISOString();
  }
  const withoutOld = {
    ...state,
    timeEntries: state.timeEntries.filter(
      (entry) =>
        entry.id !== old?.id &&
        (!old?.splitGroupId || entry.splitGroupId !== old.splitGroupId),
    ),
  };
  if (!start || !end || !timezone) {
    const total = withoutOld.timeEntries
      .filter(
        (entry) =>
          entry.personId === timer.personId && entry.date === input.date,
      )
      .reduce((sum, entry) => sum + entry.hours, 0);
    if (total + input.hours > 24.0001)
      throw new Error("A day cannot contain more than 24 recorded hours");
    return {
      locked: false,
      parts: [
        {
          date: input.date,
          hours: input.hours,
          intervalStart: undefined,
          intervalEnd: undefined,
          intervalTimezone: undefined,
          periodIds: undefined as string[] | undefined,
        },
      ],
    };
  }
  if (timezone !== state.studio.timezone)
    throw new Error("Use the studio timezone: " + state.studio.timezone);
  if (Date.parse(end) > now.getTime())
    throw new Error(
      "The end time is in the future. Move the start earlier or shorten the duration.",
    );
  const intervalChanged =
    !old ||
    Date.parse(start) !== Date.parse(old.intervalStart ?? "") ||
    Date.parse(end) !== Date.parse(old.intervalEnd ?? "");
  const conflict = intervalChanged
    ? intervalConflict(withoutOld, timer.personId, start, end, now)
    : null;
  if (conflict && !input.allowOverlap) throw new Error(conflict);
  const elapsed = (Date.parse(end) - Date.parse(start)) / 3600000;
  if (explicit && Math.abs(elapsed - input.hours) > 1e-6)
    throw new Error("Duration must match the start and end times.");
  if (zonedDateTime(start, timezone).date !== input.date)
    throw new Error(
      "The entry date must match the start date in its timezone.",
    );
  const plan = intervalPlan(
    withoutOld,
    { ...timer, startedAt: start, timezone },
    end,
    now,
    split,
  );
  const cap = plan.parts.find((part) =>
    part.reason?.startsWith("Would exceed"),
  );
  if (cap) throw new Error(cap.reason);
  return {
    locked: plan.locked,
    parts: plan.parts.map((part) => ({
      date: part.date,
      hours: part.hours,
      intervalStart: part.start,
      intervalEnd: part.end,
      intervalTimezone: timezone,
      periodIds: part.periodIds,
    })),
  };
}
