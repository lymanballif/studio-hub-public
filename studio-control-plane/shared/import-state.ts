/** A Toggl import's view state is derived from its source, reviewed preview and cursor. */
export type TimeImportStage =
  | "source"
  | "mapping"
  | "review"
  | "review-changes"
  | "resume"
  | "complete";
export function timeImportStage(input: {
  hasSource: boolean;
  hasPreview: boolean;
  needsReview: boolean;
  hasCursor: boolean;
  committed: boolean;
}): TimeImportStage {
  if (input.committed) return "complete";
  if (!input.hasPreview) return input.hasSource ? "mapping" : "source";
  if (input.needsReview) return "review-changes";
  return input.hasCursor ? "resume" : "review";
}
export const canPreviewTimeImport = (input: {
  busy: boolean;
  hasSource: boolean;
  committed: boolean;
}): boolean => !input.busy && input.hasSource && !input.committed;
export const canCommitTimeImport = (input: {
  busy: boolean;
  committed: boolean;
  needsReview: boolean;
  counts: Record<string, number>;
}): boolean =>
  !input.busy &&
  !input.committed &&
  !input.needsReview &&
  !input.counts.changed &&
  Boolean((input.counts.ready ?? 0) + (input.counts.review ?? 0));
export type TimeImportRowStatus =
  | "ready"
  | "skipped"
  | "duplicate"
  | "changed"
  | "review";
export type ChangedTimeDecision = "replace" | "keep-both" | "skip";
export function initialTimeImportRowStatus(
  invalid: boolean,
  hasOriginal: boolean,
  unchanged: boolean,
): TimeImportRowStatus {
  return invalid
    ? "skipped"
    : !hasOriginal
      ? "ready"
      : unchanged
        ? "duplicate"
        : "changed";
}
/** A replacement stays changed until the chosen original passes all safety checks. */
export function changedTimeImportRowStatus(
  decision: ChangedTimeDecision | undefined,
): TimeImportRowStatus {
  return decision === "skip"
    ? "skipped"
    : decision === "keep-both"
      ? "ready"
      : "changed";
}
export function readyTimeImportRowStatus(
  needsReview: boolean,
): "ready" | "review" {
  return needsReview ? "review" : "ready";
}
