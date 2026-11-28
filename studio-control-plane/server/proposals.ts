import { randomUUID } from "node:crypto";
import type { Person, StudioState } from "../shared/types.js";
import {
  canManageProposals,
  defaultOptionName,
  optionPricing,
  proposalBasis,
  proposalIssues,
  proposalSnapshotPrices,
  resolveProposalRates,
  retainerPricing,
  type Proposal,
} from "../shared/proposals.js";
import { isCommandName, parseCommandInput } from "./commands.js";
import {
  normalizeProposal,
  PROPOSAL_PACKAGES_SCHEMA_VERSION,
  proposalRecordSchema,
  validateProposalReferences,
  validateProposalScheduleEdit,
} from "./proposal-schemas.js";
type Fail = (message: string, status?: number) => never;
export function authorizeProposalReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  fail: Fail,
) {
  if (!action.startsWith("proposal.")) return false;
  if (!canManageProposals(actor))
    fail(
      "Only an active internal Partner with financial access can manage proposals",
      403,
    );
  if (
    action !== "proposal.create" &&
    !state.proposals?.some((proposal) => proposal.id === payload.id)
  )
    fail("Proposal not found", 404);
  return true;
}
export function applyProposalAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (!action.startsWith("proposal.")) return null;
  if (!isCommandName(action)) fail("Unknown proposal action", 400);
  if (!canManageProposals(actor))
    fail(
      "Only an active internal Partner with financial access can manage proposals",
      403,
    );
  const input = parseCommandInput(action, raw, fail) as Record<string, any>;
  const proposals = (state.proposals ??= []);
  const at = now.toISOString();
  let target: Proposal;
  if (action === "proposal.create") {
    if (proposals.length >= 500)
      fail("The studio has reached the limit of 500 proposal records");
    const lead = state.opportunities.find(
      (item) => item.id === input.opportunityId,
    );
    const leadOwner = state.people.find(
      (person) =>
        person.id === lead?.ownerId &&
        person.active !== false &&
        person.type !== "Contractor",
    );
    target = {
      id: randomUUID(),
      name: input.name,
      organizationId: input.organizationId,
      opportunityId: input.opportunityId ?? null,
      ownerId:
        input.ownerId === undefined
          ? (leadOwner?.id ?? actor.id)
          : input.ownerId,
      currency: state.studio.currency,
      brief: lead?.description ?? "",
      outcome: "",
      exclusions: "",
      responsibilities: "",
      assumptions: "",
      startDate: null,
      phases: [],
      expenses: [],
      options: [
        {
          id: randomUUID(),
          name: defaultOptionName(0),
          summary: "",
          recommended: false,
          targetMarginPercent: null,
          priceCents: null,
        },
      ],
      retainers: [],
      contingencyPercent: null,
      costBasis: "",
      budgetCents: null,
      budgetSource: "",
      budgetCovers: "",
      questions: [],
      archived: false,
      createdAt: at,
      updatedAt: at,
      revision: 1,
      planningSnapshot: null,
    };
  } else {
    target =
      proposals.find((proposal) => proposal.id === input.id) ??
      fail("Proposal not found", 404);
  }
  if (action === "proposal.update") {
    if (target.won)
      fail(
        "This proposal is won. Its approved plan is retained with the project.",
        409,
      );
    if (target.archived)
      fail("Restore the proposal before changing its plan", 409);
    if (
      input.expectedProposalRevision !== undefined &&
      input.expectedProposalRevision !== target.revision
    )
      fail(
        "This proposal changed while you were editing. Your edits are still here. Reload the saved proposal before continuing.",
        409,
      );
    const previous = target;
    const { id: _, expectedProposalRevision: __, ...patch } = input;
    target = normalizeProposal(
      { ...target, ...patch, updatedAt: at, revision: target.revision + 1 },
      previous,
      fail,
    );
    validateProposalScheduleEdit(target, previous, fail);
  } else if (action === "proposal.prepare-pricing") {
    if (target.won)
      fail(
        "This proposal is won. Its approved pricing is retained with the project.",
        409,
      );
    if (target.archived)
      fail("Restore the proposal before preparing pricing", 409);
    target = resolveProposalRates(target, state.people, state.studio.today);
    const issues = proposalIssues(target, state);
    if (issues.length)
      fail("Resolve the planning items before pricing: " + issues[0].text, 409);
    const unpriced = [
      ...target.options.map((option) =>
        optionPricing(target, option.id, state.people),
      ),
      ...target.retainers.map((retainer) =>
        retainerPricing(target, retainer, state.people),
      ),
    ].some(
      (pricing) => pricing.costCents == null || pricing.priceCents == null,
    );
    if (unpriced)
      fail(
        "Complete every package and retainer cost and price before preparing the brief",
        409,
      );
    target = {
      ...target,
      planningSnapshot: {
        preparedAt: at,
        preparedBy: actor.id,
        basis: proposalBasis(target, state),
        ...proposalSnapshotPrices(target, state),
      },
      updatedAt: at,
      revision: target.revision + 1,
    };
  } else if (action === "proposal.archive")
    target = {
      ...resolveProposalRates(
        input.archived ? target : { ...target, archived: false },
        state.people,
        state.studio.today,
      ),
      archived: input.archived,
      updatedAt: at,
      revision: target.revision + 1,
    };
  else if (action !== "proposal.create") fail("Unknown proposal action", 400);
  if (action !== "proposal.archive")
    target = resolveProposalRates(target, state.people, state.studio.today);
  target = proposalRecordSchema.parse(target) as Proposal;
  validateProposalReferences(target, state, fail);
  if (action === "proposal.create") proposals.unshift(target);
  else
    state.proposals = proposals.map((proposal) =>
      proposal.id === target.id ? target : proposal,
    );
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    PROPOSAL_PACKAGES_SCHEMA_VERSION,
  );
  return {
    result: { id: target.id },
    projectId: null,
    text:
      action === "proposal.create"
        ? `Started proposal: ${target.name}`
        : action === "proposal.prepare-pricing"
          ? `Prepared proposal brief with prices: ${target.name}`
          : action === "proposal.archive"
            ? `${target.archived ? "Archived" : "Restored"} proposal: ${target.name}`
            : `Updated proposal plan: ${target.name}`,
    audience: "finance" as const,
  };
}
