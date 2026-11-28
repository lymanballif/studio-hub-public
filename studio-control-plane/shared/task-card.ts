import type { Assignment, StudioState } from "./types";
import { taskComments } from "./task-comments";

export function taskCardContext(
  state: StudioState,
  task: Assignment,
  personId: string,
  makerId = task.makerId,
) {
  const project = state.projects.find((item) => item.id === task.projectId);
  const client = state.organizations.find(
    (item) => item.id === project?.clientId,
  );
  const deliverable = state.deliverables.find(
    (item) => item.id === task.deliverableId,
  );
  const maker = state.people.find((item) => item.id === makerId);
  const overseerId = task.reviewerId ?? project?.creativeOwnerId;
  const overseer = state.people.find((item) => item.id === overseerId);
  const comments = taskComments(task, personId);
  const makerName = maker?.name ?? "Assignee unavailable";
  const overseerName =
    overseer?.name ?? (overseerId ? "Person unavailable" : "Not assigned");
  const due = task.dueDate
    ? new Date(task.dueDate + "T12:00:00").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })
    : "Not set";
  const overdue = Boolean(
    task.dueDate &&
      task.dueDate < state.studio.today &&
      !task.abandoned &&
      task.status !== "Done",
  );
  const label = [
    task.title,
    task.reference ? `Ref: ${task.reference}` : "",
    `Client: ${client?.name ?? "Not set"}`,
    `Project: ${project?.name ?? "Unavailable"}`,
    `Deliverable: ${deliverable?.title ?? "Unavailable"}`,
    `Doing: ${makerName}`,
    `Overseeing: ${overseerName}`,
    `${comments.comments.length} comments`,
    `${comments.unread.length} unread`,
    `Due: ${due}`,
    ...(task.reviewDate
      ? [
          `Review: ${new Date(task.reviewDate + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}`,
        ]
      : []),
  ]
    .filter(Boolean)
    .join(". ");
  return {
    project,
    client,
    deliverable,
    maker,
    overseer,
    makerName,
    overseerName,
    label,
    due,
    overdue,
    ...comments,
  };
}
