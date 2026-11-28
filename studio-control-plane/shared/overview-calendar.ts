import { assignmentDecisions } from "./assignment-decisions.js";
import type { Person, StudioState } from "./types.js";

export type OverviewCalendarKind =
  | "project"
  | "meeting"
  | "task"
  | "review"
  | "delivery"
  | "forecast"
  | "followup";
export interface OverviewCalendarItem {
  id: string;
  kind: OverviewCalendarKind;
  title: string;
  detail: string;
  date?: string;
  /** Inclusive last date of a project timeline. */
  throughDate?: string;
  endLabel?: "Due" | "Forecast";
  start?: string;
  end?: string;
  allDay: boolean;
  projectId?: string;
  assignmentId?: string;
  location?: string;
  attendeeIds?: string[];
  route?: string;
}

/** Personal, dated work from the caller's permitted snapshot. Dates remain dates, not invented time blocks. */
export function overviewCalendarItems(
  state: StudioState,
  person: Person,
): OverviewCalendarItem[] {
  if (person.active === false) return [];
  const projects = new Map(
    state.projects
      .filter(
        (project) =>
          person.type !== "Contractor" ||
          person.projectIds.includes(project.id),
      )
      .map((project) => [project.id, project]),
  );
  const related = new Set(
    [...projects.values()]
      .filter(
        (project) =>
          project.memberIds.includes(person.id) ||
          [
            project.creativeOwnerId,
            project.deliveryOwnerId,
            project.commercialOwnerId,
          ].includes(person.id),
      )
      .map((project) => project.id),
  );
  const items: OverviewCalendarItem[] = [];

  for (const task of state.assignments) {
    if (
      !projects.has(task.projectId) ||
      task.abandoned ||
      task.status === "Done"
    )
      continue;
    const review = assignmentDecisions(state, person, task).canReview;
    if (task.makerId !== person.id && !review) continue;
    related.add(task.projectId);
    if (!task.dueDate) continue;
    items.push({
      id: `task:${task.id}`,
      kind: review ? "review" : "task",
      title: task.title,
      detail: [
        review ? "Your review is waiting." : "Your task is due.",
        task.description,
        task.blocker ? `Waiting for: ${task.blocker}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      date: task.dueDate,
      allDay: true,
      projectId: task.projectId,
      assignmentId: task.id,
    });
  }

  for (const event of state.events) {
    if (
      event.status !== "Scheduled" ||
      !(
        event.attendeeIds.includes(person.id) || event.organizerId === person.id
      )
    )
      continue;
    if (event.projectId && !projects.has(event.projectId)) continue;
    items.push({
      id: `event:${event.id}`,
      kind: "meeting",
      title: event.title,
      detail: event.notes,
      start: event.start,
      end: event.end,
      allDay: Boolean(event.allDay),
      projectId: event.projectId ?? undefined,
      location: event.location,
      attendeeIds: event.attendeeIds,
      route: "calendar",
    });
  }

  for (const deliverable of state.deliverables) {
    const project = projects.get(deliverable.projectId);
    if (
      !project ||
      project.status === "Completed" ||
      !related.has(project.id) ||
      deliverable.status === "Delivered" ||
      !deliverable.dueDate
    )
      continue;
    items.push({
      id: `deliverable:${deliverable.id}`,
      kind: "delivery",
      title: deliverable.title,
      detail: deliverable.description,
      date: deliverable.dueDate,
      allDay: true,
      projectId: project.id,
      route: `projects/${project.id}`,
    });
  }
  for (const project of projects.values()) {
    if (project.status === "Completed" || !related.has(project.id)) continue;
    const deadline = project.agreedDate ?? project.forecastDate;
    const timeline =
      project.status === "Active" &&
      project.startDate &&
      deadline &&
      project.startDate <= deadline;
    if (timeline)
      items.push({
        id: `project:${project.id}`,
        kind: "project",
        title: project.name,
        detail: [
          project.description,
          project.phase ? `Current phase: ${project.phase}` : "",
          project.agreedDate
            ? `Agreed delivery: ${project.agreedDate}.`
            : "The endpoint is a forecast; no agreed delivery date is recorded.",
        ]
          .filter(Boolean)
          .join("\n\n"),
        date: project.startDate!,
        throughDate: deadline!,
        endLabel: project.agreedDate ? "Due" : "Forecast",
        allDay: true,
        projectId: project.id,
        route: `projects/${project.id}`,
      });
    if (project.agreedDate && !timeline)
      items.push({
        id: `agreed:${project.id}`,
        kind: "delivery",
        title: `${project.name} · Agreed delivery`,
        detail: "The agreed project delivery date.",
        date: project.agreedDate,
        allDay: true,
        projectId: project.id,
        route: `projects/${project.id}`,
      });
    if (
      project.forecastDate &&
      project.forecastDate !== project.agreedDate &&
      !(timeline && !project.agreedDate)
    )
      items.push({
        id: `forecast:${project.id}`,
        kind: "forecast",
        title: `${project.name} · Forecast`,
        detail:
          "The current delivery forecast. This does not change the agreed date.",
        date: project.forecastDate,
        allDay: true,
        projectId: project.id,
        route: `projects/${project.id}`,
      });
  }
  if (person.type !== "Contractor")
    for (const company of state.organizations) {
      if (company.relationshipOwnerId === person.id && company.nextFollowUpOn)
        items.push({
          id: `company-followup:${company.id}`,
          kind: "followup",
          title: company.name,
          detail: company.nextFollowUp || "Relationship follow-up",
          date: company.nextFollowUpOn,
          allDay: true,
          route: `companies/${company.id}`,
        });
    }
  if (person.type !== "Contractor")
    for (const opportunity of state.opportunities) {
      if (
        opportunity.lifecycle !== "Active" ||
        opportunity.ownerId !== person.id ||
        !opportunity.nextActionDate
      )
        continue;
      items.push({
        id: `followup:${opportunity.id}`,
        kind: "followup",
        title: opportunity.name,
        detail: opportunity.nextAction || "Review the next step.",
        date: opportunity.nextActionDate,
        allDay: true,
        route: "pipeline",
      });
    }
  return items.sort(
    (a, b) =>
      (a.date ?? a.start ?? "").localeCompare(b.date ?? b.start ?? "") ||
      a.id.localeCompare(b.id),
  );
}
