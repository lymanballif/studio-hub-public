import { isLockedWeekState } from "../shared/time-state-machine.js";
import { randomUUID } from "node:crypto";
import type { StudioState, Timer, TimeEntry } from "../shared/types.js";
import type { TimerReviewReason } from "../shared/work-attribution.js";
import { weekStart } from "../shared/calculations.js";
import { timeRates } from "../shared/time-settings.js";
import { zonedDateTime } from "../shared/time-entry.js";
import { operationalReview, safeWorkflowText } from "./operational-review.js";
type SplitInterval = (
  start: number,
  end: number,
  zone: string,
) => { date: string; hours: number }[];
export class IntervalValidationError extends Error {
  constructor(
    public reasonCode: TimerReviewReason,
    message: string,
  ) {
    super(message);
  }
}
export function timerAttributionIssue(
  s: StudioState,
  timer: Timer,
): string | null {
  const a = timer.attribution;
  if (
    a &&
    (a.assignmentId !== timer.assignmentId ||
      a.projectId !== timer.projectId ||
      a.deliverableId !== (timer.deliverableId ?? null))
  )
    return "The project or task saved with this timer needs review.";
  const task = timer.assignmentId
    ? s.assignments.find((t) => t.id === timer.assignmentId)
    : null;
  const historical = s.workRelocations?.some(
    (m) =>
      m.timeEntryIds.includes(timer.id) &&
      m.fromProjectId === timer.projectId &&
      (!timer.assignmentId || m.taskIds.includes(timer.assignmentId)),
  );
  if (
    (timer.projectId && !s.projects.some((p) => p.id === timer.projectId)) ||
    (timer.assignmentId &&
      (!task || (task.projectId !== timer.projectId && !historical))) ||
    (timer.deliverableId &&
      !s.deliverables.some(
        (d) => d.id === timer.deliverableId && d.projectId === timer.projectId,
      ) &&
      !historical)
  )
    return "The project or task for this timer is missing or no longer matches.";
  for (const value of [
    ...(a ? [a] : []),
    ...(timer.attributionHistory ?? []).map((h) => h.previous),
  ]) {
    for (const [kind, id, reference] of [
      ["project", value.projectId, value.projectReference],
      ["task", value.assignmentId, value.taskReference],
      ["deliverable", value.deliverableId, value.deliverableReference],
    ] as const)
      if (
        reference &&
        !s.workReferenceRegistry?.entries.some(
          (e) => e.kind === kind && e.id === id && e.reference === reference,
        )
      )
        return "The captured permanent work reference needs review.";
    if (
      value.coverageIds.some(
        (id) => !s.workCoverage?.some((c) => c.id === id),
      ) ||
      value.servicePeriodIds.some(
        (id) =>
          !s.servicePeriods?.some(
            (p) =>
              p.id === id &&
              value.coverageIds.some((id) =>
                s.workCoverage?.some(
                  (c) =>
                    c.id === id &&
                    c.agreementId === p.agreementId &&
                    c.versionId === p.versionId,
                ),
              ),
          ),
      )
    )
      return "The billing agreement linked to this timer needs review.";
  }
  return null;
}
export const closedForBilling = (s: StudioState, date: string) =>
  Boolean(s.studio.timeLockedThrough && date <= s.studio.timeLockedThrough);
export function isTimeLocked(s: StudioState, personId: string, date: string) {
  return (
    closedForBilling(s, date) ||
    s.weekReviews.some(
      (w) =>
        w.personId === personId &&
        w.weekStart === weekStart(date) &&
        isLockedWeekState(w.status),
    )
  );
}
const overlaps = (a: string, b: string, c: string, d: string) =>
  Date.parse(a) < Date.parse(d) && Date.parse(c) < Date.parse(b);
export function intervalConflict(
  s: StudioState,
  personId: string,
  start: string,
  end: string,
  now: Date,
  {
    timerId,
    pendingId,
    pending = true,
    running = true,
  }: {
    timerId?: string;
    pendingId?: string;
    pending?: boolean;
    running?: boolean;
  } = {},
) {
  const entry = s.timeEntries.find(
    (e) =>
      e.personId === personId &&
      e.intervalStart &&
      e.intervalEnd &&
      overlaps(start, end, e.intervalStart, e.intervalEnd),
  );
  if (entry) {
    const format = (value: string) =>
      new Intl.DateTimeFormat("en-US", {
        timeZone: s.studio.timezone,
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(new Date(value));
    const project = s.projects.find(
        (project) => project.id === entry.projectId,
      ),
      task = s.assignments.find((task) => task.id === entry.assignmentId),
      note = operationalReview(s, "timeEntries", entry)?.fields.note,
      target = [
        project
          ? safeWorkflowText(project.name)
            ? project.name
            : "Project time"
          : "No project (internal)",
        task
          ? safeWorkflowText(task.title)
            ? task.title
            : "Recorded task"
          : undefined,
        note && safeWorkflowText(note) ? note : undefined,
      ]
        .filter(Boolean)
        .join(" · ");
    return `Overlaps existing time for ${target}: ${format(entry.intervalStart!)}–${format(entry.intervalEnd!)} (${s.studio.timezone}).`;
  }
  if (
    running &&
    s.timers.some(
      (t) =>
        t.personId === personId &&
        t.id !== timerId &&
        overlaps(start, end, t.startedAt, now.toISOString()),
    )
  )
    return "Overlaps your running timer. Stop it or choose a different interval.";
  if (
    pending &&
    s.pendingTimeIntervals?.some(
      (p) =>
        p.id !== pendingId &&
        p.timer.personId === personId &&
        ["needs-review", "needs-correction"].includes(p.status) &&
        overlaps(start, end, p.timer.startedAt, p.stoppedAt),
    )
  )
    return "Overlaps captured time held for review. Resolve that capture first.";
  return null;
}
export function intervalPlan(
  s: StudioState,
  timer: Timer,
  end: string,
  now: Date,
  split: (
    start: number,
    end: number,
    zone: string,
  ) => { date: string; hours: number }[],
  pendingId?: string,
) {
  const start = Date.parse(timer.startedAt),
    stop = Date.parse(end);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(stop) ||
    stop <= start ||
    stop > now.getTime()
  )
    throw new IntervalValidationError(
      "invalid-clock",
      "The timer clock needs review. Confirm the actual worked intervals.",
    );
  if (stop - start > 86400000)
    throw new IntervalValidationError(
      "long-running",
      "This timer ran for more than 24 hours. Confirm the time actually worked.",
    );
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timer.timezone }).format();
  } catch {
    throw new IntervalValidationError(
      "invalid-clock",
      "The recorded timer timezone needs review.",
    );
  }
  const issue = timerAttributionIssue(s, timer);
  if (issue) throw new IntervalValidationError("invalid-attribution", issue);
  const daily = split(start, stop, timer.timezone);
  const parts: {
    date: string;
    hours: number;
    start: string;
    end: string;
    periodIds: string[];
    reason?: string;
  }[] = [];
  let cursor = start;
  for (const day of daily) {
    const boundary = Math.round(cursor + day.hours * 3600000),
      periods = (s.servicePeriods ?? []).filter((p) =>
        timer.attribution?.coverageIds.some((id) =>
          s.workCoverage?.some(
            (c) =>
              c.id === id &&
              c.agreementId === p.agreementId &&
              c.versionId === p.versionId,
          ),
        ),
      );
    const distinctAgreements = new Set(periods.map((p) => p.agreementId));
    const unambiguousPeriods = distinctAgreements.size === 1 ? periods : [];
    const total = s.timeEntries
      .filter((t) => t.personId === timer.personId && t.date === day.date)
      .reduce((sum, t) => sum + t.hours, 0);
    const cuts = [
      ...new Set([
        cursor,
        boundary,
        ...unambiguousPeriods
          .flatMap((p) => [Date.parse(p.start), Date.parse(p.end)])
          .filter((x) => x > cursor && x < boundary),
      ]),
    ].sort((a, b) => a - b);
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1]!,
        b = cuts[i]!,
        start = new Date(a).toISOString(),
        end = new Date(b).toISOString();
      const reason =
        isTimeLocked(s, timer.personId, day.date) ||
        split(a, b, s.studio.timezone).some((d) =>
          isTimeLocked(s, timer.personId, d.date),
        )
          ? "One or more dates belong to a locked time week."
          : total + day.hours > 24.0001
            ? `Would exceed 24 recorded hours on ${day.date}`
            : (intervalConflict(s, timer.personId, start, end, now, {
                timerId: timer.id,
                pendingId,
                running: false,
                pending: false,
              }) ?? undefined);
      parts.push({
        date: day.date,
        hours: (b - a) / 3600000,
        start,
        end,
        reason,
        periodIds: unambiguousPeriods
          .filter((p) => Date.parse(p.start) <= a && Date.parse(p.end) >= b)
          .map((p) => p.id),
      });
    }
    cursor = boundary;
  }
  return {
    parts,
    daily,
    locked: parts.some(
      (part) =>
        part.reason === "One or more dates belong to a locked time week.",
    ),
  };
}
// A later date may enter a dated cost schedule; edits to the current flat rate
// must not rewrite the snapshot captured when the timer started.
function costForDate(s: StudioState, timer: Timer, date: string) {
  const startedDate = zonedDateTime(timer.startedAt, timer.timezone).date;
  if (date === startedDate) return {};
  const schedule = (day: string) => {
    const setting = s.timeSettings?.costRates
      ?.filter((rate) => rate.personId === timer.personId && rate.from <= day)
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    if (setting) return "settings:" + setting.from;
    const history = s.people
      .find((person) => person.id === timer.personId)
      ?.rateHistory?.filter(
        (rate) => rate.from <= day && (!rate.to || day < rate.to),
      )
      .sort((a, b) => b.from.localeCompare(a.from))[0];
    return history ? "person:" + history.from + ":" + history.to : "snapshot";
  };
  if (schedule(date) === schedule(startedDate)) return {};
  const rates = timeRates(s, timer.personId, timer.projectId, date);
  return {
    costRateCents: rates.costRateCents,
    costRateFallback: rates.costRateFallback,
  };
}
export function postInterval(
  s: StudioState,
  timer: Timer,
  parts: ReturnType<typeof intervalPlan>["parts"],
): string[] {
  const splitGroupId = randomUUID();
  return parts.map((part) => {
    const id = randomUUID(),
      dailyRates = costForDate(s, timer, part.date),
      importedRate =
        timer.external?.provider === "toggl"
          ? (
              timer.importMetadata?.dailyCostRates as
                | Record<
                    string,
                    {
                      costRateCents?: number | null;
                      costRateFallback?: boolean;
                    }
                  >
                | undefined
            )?.[part.date]
          : undefined;
    const entry: TimeEntry = {
      ...structuredClone(timer),
      ...dailyRates,
      ...importedRate,
      id,
      sourceTimerId: timer.id,
      splitGroupId,
      billable: timer.projectId !== null && timer.billable,
      date: part.date,
      hours: part.hours,
      source: timer.external?.provider === "toggl" ? "Import" : "Timer",
      revision: 1,
      intervalStart: part.start,
      intervalEnd: part.end,
      intervalTimezone: timer.timezone,
      originalInterval: {
        start: part.start,
        end: part.end,
        timezone: timer.timezone,
        date: part.date,
        hours: part.hours,
      },
      attribution: timer.attribution
        ? {
            ...structuredClone(timer.attribution),
            servicePeriodIds: part.periodIds,
          }
        : undefined,
    };
    s.timeEntries.push(entry);
    return id;
  });
}
export function closeInterval(
  s: StudioState,
  timer: Timer,
  end: string,
  plan: ReturnType<typeof intervalPlan>,
) {
  const held = plan.parts.filter((p) => p.reason),
    entryIds = postInterval(
      s,
      timer,
      plan.parts.filter((p) => !p.reason),
    );
  const pendingIds: string[] = [];
  // Keep each contiguous blocked span separate so an unlocked day can post immediately.
  let previous:
    | NonNullable<StudioState["pendingTimeIntervals"]>[number]
    | undefined;
  for (const part of held) {
    if (
      previous &&
      previous.stoppedAt === part.start &&
      previous.reason === part.reason
    ) {
      previous.stoppedAt = part.end;
      previous.portions.push({ date: part.date, hours: part.hours });
      continue;
    }
    const pendingId = randomUUID();
    pendingIds.push(pendingId);
    previous = {
      id: pendingId,
      timer: {
        ...structuredClone(timer),
        ...costForDate(s, timer, part.date),
        id: pendingIds.length > 1 ? randomUUID() : timer.id,
        startedAt: part.start,
      },
      stoppedAt: part.end,
      portions: [{ date: part.date, hours: part.hours }],
      reason: part.reason!,
      originalTimer: structuredClone(timer),
      originalCapture: { timer: structuredClone(timer), stoppedAt: end },
      status: "needs-review",
      entryIds: [],
    };
    (s.pendingTimeIntervals ??= []).push(previous);
  }
  return held.length
    ? {
        outcome: "needs-review",
        pendingId: pendingIds[0],
        pendingIds,
        entryIds,
      }
    : { outcome: "posted", entryIds };
}

const reasons: Record<TimerReviewReason, string> = {
  "locked-week": "One or more dates belong to a locked time week.",
  "long-running":
    "This timer ran for more than 24 hours. Confirm the time actually worked.",
  "invalid-clock": "The recorded timer clock or timezone needs review.",
  "day-cap": "The observed interval would exceed 24 recorded hours in a day.",
  "access-removed":
    "Project access changed. The original work was captured for review.",
  "invalid-attribution":
    "The project or task saved with this timer needs review.",
  "manager-recovery": "A manager captured this timer for owner review.",
  offboarding:
    "The account was deactivated. Its timer was captured for review.",
};
/** Capture evidence independently of whether any of it can be posted to the ledger. */
export function captureInterval(
  s: StudioState,
  timer: Timer,
  requestedEventAt: string,
  now: Date,
  split: SplitInterval,
  reasonCode: TimerReviewReason,
  actorId: string,
  options: { originalTimer?: Timer; reason?: string } = {},
) {
  const requested = Date.parse(requestedEventAt),
    start = Date.parse(timer.startedAt),
    end =
      Number.isFinite(requested) &&
      requested <= now.getTime() &&
      (!Number.isFinite(start) || requested > start)
        ? requested
        : now.getTime();
  let portions: { date: string; hours: number }[] = [];
  // Bound derived summaries for corrupt or ancient clocks; the raw boundaries remain intact.
  if (Number.isFinite(start) && end > start && end - start <= 366 * 86400000) {
    try {
      portions = split(start, end, timer.timezone);
    } catch {
      /* Preserve raw invalid timezone for support review. */
    }
  }
  const pendingId = randomUUID();
  (s.pendingTimeIntervals ??= []).push({
    id: pendingId,
    timer: structuredClone(timer),
    originalTimer: structuredClone(options.originalTimer ?? timer),
    stoppedAt: new Date(end).toISOString(),
    requestedEventAt,
    capturedAt: now.toISOString(),
    capturedBy: actorId,
    portions,
    reason: options.reason ?? reasons[reasonCode],
    reasonCode,
    status: "needs-review",
    entryIds: [],
  });
  return {
    outcome: "needs-review" as const,
    pendingId,
    reasonCode,
    entryIds: [] as string[],
  };
}

export function stopInterval(
  s: StudioState,
  timer: Timer,
  end: string,
  now: Date,
  split: SplitInterval,
  actorId: string,
  options: {
    originalTimer?: Timer;
    reasonCode?: TimerReviewReason;
    reason?: string;
  } = {},
) {
  if (options.reasonCode)
    return captureInterval(
      s,
      timer,
      end,
      now,
      split,
      options.reasonCode,
      actorId,
      options,
    );
  try {
    const plan = intervalPlan(s, timer, end, now, split);
    const outcome = closeInterval(s, timer, end, plan);
    if (outcome.outcome === "needs-review")
      for (const pending of s.pendingTimeIntervals ?? [])
        if (outcome.pendingIds?.includes(pending.id)) {
          pending.originalTimer = structuredClone(
            options.originalTimer ?? timer,
          );
          pending.originalCapture = {
            timer: structuredClone(options.originalTimer ?? timer),
            stoppedAt: end,
          };
          if (pending.reason.includes("locked time week"))
            pending.reasonCode = "locked-week";
          else if (pending.reason.startsWith("Would exceed"))
            pending.reasonCode = "day-cap";
          pending.requestedEventAt = end;
          pending.capturedAt = now.toISOString();
          pending.capturedBy = actorId;
        }
    const reasonCode =
      outcome.outcome === "needs-review"
        ? s.pendingTimeIntervals?.find((p) => p.id === outcome.pendingId)
            ?.reasonCode
        : undefined;
    return reasonCode ? { ...outcome, reasonCode } : outcome;
  } catch (error) {
    if (!(error instanceof IntervalValidationError)) throw error;
    return captureInterval(
      s,
      timer,
      end,
      now,
      split,
      error.reasonCode,
      actorId,
      options,
    );
  }
}
