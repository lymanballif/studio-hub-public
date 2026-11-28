import type {
  AgreementVersion,
  WorkCoverage,
  EffortAllocation,
} from "./agreement-coverage.js";

/** Versions retain their historical status; approving a new version does not
 * silently rewrite earlier work coverage. */
export function initialCoverageStatus(
  version: AgreementVersion["status"],
): WorkCoverage["status"] {
  return version === "approved" ? "confirmed" : "pending";
}
export function coverageTransition(
  _status: WorkCoverage["status"],
  event: "supersede",
): WorkCoverage["status"] {
  return event === "supersede" ? "superseded" : _status;
}
/** Missing status on historical allocations means active. */
export function allocationTransition(
  _status: EffortAllocation["status"],
  event: "release" | "replace",
): NonNullable<EffortAllocation["status"]> {
  return event === "release" || event === "replace" ? "superseded" : "active";
}
