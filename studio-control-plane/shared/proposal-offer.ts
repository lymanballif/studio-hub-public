import { optionSchedule, type Proposal } from "./proposals.js";
import { proposalPricingState } from "./sales-handoff.js";
import type { StudioState } from "./types.js";
export interface ProposalOfferSource {
  proposalId: string;
  organizationId: string;
  proposalRevision: number;
  preparedAt: string;
  optionId: string;
  retainerIds: string[];
  startDate: string | null;
  phases: {
    name: string;
    deliverables: string;
    weeks: number | null;
    revisions: number | null;
    offsetWeeks: number;
    startWeek: number;
    endWeek: number;
  }[];
}
/** Immutable, allowlisted client content: no people, rates, costs, margins or planning notes. */
export function proposalOfferDraft(
  proposal: Proposal,
  state: StudioState,
  input: {
    optionId: string;
    retainerIds?: string[];
    title?: string;
    terms?: string;
  },
  fail: (message: string, status?: number) => never,
) {
  const snapshot = proposal.planningSnapshot;
  if (proposalPricingState(proposal, state) !== "current")
    fail("Prepare current proposal pricing before creating an offer", 409);
  const opportunity = state.opportunities.find(
    (item) => item.id === proposal.opportunityId,
  );
  if (
    !opportunity ||
    !opportunity.organizationId ||
    opportunity.organizationId !== proposal.organizationId
  )
    fail(
      "Link this proposal to an opportunity for the same client before creating an offer",
      409,
    );
  if (opportunity.convertedProjectId)
    fail(
      "This opportunity is already handed off. Record a change on its project.",
      409,
    );
  const option = proposal.options.find((item) => item.id === input.optionId),
    price = snapshot!.options.find((item) => item.id === input.optionId);
  if (!option || price?.priceCents == null)
    fail("Choose a priced package from this prepared proposal");
  const retainerIds = input.retainerIds ?? [];
  if (new Set(retainerIds).size !== retainerIds.length)
    fail("Choose each retainer only once");
  let feeCents = price!.priceCents!;
  const money = (cents: number) =>
    `${proposal.currency} ${(cents / 100).toFixed(2)}`;
  const retainers = retainerIds.map((id) => {
    const retainer = proposal.retainers.find((item) => item.id === id),
      priced = snapshot!.retainers.find((item) => item.id === id);
    if (!retainer || priced?.priceCents == null || !priced.months)
      fail("Choose a prepared retainer with a fixed duration");
    const total = priced!.priceCents! * priced!.months!;
    feeCents += total;
    return `${retainer!.name}: ${retainer!.summary}\n${money(priced!.priceCents!)} per month for ${priced!.months} months; commitment ${money(total)}.`;
  });
  if (!Number.isSafeInteger(feeCents) || feeCents > 100000000000)
    fail("The selected offer exceeds the supported fee limit");
  const phases = optionSchedule(proposal, input.optionId).phases.map(
    ({ phase, startWeek, endWeek }) => ({
      name: phase.name,
      deliverables: phase.deliverables,
      weeks: phase.weeks,
      revisions: phase.revisions,
      offsetWeeks: phase.offsetWeeks,
      startWeek,
      endWeek,
    }),
  );
  const scope = [
    option!.name,
    option!.summary,
    proposal.startDate && `Proposed start: ${proposal.startDate}`,
    proposal.brief,
    proposal.outcome && `Outcome: ${proposal.outcome}`,
    ...phases.map(
      (phase) =>
        `${phase.name} (weeks ${phase.startWeek + 1}–${phase.endWeek}; ${phase.revisions ?? 0} revision rounds)\n${phase.deliverables}`,
    ),
    proposal.exclusions && `Exclusions: ${proposal.exclusions}`,
    proposal.responsibilities &&
      `Responsibilities: ${proposal.responsibilities}`,
    proposal.assumptions && `Assumptions: ${proposal.assumptions}`,
    ...retainers,
  ]
    .filter(Boolean)
    .join("\n\n");
  const artifactText = [
    input.title ?? `${proposal.name} — ${option!.name}`,
    `Client: ${state.organizations.find((item) => item.id === proposal.organizationId)?.name ?? "Unknown client"}`,
    scope,
    `Package fee: ${money(price!.priceCents!)}`,
    `Total committed fee: ${money(feeCents)}`,
    input.terms && `Terms: ${input.terms}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  if ((input.title ?? `${proposal.name} — ${option!.name}`).length > 200)
    fail("Shorten the offer title to 200 characters");
  if (scope.length > 12000 || artifactText.length > 12000)
    fail(
      "The selected scope exceeds the offer text limit; shorten the proposal scope before creating the offer",
    );
  return {
    opportunityId: opportunity.id,
    title: input.title ?? `${proposal.name} — ${option!.name}`,
    scope,
    feeCents,
    currency: proposal.currency,
    artifactText,
    proposalSource: {
      proposalId: proposal.id,
      organizationId: proposal.organizationId,
      proposalRevision: proposal.revision,
      preparedAt: snapshot!.preparedAt,
      optionId: input.optionId,
      retainerIds: [...retainerIds],
      startDate: proposal.startDate,
      phases,
    } satisfies ProposalOfferSource,
  };
}
