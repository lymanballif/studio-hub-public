import type {
  Assignment,
  AssignmentStatus,
  Person,
  Project,
  Review,
  StudioState,
} from "./types.js";
import { canExecuteTask, canPlanProject } from "./permissions.js";

type Decision =
  | { allowed: true }
  | { allowed: false; status: number; reason: string };
const allowed: Decision = { allowed: true };
const denied = (reason: string, status = 403): Decision => ({
  allowed: false,
  status,
  reason,
});
type WorkContext = Pick<StudioState, "projects" | "reviews" | "timeEntries">;

/** Current authority is separate from readiness: a successful retry must not repeat a lifecycle transition. */
export function assignmentAuthority(
  actor: Person,
  project: Project | undefined,
  task: Assignment,
) {
  const visible =
    Boolean(project) &&
    actor.active !== false &&
    (actor.type !== "Contractor" || actor.projectIds.includes(task.projectId));
  const manager =
    actor.type !== "Contractor" &&
    (actor.role === "Partner" || actor.role === "Operations");
  const plan = visible && !!project && canPlanProject(actor, project);
  return {
    view: visible,
    plan,
    edit: visible && (plan || task.makerId === actor.id),
    submit: visible && (manager || task.makerId === actor.id),
    review:
      visible && task.reviewerId === actor.id && task.makerId !== actor.id,
  };
}

export function isCurrentAssignmentReview(
  task: Assignment,
  review: Review,
  version?: number,
) {
  return (
    !task.abandoned &&
    task.status === "In review" &&
    review.assignmentId === task.id &&
    review.projectId === task.projectId &&
    review.status === "Pending" &&
    review.version === task.version &&
    review.reviewerId === task.reviewerId &&
    (version === undefined || version === review.version)
  );
}

/** An explicit old review must fail, even when another current review exists. */
export function reviewDecision(
  actor: Person,
  project: Project | undefined,
  task: Assignment,
  review: Review | undefined,
  version?: number,
): Decision {
  if (!review)
    return denied(
      "This review no longer matches the current submitted version",
      409,
    );
  if (
    !assignmentAuthority(actor, project, task).view ||
    review.reviewerId !== actor.id
  )
    return denied("Only the appointed reviewer may decide this review");
  if (task.makerId === actor.id || review.submittedBy === actor.id)
    return denied("A person cannot review their own submitted work");
  return isCurrentAssignmentReview(task, review, version)
    ? allowed
    : denied(
        "This review no longer matches the current submitted version",
        409,
      );
}

/** Shared readiness for board gestures, menus, details, filters and authoritative writes. */
export function assignmentDecisions(
  state: WorkContext,
  actor: Person,
  task: Assignment,
) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const authority = assignmentAuthority(actor, project, task);
  const currentReview = state.reviews.find((review) =>
    isCurrentAssignmentReview(task, review),
  );
  const submission: Decision = task.abandoned
    ? denied("Restore this task before submitting it for review.", 422)
    : !authority.submit
      ? denied(
          "Only the maker or a studio manager can submit this assignment for review.",
        )
      : !task.reviewerId
        ? denied("Appoint a reviewer before submitting this work", 422)
        : allowed;
  const review = reviewDecision(actor, project, task, currentReview);
  function move(_destination: AssignmentStatus): {
    kind: "move" | "submission" | "review";
    decision: Decision;
  } {
    return {
      kind: "move",
      decision:
        authority.view && canExecuteTask(actor, task)
          ? allowed
          : denied("You can change the status of tasks assigned to you."),
    };
  }
  return {
    canPlan: authority.plan,
    canMove: authority.view && canExecuteTask(actor, task),
    canEdit: authority.edit,
    get canEstimate() {
      return (
        authority.plan &&
        task.status === "To do" &&
        task.version === 0 &&
        !state.timeEntries.some((entry) => entry.assignmentId === task.id)
      );
    },
    canSubmit: submission.allowed,
    canReview: review.allowed,
    submission,
    currentReview,
    move,
  };
}
