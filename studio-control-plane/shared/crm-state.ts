import type { CrmAlias, CrmImportBatch } from "./crm-records.js";
import type { GrowthPlaybook, GrowthRecommendation } from "./crm-growth.js";

/** Lifecycle only: revision, preview-hash and dependency checks remain at the command boundary. */
export function crmImportTransition(
  status: CrmImportBatch["status"],
  event: "commit" | "cancel",
): CrmImportBatch["status"] | null {
  return status === "Preview"
    ? event === "commit"
      ? "Committed"
      : "Cancelled"
    : null;
}
export function crmAliasTransition(
  status: CrmAlias["status"],
  event: "undo",
): CrmAlias["status"] | null {
  return event === "undo" && status === "Active" ? "Undone" : null;
}

/** Refresh matures a snooze; only an explicit decision changes a disposition. */
export function refreshRecommendation(
  status: GrowthRecommendation["status"],
  snoozedUntil: string | null,
  today: string,
): GrowthRecommendation["status"] {
  return status === "Snoozed" && snoozedUntil && snoozedUntil <= today
    ? "Pending"
    : status;
}
export function decideRecommendation(
  status: GrowthRecommendation["status"],
  decision: Exclude<GrowthRecommendation["status"], "Pending">,
): GrowthRecommendation["status"] | null {
  return status === "Accepted" || status === "Dismissed" ? null : decision;
}

/** Saved playbooks can be enabled, cancelled, and rescheduled; running completes a scheduled job. */
export function playbookTransition(
  current: Pick<GrowthPlaybook, "status" | "dueAt"> | null,
  event: { type: "save"; enabled: boolean; dueAt: string } | { type: "run" },
): GrowthPlaybook["status"] | null {
  if (event.type === "run")
    return current?.status === "Scheduled" ? "Completed" : null;
  if (
    current?.status === "Completed" &&
    current.dueAt === event.dueAt &&
    event.enabled
  )
    return null;
  return event.enabled ? "Scheduled" : "Cancelled";
}

/** Freshness is derived from the studio's date, not persisted on a relationship. */
export function relationshipFreshness(
  lastTouched: string | null,
  today: string,
  staleAfterDays: number,
): "unknown" | "current" | "stale" {
  if (!lastTouched) return "unknown";
  const age = Math.max(
    0,
    Math.floor((Date.parse(today) - Date.parse(lastTouched)) / 86400000),
  );
  return age >= staleAfterDays ? "stale" : "current";
}
