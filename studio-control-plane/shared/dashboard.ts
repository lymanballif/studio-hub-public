import { canAccessFinance } from "./permissions.js";
import { isCurrentAssignmentReview } from "./assignment-decisions.js";
import { personCapacity, weekStart } from "./calculations.js";
import type { AssignmentStatus, StudioState } from "./types.js";

export interface DashboardPeriod {
  start: string;
  end: string;
  days: number;
}
export interface DailyHours {
  date: string;
  /** Saved hours only. A zero means no saved time, not no work or free capacity. */
  hours: number;
  /** Client-project entries explicitly marked billable; never a revenue measure. */
  billableHours: number;
  /** Client-project hours explicitly marked non-billable. */
  nonBillableHours: number;
  /** Saved entries with no client project, separate from non-billable client work. */
  internalHours: number;
  entryCount: number;
}
export interface DashboardReviewMetrics {
  submitted: number;
  completed: number;
  /** The current queue across all dates; superseded reviews are not pending. */
  pending: number;
  approved: number;
  changesRequested: number;
  meanTurnaroundHours: number | null;
  medianTurnaroundHours: number | null;
  turnaroundSampleSize: number;
  undatedSubmissions: number;
  undatedCompletions: number;
  daily: { date: string; submitted: number; completed: number }[];
}
export interface DashboardFeeCurrency {
  currency: string;
  /** Sum of known recorded project fees in this currency, not revenue or cash. */
  recordedFeeCents: number;
  unknownFeeProjects: number;
  projectCount: number;
}
export interface DashboardFinance {
  currencies: DashboardFeeCurrency[];
  /** Available only when all project fees are known in one currency. */
  singleCurrencyTotalCents: number | null;
  singleCurrency: string | null;
  basis: string;
}
export interface DashboardCapacity {
  weekStart: string;
  knownHours: number;
  committedHours: number | null;
  weeklyCapacity: number | null;
  availableHours: number | null;
  unknownPeople: number;
  peopleCount: number;
  overallocatedPeople: number;
  basis: string;
}
export interface ProjectEffortStatus {
  status: AssignmentStatus;
  count: number;
  estimatedHours: number | null;
  knownEstimatedHours: number;
}
export interface ProjectEffort {
  projectId: string;
  name: string;
  /** All saved time visible to the viewer, not restricted to the chart period. */
  actualHours: number;
  billableHours: number;
  /** Nonbillable client work still incurs cost; this is not internal studio time. */
  nonBillableHours: number;
  plannedHours: number | null;
  knownPlannedHours: number;
  unknownEstimates: number;
  remainingHours: number | null;
  knownRemainingHours: number;
  unknownRemainingEstimates: number;
  assignmentCount: number;
  breakdownBasis: "Assignment status";
  statuses: ProjectEffortStatus[];
}
export interface OverviewMetrics {
  period: DashboardPeriod;
  scope: {
    time: "studio" | "own" | "permitted-projects";
    note: string;
    billableTimeMeaning: string;
    projectEffortPeriod: "All recorded time";
  };
  dailyHours: DailyHours[];
  time: {
    hours: number;
    billableHours: number;
    nonBillableHours: number;
    internalHours: number;
    entryCount: number;
    activeTimerCount: number;
  };
  reviews: DashboardReviewMetrics;
  projects: {
    active: number;
    onHold: number;
    completed: number;
    total: number;
  };
  finance: DashboardFinance | null;
  assignments: {
    open: number;
    dueToday: number;
    overdue: number;
    undated: number;
    done: number;
  };
  capacity: DashboardCapacity;
  projectEffort: ProjectEffort[];
}

const statuses: AssignmentStatus[] = [
  "To do",
  "In progress",
  "In review",
  "Done",
];
function calendarDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value
  );
}
function shiftedDate(date: string, offset: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

/**
 * Read-only overview projections from the same permitted records used elsewhere.
 * Daily time and review counts use the selected period in the studio timezone.
 * Project effort is all-time; queue counts are current; capacity is this week.
 * No earlier-period comparisons, inferred accounting revenue, FX rates, or
 * missing-time estimates are fabricated. The server remains the access boundary.
 */
export function overviewMetrics(
  state: StudioState,
  periodDays = 30,
): OverviewMetrics {
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > 366)
    throw new RangeError("Choose a whole-number period from 1 to 366 days");
  if (!calendarDate(state.studio.today))
    throw new RangeError("The studio date must be a valid calendar date");
  const end = state.studio.today;
  const start = shiftedDate(end, 1 - periodDays);
  const dates = Array.from({ length: periodDays }, (_, index) =>
    shiftedDate(start, index),
  );
  const actor = state.people.find(
    (person) => person.id === state.currentPersonId,
  );
  const teamTime =
    !!actor &&
    (actor.role === "Partner" ||
      actor.role === "Operations" ||
      canAccessFinance(actor));
  const timeScope =
    actor && !teamTime
      ? "own"
      : actor?.type === "Employee"
        ? "studio"
        : "permitted-projects";
  const visibleTime =
    teamTime || !actor
      ? state.timeEntries
      : state.timeEntries.filter((entry) => entry.personId === actor.id);
  const visibleTimers =
    teamTime || !actor
      ? state.timers
      : state.timers.filter((timer) => timer.personId === actor.id);
  const dailyHours: DailyHours[] = dates.map((date) => ({
    date,
    hours: 0,
    billableHours: 0,
    nonBillableHours: 0,
    internalHours: 0,
    entryCount: 0,
  }));
  const dayIndex = new Map(dailyHours.map((day) => [day.date, day]));
  for (const entry of visibleTime) {
    const day = dayIndex.get(entry.date);
    if (!day) continue;
    day.hours += entry.hours;
    day.entryCount++;
    if (entry.billable && entry.projectId) day.billableHours += entry.hours;
    else if (entry.projectId) day.nonBillableHours += entry.hours;
    if (!entry.projectId) day.internalHours += entry.hours;
  }
  const time = dailyHours.reduce(
    (total, day) => ({
      hours: total.hours + day.hours,
      billableHours: total.billableHours + day.billableHours,
      nonBillableHours: total.nonBillableHours + day.nonBillableHours,
      internalHours: total.internalHours + day.internalHours,
      entryCount: total.entryCount + day.entryCount,
      activeTimerCount: visibleTimers.length,
    }),
    {
      hours: 0,
      billableHours: 0,
      nonBillableHours: 0,
      internalHours: 0,
      entryCount: 0,
      activeTimerCount: visibleTimers.length,
    },
  );

  const dateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: state.studio.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const timestampDate = (value: string | null): string | null => {
    if (!value) return null;
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds)
      ? dateFormatter.format(new Date(milliseconds))
      : null;
  };
  const reviewDays = dates.map((date) => ({
    date,
    submitted: 0,
    completed: 0,
  }));
  const reviewDayIndex = new Map(reviewDays.map((day) => [day.date, day]));
  let submitted = 0;
  let completed = 0;
  let approved = 0;
  let changesRequested = 0;
  let undatedSubmissions = 0;
  let undatedCompletions = 0;
  const turnarounds: number[] = [];
  for (const review of state.reviews) {
    const submissionDay = timestampDate(review.submittedAt);
    if (!submissionDay) undatedSubmissions++;
    const submission = submissionDay
      ? reviewDayIndex.get(submissionDay)
      : undefined;
    if (submission) {
      submission.submitted++;
      submitted++;
    }
    if (review.status !== "Approved" && review.status !== "Changes requested")
      continue;
    const completionDay = timestampDate(review.decidedAt);
    if (!completionDay) undatedCompletions++;
    const completion = completionDay
      ? reviewDayIndex.get(completionDay)
      : undefined;
    if (!completion) continue;
    completion.completed++;
    completed++;
    if (review.status === "Approved") approved++;
    else changesRequested++;
    const elapsed = review.decidedAt
      ? Date.parse(review.decidedAt) - Date.parse(review.submittedAt)
      : NaN;
    if (Number.isFinite(elapsed) && elapsed >= 0)
      turnarounds.push(elapsed / 3600000);
  }
  turnarounds.sort((a, b) => a - b);
  const middle = Math.floor(turnarounds.length / 2);
  const median = turnarounds.length
    ? turnarounds.length % 2
      ? turnarounds[middle]!
      : (turnarounds[middle - 1]! + turnarounds[middle]!) / 2
    : null;
  const reviews: DashboardReviewMetrics = {
    submitted,
    completed,
    pending: state.reviews.filter((review) => {
      const task = state.assignments.find(
        (item) => item.id === review.assignmentId,
      );
      return task && isCurrentAssignmentReview(task, review);
    }).length,
    approved,
    changesRequested,
    meanTurnaroundHours: turnarounds.length
      ? turnarounds.reduce((sum, duration) => sum + duration, 0) /
        turnarounds.length
      : null,
    medianTurnaroundHours: median,
    turnaroundSampleSize: turnarounds.length,
    undatedSubmissions,
    undatedCompletions,
    daily: reviewDays,
  };

  let finance: DashboardFinance | null = null;
  if (canAccessFinance(actor)) {
    const currencies = [
      ...new Set(state.projects.map((project) => project.currency)),
    ]
      .sort()
      .map((currency) => {
        const projects = state.projects.filter(
          (project) => project.currency === currency,
        );
        return {
          currency,
          recordedFeeCents: projects.reduce(
            (sum, project) => sum + (project.feeCents ?? 0),
            0,
          ),
          unknownFeeProjects: projects.filter(
            (project) => project.feeCents == null,
          ).length,
          projectCount: projects.length,
        };
      });
    const oneCurrency = currencies.length === 1 ? currencies[0]! : null;
    finance = {
      currencies,
      singleCurrencyTotalCents:
        oneCurrency && oneCurrency.unknownFeeProjects === 0
          ? oneCurrency.recordedFeeCents
          : null,
      singleCurrency: oneCurrency?.currency ?? null,
      basis:
        "Current recorded project fees across all project statuses. Known amounts are grouped by currency; unknown fees are counted. This is neither earned revenue, invoicing, nor cash.",
    };
  }

  const week = weekStart(end);
  const capacityRows = state.people.map((person) =>
    personCapacity(state, person.id, week),
  );
  const unknownPeople = capacityRows.filter(
    (row) => row.capacity == null || row.committedHours == null,
  ).length;
  const knownHours = capacityRows.reduce((sum, row) => sum + row.knownHours, 0);
  const weeklyCapacity = capacityRows.some((row) => row.capacity == null)
    ? null
    : capacityRows.reduce((sum, row) => sum + row.capacity!, 0);
  const capacity: DashboardCapacity = {
    weekStart: week,
    knownHours,
    committedHours: unknownPeople ? null : knownHours,
    weeklyCapacity,
    availableHours:
      unknownPeople || weeklyCapacity == null
        ? null
        : weeklyCapacity - knownHours,
    unknownPeople,
    peopleCount: capacityRows.length,
    overallocatedPeople: capacityRows.filter(
      (row) => row.availableHours != null && row.availableHours < 0,
    ).length,
    basis:
      "Provisional remaining assignment effort due this week plus overdue work, against full weekly capacity. Unknown calendars or effort suppress availability. Logged time, meetings, leave, review bookings, and unallocated demand are not deducted or reserved. Accessible projects and people only.",
  };

  const projectEffort = state.projects.map((project) => {
    const entries = visibleTime.filter(
      (entry) => entry.projectId === project.id,
    );
    const assignments = state.assignments.filter(
      (assignment) => assignment.projectId === project.id,
    );
    const remaining = assignments.filter(
      (assignment) => !assignment.abandoned && assignment.status !== "Done",
    );
    const unknownEstimates = assignments.filter(
      (assignment) => assignment.estimatedHours == null,
    ).length;
    const unknownRemainingEstimates = remaining.filter(
      (assignment) => assignment.remainingHours == null,
    ).length;
    const knownPlannedHours = assignments.reduce(
      (sum, assignment) => sum + (assignment.estimatedHours ?? 0),
      0,
    );
    const knownRemainingHours = remaining.reduce(
      (sum, assignment) => sum + (assignment.remainingHours ?? 0),
      0,
    );
    return {
      projectId: project.id,
      name: project.name,
      actualHours: entries.reduce((sum, entry) => sum + entry.hours, 0),
      billableHours: entries
        .filter((entry) => entry.billable)
        .reduce((sum, entry) => sum + entry.hours, 0),
      nonBillableHours: entries
        .filter((entry) => entry.projectId && !entry.billable)
        .reduce((sum, entry) => sum + entry.hours, 0),
      plannedHours:
        !assignments.length || unknownEstimates ? null : knownPlannedHours,
      knownPlannedHours,
      unknownEstimates,
      remainingHours:
        unknownRemainingEstimates ||
        (!assignments.length && project.status !== "Completed")
          ? null
          : knownRemainingHours,
      knownRemainingHours,
      unknownRemainingEstimates,
      assignmentCount: assignments.length,
      breakdownBasis: "Assignment status" as const,
      statuses: statuses.map((status) => {
        const matching = assignments.filter(
          (assignment) => assignment.status === status,
        );
        const knownEstimatedHours = matching.reduce(
          (sum, assignment) => sum + (assignment.estimatedHours ?? 0),
          0,
        );
        return {
          status,
          count: matching.length,
          estimatedHours: matching.some(
            (assignment) => assignment.estimatedHours == null,
          )
            ? null
            : knownEstimatedHours,
          knownEstimatedHours,
        };
      }),
    };
  });
  const open = state.assignments.filter(
    (assignment) => !assignment.abandoned && assignment.status !== "Done",
  );
  return {
    period: { start, end, days: periodDays },
    scope: {
      time: timeScope,
      note:
        timeScope === "own"
          ? "Saved entries belonging to you. Project effort does not include other people’s time. Missing logs are not free capacity."
          : "Saved entries available in your permitted workspace. Missing logs are not free capacity.",
      billableTimeMeaning:
        "Saved client-project time explicitly marked billable. Nonbillable client work and internal studio work remain recorded; billable hours do not establish earned revenue.",
      projectEffortPeriod: "All recorded time",
    },
    dailyHours,
    time,
    reviews,
    projects: {
      active: state.projects.filter(
        (project) => !project.removedAt && project.status === "Active",
      ).length,
      onHold: state.projects.filter(
        (project) => !project.removedAt && project.status === "On hold",
      ).length,
      completed: state.projects.filter(
        (project) => !project.removedAt && project.status === "Completed",
      ).length,
      total: state.projects.filter((project) => !project.removedAt).length,
    },
    finance,
    assignments: {
      open: open.length,
      dueToday: open.filter((assignment) => assignment.dueDate === end).length,
      overdue: open.filter(
        (assignment) => assignment.dueDate && assignment.dueDate < end,
      ).length,
      undated: open.filter((assignment) => !assignment.dueDate).length,
      done: state.assignments.filter(
        (assignment) => !assignment.abandoned && assignment.status === "Done",
      ).length,
    },
    capacity,
    projectEffort,
  };
}
