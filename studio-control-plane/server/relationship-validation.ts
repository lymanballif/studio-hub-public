import { crmAliasIds } from "../shared/crm-records.js";
import { hasStrategicRelationships } from "../shared/relationships.js";
import { STRATEGIC_RELATIONSHIPS_SCHEMA_VERSION } from "./relationship-schemas.js";
import type { StudioState } from "../shared/types.js";
import type { Interaction } from "../shared/relationships.js";
type Fail = (message: string, status?: number) => never;
export function validateSourceCompany(
  state: StudioState,
  input: { organizationId?: string | null; projectId?: string | null },
  fail: Fail,
): void {
  if (!input.organizationId) return;
  if (!state.organizations.some((o) => o.id === input.organizationId))
    fail("Company not found", 404);
  if (
    input.projectId &&
    state.projects.find((p) => p.id === input.projectId)?.clientId !==
      input.organizationId
  )
    fail("The source project belongs to another company.");
}
export function validateRelationshipState(
  state: StudioState,
  fail: Fail,
): void {
  if (
    (state.schemaVersion ?? 1) < 12 &&
    ((state.interactions?.length ?? 0) > 0 || state.relationshipSettings)
  )
    fail("Relationship activity and settings require studio schema version 12");
  if (
    hasStrategicRelationships(state) &&
    (state.schemaVersion ?? 1) < STRATEGIC_RELATIONSHIPS_SCHEMA_VERSION
  )
    fail("Strategic relationships require studio schema version 14");
  const ids = new Set<string>();
  for (const company of state.organizations)
    if (
      company.relationshipOwnerId &&
      !state.people.some(
        (p) => p.id === company.relationshipOwnerId && p.type === "Employee",
      )
    )
      fail("Missing internal relationship owner");
  for (const contact of state.contacts ?? [])
    if (
      contact.relationshipOwnerId &&
      !state.people.some(
        (p) => p.id === contact.relationshipOwnerId && p.type === "Employee",
      )
    )
      fail("Missing internal relationship owner");
  for (const touch of state.interactions ?? []) {
    if (ids.has(touch.id)) fail("Duplicate interaction identity");
    ids.add(touch.id);
    if (!state.people.some((p) => p.id === touch.authorId))
      fail("Missing interaction author");
    validateTouch(state, touch, fail);
  }
  for (const source of state.sources)
    validateSourceCompany(state, source, fail);
}
export function validateTouch(
  state: StudioState,
  touch: Interaction,
  fail: Fail,
): void {
  if (!touch.organizationId && !touch.contactIds.length)
    fail("Choose a company or at least one contact.");
  if (
    touch.organizationId &&
    !state.organizations.some((o) => o.id === touch.organizationId)
  )
    fail("Company not found", 404);
  if (
    touch.contactIds.some(
      (id) =>
        !state.contacts?.some(
          (c) =>
            crmAliasIds(state, "contact", id).includes(c.id) &&
            (!touch.organizationId ||
              c.affiliations.some((a) =>
                crmAliasIds(
                  state,
                  "organization",
                  touch.organizationId!,
                ).includes(a.organizationId),
              )),
        ),
    )
  )
    fail("Each contact must have a connection to this company.");
  if (!touch.organizationId && (touch.opportunityId || touch.projectId))
    fail("Choose matching company context before linking work.");
  if (
    touch.opportunityId &&
    !state.opportunities.some(
      (o) =>
        o.id === touch.opportunityId &&
        o.organizationId === touch.organizationId,
    )
  )
    fail("The opportunity belongs to another company.");
  if (
    touch.projectId &&
    !state.projects.some(
      (p) => p.id === touch.projectId && p.clientId === touch.organizationId,
    )
  )
    fail("The project belongs to another company.");
  if (touch.audience === "project" && !touch.projectId)
    fail("Project audience requires a linked project.");
}
