import { canAccessFinance } from "./permissions.js";
import { assignmentDecisions } from "./assignment-decisions.js";
import type { Person, StudioState } from "./types.js";

/** Personal briefing facts come from visible, current work, independently of chart dates. */
export function overviewBriefing(state: StudioState, person: Person) {
  const financialAccess = canAccessFinance(person);
  const visibleProjects = state.projects.filter(
    (project) =>
      person.type !== "Contractor" || person.projectIds.includes(project.id),
  );
  const projectIds = new Set(visibleProjects.map((project) => project.id));
  const tasks = state.assignments.filter(
    (task) =>
      task.makerId === person.id &&
      !task.abandoned &&
      task.status !== "Done" &&
      projectIds.has(task.projectId),
  );
  const assigned = new Set(tasks.map((task) => task.projectId));
  const projects = visibleProjects.filter(
    (project) => assigned.has(project.id) && project.status !== "Completed",
  );
  const reviews = state.assignments
    .map((task) => ({
      task,
      decision: assignmentDecisions(state, person, task),
    }))
    .filter(({ decision }) => decision.canReview && decision.currentReview)
    .map(({ task, decision }) => ({ task, review: decision.currentReview! }))
    .sort(
      (a, b) =>
        b.review.submittedAt.localeCompare(a.review.submittedAt) ||
        a.review.id.localeCompare(b.review.id),
    );
  const relevant = new Set([
    ...projects.map((project) => project.id),
    ...reviews.map(({ task }) => task.projectId),
  ]);
  const note = state.activities
    .filter(
      (activity) =>
        activity.action === "activity.note" &&
        (activity.audience !== "finance" || financialAccess) &&
        activity.actorId !== person.id &&
        activity.projectId &&
        relevant.has(activity.projectId),
    )
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    )[0];
  const sources = state.sources.filter(
    (source) =>
      (source.audience !== "finance" || financialAccess) &&
      source.availability === "Readable" &&
      source.content.trim() &&
      source.projectId &&
      relevant.has(source.projectId),
  );
  sources.sort(
    (a, b) =>
      Number(assigned.has(b.projectId!)) - Number(assigned.has(a.projectId!)) ||
      b.capturedAt.localeCompare(a.capturedAt) ||
      a.id.localeCompare(b.id),
  );
  return { projects, reviews, note, source: sources[0] };
}
