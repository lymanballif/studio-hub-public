import { rateOn } from "./person-rates.js";
import { timeOffWorkdaysIn } from "./time-off.js";
import type { StudioState, Project } from "./types.js";

export function weekStart(date: string): string {
  const day = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

export function projectEconomics(state: StudioState, project: Project) {
  const entries = state.timeEntries.filter((t) => t.projectId === project.id);
  const assignments = state.assignments.filter(
    (t) => t.projectId === project.id,
  );
  const tasks = assignments.filter((t) => !t.abandoned && t.status !== "Done");
  const unstaffed = tasks.filter(
    (task) => task.unstaffedProposalHours && !task.remainingHours,
  );
  const unstaffedHours = unstaffed.reduce(
    (sum, task) => sum + task.unstaffedProposalHours!,
    0,
  );
  const unplanned = project.status !== "Completed" && assignments.length === 0;
  const unestimatedDeliverables = state.deliverables.filter(
    (deliverable) =>
      deliverable.projectId === project.id &&
      deliverable.status !== "Delivered" &&
      deliverable.obligations.some((item) => !item.satisfied) &&
      !tasks.some((task) => task.deliverableId === deliverable.id),
  );
  const hasPlanningGap = unplanned || unestimatedDeliverables.length > 0;
  const freshness = (timestamp: string) => {
    const updated = Date.parse(timestamp);
    return !Number.isFinite(updated)
      ? "unknown"
      : Date.parse(state.studio.today) - updated > 7 * 86400000
        ? "stale"
        : "current";
  };
  const reasons: string[] = [];
  for (const task of unstaffed)
    reasons.push(
      `Staffing needed for ${task.unstaffedProposalHours} planned hours: ${task.title}`,
    );
  if (unplanned)
    reasons.push(
      "Remaining effort is unplanned: this project has no assignments",
    );
  for (const deliverable of unestimatedDeliverables)
    reasons.push(
      `Remaining obligations need an effort estimate: ${deliverable.title}`,
    );
  let actualCostCents = 0;
  let remainingCostCents = 0;
  for (const entry of entries) {
    if (entry.costRateCents == null)
      reasons.push(`Missing saved rate for ${entry.date}`);
    else actualCostCents += entry.hours * entry.costRateCents;
  }
  for (const task of tasks) {
    const maker = state.people.find((p) => p.id === task.makerId);
    if (task.remainingHours == null)
      reasons.push(`Remaining effort unknown: ${task.title}`);
    else if (!maker || rateOn(maker, state.studio.today).costRateCents == null)
      reasons.push(`Missing current rate: ${maker?.name ?? "Unassigned"}`);
    else
      remainingCostCents +=
        task.remainingHours * rateOn(maker!, state.studio.today).costRateCents!;
    if (freshness(task.remainingUpdatedAt) === "stale")
      reasons.push(`Remaining effort is over 7 days old: ${task.title}`);
    if (freshness(task.remainingUpdatedAt) === "unknown")
      reasons.push(`Remaining estimate update date is unknown: ${task.title}`);
  }
  if (project.feeCents == null) reasons.push("Agreed fee is unknown");
  if (project.currency !== state.studio.currency)
    reasons.push(
      `Fee currency ${project.currency} differs from cost-rate currency ${state.studio.currency}; no exchange rate is assumed`,
    );
  const actualCostUnknown = entries.some((t) => t.costRateCents == null);
  const remainingCostUnknown =
    hasPlanningGap ||
    unstaffedHours > 0 ||
    tasks.some(
      (t) =>
        t.remainingHours == null ||
        rateOn(
          state.people.find((p) => p.id === t.makerId)!,
          state.studio.today,
        ).costRateCents == null ||
        freshness(t.remainingUpdatedAt) !== "current",
    );
  const forecastCostCents =
    actualCostUnknown || remainingCostUnknown
      ? null
      : Math.round(actualCostCents + remainingCostCents);
  const profitCents =
    forecastCostCents == null ||
    project.feeCents == null ||
    project.currency !== state.studio.currency
      ? null
      : project.feeCents - forecastCostCents;
  return {
    actualHours: entries.reduce((sum, t) => sum + t.hours, 0),
    remainingHours:
      hasPlanningGap || tasks.some((t) => t.remainingHours == null)
        ? null
        : tasks.reduce((sum, t) => sum + t.remainingHours!, unstaffedHours),
    actualCostCents: actualCostUnknown ? null : Math.round(actualCostCents),
    remainingCostCents: remainingCostUnknown
      ? null
      : Math.round(remainingCostCents),
    forecastCostCents,
    forecastRevenueCents: project.feeCents ?? null,
    profitCents,
    margin:
      profitCents != null && project.feeCents
        ? profitCents / project.feeCents
        : null,
    reasons: [...new Set(reasons)],
    basis:
      "Management estimate: saved actual labor plus current remaining effort. Fixed fee stays fixed. Unplanned remaining obligations suppress the forecast. External expenses and time completeness are not reconciled.",
  };
}

export function personCapacity(
  state: StudioState,
  personId: string,
  from = weekStart(state.studio.today),
) {
  const end = new Date(`${from}T12:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const endDate = end.toISOString().slice(0, 10);
  const person = state.people.find((p) => p.id === personId);
  const timeOffDays = (state.timeOff ?? [])
    .filter((r) => r.personId === personId && r.status === "Approved")
    .reduce((sum, r) => sum + timeOffWorkdaysIn(r, from, endDate), 0);
  const weekly = person?.weeklyCapacity ?? null;
  const capacity =
    person?.active === false
      ? 0
      : weekly === null
        ? null
        : Math.max(0, weekly - (timeOffDays * weekly) / 5);
  const openTasks = state.assignments.filter(
    (t) =>
      t.makerId === personId &&
      !t.abandoned &&
      t.status !== "Done" &&
      state.projects.find((p) => p.id === t.projectId)?.status === "Active",
  );
  const tasks = openTasks.filter((t) => t.dueDate && t.dueDate <= endDate);
  const undatedAssignments = openTasks.filter((t) => !t.dueDate).length;
  const unknown =
    tasks.some((t) => t.remainingHours == null) || undatedAssignments > 0;
  const knownHours = tasks.reduce(
    (sum, task) => sum + (task.remainingHours ?? 0),
    0,
  );
  return {
    capacity,
    timeOffDays,
    committedHours: unknown ? null : knownHours,
    knownHours,
    unknownAssignments:
      tasks.filter((t) => t.remainingHours == null).length + undatedAssignments,
    undatedAssignments,
    availableHours: capacity == null || unknown ? null : capacity - knownHours,
    assignmentCount: tasks.length,
    basis:
      "Remaining assignment effort due this week plus overdue work. Inactive people provide no available capacity; their remaining obligations are retained. Undated work suppresses availability. Approved time off reduces capacity. Meetings and review reservations are not yet reserved.",
  };
}

export function pipelineSummary(state: StudioState) {
  return [...new Set(state.opportunities.map((o) => o.currency))].map(
    (currency) => {
      const active = state.opportunities.filter(
        (o) => o.currency === currency && o.lifecycle === "Active",
      );
      return {
        currency,
        faceValueCents: active.reduce((s, o) => s + (o.valueCents ?? 0), 0),
        weightedValueCents: active.reduce(
          (s, o) =>
            s +
            (o.valueCents != null && o.probability != null
              ? (o.valueCents * o.probability) / 100
              : 0),
          0,
        ),
        unknownValues: active.filter((o) => o.valueCents == null).length,
        unknownProbabilities: active.filter((o) => o.probability == null)
          .length,
        count: active.length,
      };
    },
  );
}
