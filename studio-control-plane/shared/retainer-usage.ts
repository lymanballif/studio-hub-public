import type { StudioState } from "./types.js";
import { effectiveCoverage } from "./agreement-coverage.js";
export function retainerUsage(state: StudioState, periodId: string) {
  const period = state.servicePeriods?.find((p) => p.id === periodId);
  if (!period) throw new Error("Service period unavailable");
  const agreement = state.agreements?.find((a) => a.id === period.agreementId),
    version = agreement?.versions.find((v) => v.id === period.versionId);
  const allocations = (state.effortAllocations ?? []).filter(
      (a) => a.periodId === periodId && a.status !== "superseded",
    ),
    covered = state.assignments.filter((t) =>
      effectiveCoverage(state, t.id).some(
        (c) =>
          c.agreementId === period.agreementId &&
          c.versionId === period.versionId,
      ),
    );
  let actualHours = 0,
    unresolvedActualHours = 0;
  for (const t of state.timeEntries) {
    if (
      !t.attribution?.coverageIds.some((id) =>
        state.workCoverage?.some(
          (c) =>
            c.id === id &&
            c.agreementId === period.agreementId &&
            c.versionId === period.versionId,
        ),
      )
    )
      continue;
    if (t.attribution.servicePeriodIds.includes(period.id))
      actualHours += t.hours;
    else if (
      t.date >= period.start.slice(0, 10) &&
      t.date <= period.end.slice(0, 10)
    )
      unresolvedActualHours += t.hours;
  }
  const pendingHours = (state.pendingTimeIntervals ?? [])
    .filter(
      (p) =>
        p.status === "needs-review" &&
        p.timer.attribution?.coverageIds.some((id) =>
          state.workCoverage?.some(
            (c) => c.id === id && c.agreementId === period.agreementId,
          ),
        ),
    )
    .reduce(
      (sum, p) =>
        sum +
        Math.max(
          0,
          Math.min(Date.parse(p.stoppedAt), Date.parse(period.end)) -
            Math.max(Date.parse(p.timer.startedAt), Date.parse(period.start)),
        ) /
          3600000,
      0,
    );
  const plannedHours = allocations.reduce((sum, a) => sum + a.hours, 0),
    unresolvedTaskIds = covered
      .filter(
        (t) =>
          t.remainingHours === null ||
          Math.abs(
            (state.effortAllocations ?? [])
              .filter((a) => a.taskId === t.id && a.status !== "superseded")
              .reduce((n, a) => n + a.hours, 0) - (t.remainingHours ?? 0),
          ) > 0.00001,
      )
      .map((t) => t.id);
  const supported = version?.retainer?.basis === "hours",
    allowance = period.allowanceHours;
  const carryoverNeedsReview = (period.carryoverHours ?? 0) > 0;
  const unusedHours =
    supported && allowance !== null && !carryoverNeedsReview
      ? allowance +
        (period.carryoverHours ?? 0) +
        period.authorizedExcessHours -
        actualHours
      : null;
  const qualified =
    carryoverNeedsReview ||
    pendingHours > 0 ||
    unresolvedActualHours > 0 ||
    unresolvedTaskIds.length > 0 ||
    allocations.some(
      (a) =>
        a.needsReview ||
        state.assignments.find((t) => t.id === a.taskId)?.remainingHours !==
          a.remainingAtReview,
    );
  const overageHours =
    supported && allowance !== null
      ? Math.max(
          0,
          actualHours +
            plannedHours +
            pendingHours -
            allowance -
            (period.carryoverHours ?? 0) -
            period.authorizedExcessHours,
        )
      : null;
  return {
    overageHours,
    supported,
    carryoverNeedsReview,
    allowanceHours: allowance,
    actualHours,
    plannedHours,
    pendingHours,
    unresolvedActualHours,
    unresolvedTaskIds,
    unusedHours,
    uncommittedHours:
      unusedHours === null || qualified ? null : unusedHours - plannedHours,
    qualified,
    authorizedExcessHours: period.authorizedExcessHours,
  };
}
