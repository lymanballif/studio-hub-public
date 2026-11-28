import { validateRelationshipPatch } from "./relationship-context.js";
import { applyContactAction } from "./crm.js";
import { validateTouch } from "./relationship-validation.js";
export { validateSourceCompany } from "./relationship-validation.js";
import { randomUUID } from "node:crypto";
import type { Organization, Person, StudioState } from "../shared/types.js";
import type { Interaction } from "../shared/relationships.js";
import {
  DEFAULT_RELATIONSHIP_SETTINGS,
  relationshipDate,
} from "../shared/relationships.js";
import { canAccessFinance } from "../shared/permissions.js";
import { boardOrderBetween, sortKanbanAssignments } from "../shared/kanban.js";
import { parseCommandInput } from "./commands.js";
import { INTERACTION_LIMIT } from "./relationship-schemas.js";
import {
  assertOperationalReviewRoom,
  safeWorkflowText,
  operationalReview,
} from "./operational-review.js";

type Fail = (message: string, status?: number) => never;
const manages = (actor: Person) =>
  actor.active !== false &&
  actor.type === "Employee" &&
  ["Partner", "Operations"].includes(actor.role);
export function authorizeRelationshipAction(
  state: StudioState,
  actor: Person,
  action: string,
  input: Record<string, unknown>,
  fail: Fail,
  original = state,
): boolean {
  if (
    !action.startsWith("interaction.") &&
    action !== "relationship.settings.update" &&
    action !== "opportunity.move"
  )
    return false;
  if (!manages(actor))
    fail(
      "Only internal Partners and Operations can manage relationships.",
      403,
    );
  if (action === "relationship.settings.update" && actor.role !== "Partner")
    fail("Only Partners can change relationship settings.", 403);
  const touch =
    action === "interaction.log"
      ? null
      : (state.interactions?.find((i) => i.id === input.id) ??
        original.interactions?.find((i) => i.id === input.id));
  if (
    (touch?.audience === "finance" || input.audience === "finance") &&
    !canAccessFinance(actor)
  )
    fail("Financial interactions require financial access.", 403);
  return true;
}
export function validateRelationshipCompanyPatch(
  state: StudioState,
  actor: Person,
  input: Record<string, unknown>,
  fail: Fail,
  company?: Organization,
): void {
  validateRelationshipPatch(
    state,
    actor,
    input,
    fail,
    "organizations",
    company,
  );
}
export function applyRelationshipAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  fail: Fail,
  at: string,
): Record<string, unknown> {
  const input = raw as Record<string, unknown>;
  authorizeRelationshipAction(state, actor, action, input, fail);
  if (action === "relationship.settings.update") {
    const p = parseCommandInput(action, raw, fail),
      settings = state.relationshipSettings ?? DEFAULT_RELATIONSHIP_SETTINGS;
    if (p.expectedSettingsRevision !== settings.revision)
      fail("Relationship settings changed. Reopen them before saving.", 409);
    state.relationshipSettings = {
      revision: settings.revision + 1,
      highDays: p.highDays,
      mediumDays: p.mediumDays,
      coldDays: p.coldDays,
    };
    return { id: "relationship-settings" };
  }
  if (action === "opportunity.move") {
    const p = parseCommandInput(action, raw, fail),
      opportunity =
        state.opportunities.find((o) => o.id === p.id) ??
        fail("Opportunity not found", 404);
    if (opportunity.revision !== p.expectedOpportunityRevision)
      fail("This opportunity changed. Reopen it before saving.", 409);
    const peers = sortKanbanAssignments(
      state.opportunities.filter((o) => o.id !== p.id && o.stage === p.stage),
    );
    const before = p.beforeId
      ? (peers.find((o) => o.id === p.beforeId) ??
        fail("The destination neighbor changed.", 409))
      : null;
    const after = p.afterId
      ? (peers.find((o) => o.id === p.afterId) ??
        fail("The destination neighbor changed.", 409))
      : null;
    const order = boardOrderBetween(
      after ?? (!before ? (peers.at(-1) ?? null) : null),
      before,
      opportunity.id,
    );
    if (p.stage !== opportunity.stage)
      opportunity.stageEnteredOn = relationshipDate(at, state.studio.timezone);
    Object.assign(opportunity, {
      stage: p.stage,
      boardOrder: order,
      revision: opportunity.revision + 1,
    });
    return { id: opportunity.id };
  }
  if (action === "interaction.log") {
    const p = parseCommandInput(action, raw, fail);
    if ((state.interactions?.length ?? 0) >= INTERACTION_LIMIT)
      fail(
        "The studio has reached its interaction storage limit. Export and review records before adding more.",
        409,
      );
    const { followUp, contactFollowUp, ...fields } = p;
    assertOperationalReviewRoom(state, [
      ...(p.audience !== "finance" && safeWorkflowText(p.summary)
        ? [{ collection: "interactions" as const }]
        : []),
      ...(followUp && safeWorkflowText(followUp.nextFollowUp)
        ? [
            {
              collection: "organizations" as const,
              id: p.organizationId ?? undefined,
            },
          ]
        : []),
      ...(contactFollowUp && safeWorkflowText(contactFollowUp.nextFollowUp)
        ? [{ collection: "contacts" as const, id: contactFollowUp.contactId }]
        : []),
    ]);
    const touch: Interaction = {
      ...fields,
      id: randomUUID(),
      authorId: actor.id,
      revision: 1,
    };
    validateTouch(state, touch, fail);
    if (touch.occurredOn > state.studio.today)
      fail(
        "Record a touch on the day it happened; future conversations belong in a follow-up.",
      );
    const company = state.organizations.find((o) => o.id === p.organizationId)!;
    if (followUp) {
      if (!company) fail("Choose a company for this follow-up.");
      if (followUp.expectedOrganizationRevision !== (company.revision ?? 1))
        fail("This company changed. Reopen it before saving.", 409);
      validateRelationshipCompanyPatch(state, actor, followUp, fail, company);
    }
    if (contactFollowUp) {
      const contact = state.contacts?.find(
        (c) => c.id === contactFollowUp.contactId,
      );
      if (!contact || !touch.contactIds.includes(contact.id))
        fail("The follow-up contact must be a participant.");
      if (contact.revision !== contactFollowUp.expectedContactRevision)
        fail("This contact changed. Reopen it before saving.", 409);
      validateRelationshipPatch(
        state,
        actor,
        contactFollowUp,
        fail,
        "contacts",
        contact,
      );
      applyContactAction(
        state,
        actor,
        "contact.update",
        {
          id: contact.id,
          expectedContactRevision: contactFollowUp.expectedContactRevision,
          nextFollowUpOn: contactFollowUp.nextFollowUpOn,
          nextFollowUp: contactFollowUp.nextFollowUp,
        },
        fail,
        at,
      );
    }
    (state.interactions ??= []).push(touch);
    if (followUp)
      Object.assign(company, {
        nextFollowUpOn: followUp.nextFollowUpOn,
        nextFollowUp: followUp.nextFollowUp,
        revision: (company.revision ?? 1) + 1,
      });
    return { id: touch.id };
  }
  const touch =
    state.interactions?.find((i) => i.id === input.id) ??
    fail("Interaction not found", 404);
  if (action === "interaction.remove") {
    const p = parseCommandInput(action, raw, fail);
    if (p.expectedInteractionRevision !== touch.revision)
      fail("This interaction changed. Reopen it before removing it.", 409);
    state.interactions = state.interactions!.filter((i) => i.id !== touch.id);
    return { id: touch.id };
  }
  const p = parseCommandInput("interaction.update", raw, fail);
  if (p.expectedInteractionRevision !== touch.revision)
    fail("This interaction changed. Reopen it before saving.", 409);
  if (
    !canAccessFinance(actor) &&
    p.summary !== undefined &&
    operationalReview(state, "interactions", touch)?.fields.summary !==
      touch.summary
  )
    fail("This summary needs Partner review before it can be replaced.", 409);
  if (
    p.summary !== undefined &&
    safeWorkflowText(p.summary) &&
    (p.audience ?? touch.audience) !== "finance"
  )
    assertOperationalReviewRoom(state, [
      { collection: "interactions", id: touch.id },
    ]);
  const { expectedInteractionRevision: _revision, ...patch } = p;
  const next = { ...touch, ...patch, revision: touch.revision + 1 };
  validateTouch(state, next, fail);
  if (next.occurredOn > state.studio.today)
    fail("A recorded touch cannot be in the future.");
  Object.assign(touch, next);
  return { id: touch.id };
}
