import type { CrmAutoEnrichmentProfileStatus } from "./crm-auto-enrichment.js";

export type AutoBudgetStatus = "reserved" | "uncertain" | "settled";
const retryableStatuses: readonly CrmAutoEnrichmentProfileStatus[] = [
  "needs-identity",
  "ambiguous",
  "not-found",
  "budget-limited",
  "error",
];
export const canRetryAutoEnrichment = (
  status: CrmAutoEnrichmentProfileStatus,
): boolean => retryableStatuses.includes(status);

/** Claims and retries never redispatch an uncertain provider charge. */
export function autoEnrichmentTransition(
  status: CrmAutoEnrichmentProfileStatus,
  event:
    | "claim"
    | "retry"
    | "interrupt"
    | "release"
    | {
        type: "complete";
        result: Exclude<CrmAutoEnrichmentProfileStatus, "queued" | "running">;
      },
): CrmAutoEnrichmentProfileStatus | null {
  if (typeof event === "object")
    return status === "running" ? event.result : null;
  if (event === "claim")
    return status === "queued" || status === "budget-limited"
      ? "running"
      : null;
  if (event === "retry")
    return canRetryAutoEnrichment(status) ? "queued" : null;
  if (event === "interrupt")
    return status === "running" ? "pending-cost" : null;
  return status === "running" ? "queued" : null;
}

/** An unknown or over-reservation charge blocks another lookup, even if a profile matched. */
export function autoEnrichmentSettlement(
  profileStatus: CrmAutoEnrichmentProfileStatus,
  reserved: number,
  actual: number | null,
): {
  profileStatus: CrmAutoEnrichmentProfileStatus;
  budgetStatus: AutoBudgetStatus;
  pause: boolean;
} {
  if (actual === null)
    return {
      profileStatus: "pending-cost",
      budgetStatus: "uncertain",
      pause: false,
    };
  if (actual > reserved)
    return {
      profileStatus: "pending-cost",
      budgetStatus: "settled",
      pause: true,
    };
  return { profileStatus, budgetStatus: "settled", pause: false };
}
