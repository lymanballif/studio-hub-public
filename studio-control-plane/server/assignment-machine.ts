import type {
  Assignment,
  AssignmentStatus,
  Deliverable,
  Project,
  Review,
} from "../shared/types.js";

/** The board's Stuck and Abandoned columns are orthogonal to this lifecycle.
 * Direct status edits remain supported; only submit/decide create review evidence. */
export type AssignmentEvent =
  | {
      type: "update";
      patch: Partial<Assignment>;
      scopeChanged: boolean;
      reviewerChanged: boolean;
    }
  | { type: "submit" }
  | {
      type: "decide";
      decision: Extract<Review["status"], "Approved" | "Changes requested">;
    };

export type AssignmentTransition = {
  patch: Partial<Assignment>;
  /** A pending review no longer describes the assignment after this event. */
  supersedePending: boolean;
  /** Scope/reviewer changes can force a review back into progress after the patch. */
  statusAfterSupersession: AssignmentStatus;
};

/** Compute lifecycle effects without touching records. Authorization, version checks,
 * ordering and persistence remain the caller's responsibility. */
export function transitionAssignment(
  task: Assignment,
  event: AssignmentEvent,
): AssignmentTransition {
  if (event.type === "submit")
    return {
      patch: { status: "In review", version: task.version + 1 },
      supersedePending: true,
      statusAfterSupersession: "In review",
    };
  if (event.type === "decide") {
    const status = event.decision === "Approved" ? "Done" : "In progress";
    return {
      patch: {
        status,
        remainingHours: event.decision === "Approved" ? 0 : null,
      },
      supersedePending: false,
      statusAfterSupersession: status,
    };
  }
  const patch = { ...event.patch },
    wasDone = task.status === "Done";
  if (wasDone && event.scopeChanged) {
    patch.status = patch.status ?? "In progress";
    if (patch.remainingHours == null || patch.remainingHours === 0)
      patch.remainingHours = null;
  }
  if (
    wasDone &&
    "remainingHours" in patch &&
    (patch.remainingHours == null || patch.remainingHours > 0) &&
    !patch.status
  )
    patch.status = "In progress";
  if (
    wasDone &&
    patch.status &&
    patch.status !== "Done" &&
    (patch.remainingHours ?? task.remainingHours) === 0
  )
    patch.remainingHours = null;
  if (patch.status === "Done") patch.remainingHours = 0;
  const patchedStatus = patch.status ?? task.status;
  const supersedePending =
    event.reviewerChanged ||
    event.scopeChanged ||
    Boolean(patch.status && patch.status !== "In review");
  return {
    patch,
    supersedePending,
    statusAfterSupersession:
      (event.reviewerChanged || event.scopeChanged) &&
      patchedStatus === "In review"
        ? "In progress"
        : patchedStatus,
  };
}

/** Work changes can reopen delivery evidence, but never a completed project. */
export function commitmentTransition(
  project: Project,
  deliverable: Deliverable,
  invalidateEvidence: boolean,
) {
  if (project.status === "Completed") return { kind: "blocked" } as const;
  if (
    deliverable.status === "Delivered" ||
    (invalidateEvidence &&
      deliverable.obligations.some((item) => item.satisfied))
  )
    return { kind: "reopen", invalidateEvidence } as const;
  return { kind: "unchanged" } as const;
}
