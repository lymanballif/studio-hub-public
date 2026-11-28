import type { Assignment, Person, Project } from "./types.js";

export const isContractor = (person: Pick<Person, "type">) =>
  person.type === "Contractor";
export const isInternalPartner = (
  person: Pick<Person, "type" | "role" | "active"> | null | undefined,
) =>
  !!person &&
  person.active !== false &&
  person.type !== "Contractor" &&
  person.role === "Partner";
export function canPlanProject(person: Person, project: Project): boolean {
  return (
    person.active !== false &&
    !isContractor(person) &&
    (person.role === "Partner" ||
      person.role === "Operations" ||
      project.deliveryOwnerId === person.id)
  );
}
export function canExecuteTask(person: Person, task: Assignment): boolean {
  return (
    person.active !== false &&
    (!isContractor(person) ||
      (person.projectIds.includes(task.projectId) &&
        task.makerId === person.id))
  );
}
export function contractorTaskPatchAllowed(
  person: Person,
  task: Assignment,
  action: string,
  payload: Record<string, unknown>,
): boolean {
  if (!isContractor(person)) return true;
  if (!canExecuteTask(person, task)) return false;
  const fields =
    action === "assignment.move"
      ? ["id", "status", "blocker"]
      : ["id", "status", "blocker", "remainingHours"];
  return Object.keys(payload).every((key) => fields.includes(key));
}

/** A saved grant never substitutes for active internal partnership. */
export function canAccessFinance(
  person:
    | (Pick<Person, "role" | "type" | "financeAccess"> & { active?: boolean })
    | null
    | undefined,
): boolean {
  return (
    !!person &&
    person.active !== false &&
    person.type === "Employee" &&
    person.role === "Partner" &&
    person.financeAccess === true
  );
}
