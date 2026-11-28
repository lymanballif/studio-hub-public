export type FollowUpTargetType = "company" | "contact" | "opportunity";
export interface FollowUpCompletion {
  id: string;
  targetType: FollowUpTargetType;
  targetId: string;
  ownerId: string | null;
  scheduledOn: string;
  action: string;
  outcome: string;
  completedAt: string;
  completedBy: string;
}

import type { StudioState } from "./types.js";

export interface RelationshipFollowUp {
  id: string;
  targetType: FollowUpTargetType;
  targetId: string;
  revision: number;
  ownerId: string | null;
  date: string;
  text: string;
  name: string;
  route: string;
}
/** One row per scheduled action; never collapse opportunities into their company. */
export function relationshipFollowUps(
  state: StudioState,
): RelationshipFollowUp[] {
  return [
    ...state.organizations
      .filter((o) => o.nextFollowUpOn)
      .map((o) => ({
        id: `company:${o.id}`,
        targetType: "company" as const,
        targetId: o.id,
        revision: o.revision ?? 1,
        ownerId: o.relationshipOwnerId ?? null,
        date: o.nextFollowUpOn!,
        text: o.nextFollowUp || "Relationship follow-up",
        name: o.name,
        route: `companies/${o.id}`,
      })),
    ...(state.contacts ?? [])
      .filter((c) => c.nextFollowUpOn)
      .map((c) => ({
        id: `contact:${c.id}`,
        targetType: "contact" as const,
        targetId: c.id,
        revision: c.revision,
        ownerId: c.relationshipOwnerId ?? null,
        date: c.nextFollowUpOn!,
        text: c.nextFollowUp || "Relationship follow-up",
        name: c.name,
        route: `contacts/${c.id}`,
      })),
    ...state.opportunities
      .filter(
        (o) =>
          o.lifecycle === "Active" && !o.convertedProjectId && o.nextActionDate,
      )
      .map((o) => ({
        id: `opportunity:${o.id}`,
        targetType: "opportunity" as const,
        targetId: o.id,
        revision: o.revision,
        ownerId: o.ownerId,
        date: o.nextActionDate!,
        text: o.nextAction || "Opportunity follow-up",
        name: o.name,
        route: `pipeline/${o.id}`,
      })),
  ].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}
export type FollowUpView = "Today" | "Overdue" | "Upcoming" | "Unassigned";
export function followUpsForView(
  state: StudioState,
  ownerId: string,
  view: FollowUpView,
  allOwners = false,
): RelationshipFollowUp[] {
  const availableOwner = (id: string | null) =>
    !!id &&
    state.people.some(
      (p) => p.id === id && p.active !== false && p.type === "Employee",
    );
  return relationshipFollowUps(state).filter((row) =>
    view === "Unassigned"
      ? !availableOwner(row.ownerId)
      : (allOwners || row.ownerId === ownerId) &&
        (view === "Today"
          ? row.date === state.studio.today
          : view === "Overdue"
            ? row.date < state.studio.today
            : row.date > state.studio.today),
  );
}
