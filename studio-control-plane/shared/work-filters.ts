import { resolveWork } from "./work-references.js";
import { assignmentDecisions } from "./assignment-decisions.js";
import type { Assignment, StudioState } from "./types";
import {
  assignmentStatusLabel,
  kanbanColumn,
  kanbanStatuses,
  sortKanbanAssignments,
} from "./kanban.js";

export type WorkSort =
  | "board"
  | "due"
  | "project"
  | "person"
  | "status"
  | "title";
export type WorkGroup = "project" | "person" | "status";
const workStatuses = kanbanStatuses;

export function sortWork(
  tasks: Assignment[],
  state: StudioState,
  sort: WorkSort,
): Assignment[] {
  if (sort === "board") return sortKanbanAssignments(tasks);
  const projects = new Map(
    state.projects.map((project) => [project.id, project.name]),
  );
  const people = new Map(
    state.people.map((person) => [person.id, person.name]),
  );
  return [...tasks].sort((a, b) => {
    const comparison =
      sort === "due"
        ? (a.dueDate || "9999").localeCompare(b.dueDate || "9999")
        : sort === "status"
          ? workStatuses.indexOf(kanbanColumn(a)) -
            workStatuses.indexOf(kanbanColumn(b))
          : sort === "project"
            ? (projects.get(a.projectId) || "").localeCompare(
                projects.get(b.projectId) || "",
              )
            : sort === "person"
              ? (people.get(a.makerId) || "Unassigned").localeCompare(
                  people.get(b.makerId) || "Unassigned",
                )
              : a.title.localeCompare(b.title);
    return (
      comparison || a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
    );
  });
}

export function groupWork(
  tasks: Assignment[],
  state: StudioState,
  group: WorkGroup,
) {
  const keys =
    group === "status"
      ? workStatuses.map((status) => ({
          id: status,
          title: assignmentStatusLabel(status),
        }))
      : group === "project"
        ? state.projects.map((project) => ({
            id: project.id,
            title: project.name,
          }))
        : [
            ...state.people.map((person) => ({
              id: person.id,
              title: person.name,
            })),
            { id: "", title: "Unassigned" },
          ];
  const grouped = new Map<string, Assignment[]>();
  for (const task of tasks) {
    const key =
      group === "status"
        ? kanbanColumn(task)
        : group === "project"
          ? task.projectId
          : task.makerId;
    const list = grouped.get(key) ?? [];
    list.push(task);
    grouped.set(key, list);
  }
  // Deleted or unavailable people still have a visible task group.
  for (const key of grouped.keys())
    if (!keys.some((item) => item.id === key))
      keys.push({
        id: key,
        title: group === "person" ? "Unassigned" : "Project unavailable",
      });
  return keys
    .filter((key) => grouped.has(key.id))
    .map((key) => ({ ...key, tasks: grouped.get(key.id)! }));
}

export interface WorkFilters {
  query: string;
  project: string;
  maker: string;
  status: string;
  checkpoint: string;
  focus: string;
}

export const emptyWorkFilters: WorkFilters = {
  query: "",
  project: "",
  maker: "",
  status: "All",
  checkpoint: "",
  focus: "",
};

/** Keep abandoned work out of normal views, while allowing it to be found for restoration. */
export function scopeWorkTasks(
  tasks: Assignment[],
  status: string,
): Assignment[] {
  return status === "Abandoned"
    ? tasks
    : tasks.filter((task) => !task.abandoned);
}

export function isOverdue(task: Assignment, today: string) {
  return (
    !task.abandoned &&
    task.status !== "Done" &&
    Boolean(task.dueDate && task.dueDate < today)
  );
}

export function filterWork(
  tasks: Assignment[],
  state: StudioState,
  filters: WorkFilters,
  personId: string,
) {
  const query = filters.query.trim().toLocaleLowerCase();
  const matches = new Set(
    resolveWork(state, query, { kind: "task" }).candidates.map((t) => t.id),
  );
  const today = state.studio.today.slice(0, 10);
  const weekEnd = new Date(Date.parse(today + "T12:00:00Z") + 6 * 86400000)
    .toISOString()
    .slice(0, 10);
  const actor = state.people.find((person) => person.id === personId);
  const projectNames = new Map(
    state.projects.map((project) => [project.id, project.name]),
  );
  const deliverableNames = new Map(
    state.deliverables.map((deliverable) => [
      deliverable.id,
      deliverable.title,
    ]),
  );
  const makerNames = new Map(
    state.people.map((person) => [person.id, person.name]),
  );
  return tasks.filter((task) => {
    if (filters.project && task.projectId !== filters.project) return false;
    if (filters.maker && task.makerId !== filters.maker) return false;
    if (
      filters.status === "Open"
        ? task.abandoned || task.status === "Done"
        : filters.status !== "All" && kanbanColumn(task) !== filters.status
    )
      return false;
    if (filters.checkpoint === "overdue" && !isOverdue(task, today))
      return false;
    if (
      filters.checkpoint === "week" &&
      (task.abandoned ||
        task.status === "Done" ||
        !task.dueDate ||
        task.dueDate < today ||
        task.dueDate > weekEnd)
    )
      return false;
    if (filters.checkpoint === "none" && task.dueDate) return false;
    if (
      filters.focus === "blocked" &&
      (task.abandoned || !task.blocker.trim() || task.status === "Done")
    )
      return false;
    if (
      filters.focus === "review" &&
      (!actor || !assignmentDecisions(state, actor, task).canReview)
    )
      return false;
    return (
      !query ||
      matches.has(task.id) ||
      [
        task.reference,
        task.title,
        task.description,
        task.blocker,
        projectNames.get(task.projectId),
        deliverableNames.get(task.deliverableId),
        makerNames.get(task.makerId),
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query)
    );
  });
}
