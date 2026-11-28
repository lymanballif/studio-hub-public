import type { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import type { Person, Project, StudioState } from "../shared/types.js";
import {
  canManageProposals,
  optionSchedule,
  proposalDeliveryPhases,
  proposalSelectionScope,
  resolveProposalRates,
} from "../shared/proposals.js";
import {
  phaseHandoff,
  type HandoffPhase,
} from "../shared/proposal-staffing.js";
import { publishOperationalFields } from "./operational-review.js";
import { financialNarrative, financialArtifact } from "./financial-privacy.js";
import { relationshipDate } from "../shared/relationships.js";
import { parseCommandInput } from "./commands.js";

import {
  PROPOSAL_WON_SCHEMA_VERSION,
  type proposalWinSchema,
  type opportunityWinSchema,
} from "./opportunity-win-schemas.js";

type Fail = (message: string, status?: number) => never;
type Change = {
  result: Record<string, unknown>;
  projectId: string | null;
  text: string;
  audience: "studio" | "project" | "finance";
};
type Apply = (
  state: StudioState,
  action: string,
  payload: Record<string, unknown>,
) => Change;

/** Approval and project handoff commit as one workspace command, using the existing
 * offer authorization, project creation, permission and coverage rules throughout. */
export function applyWinAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
  apply: Apply,
  addStaffing: (
    state: StudioState,
    project: Project,
    deliverableId: string,
    phase: HandoffPhase,
  ) => void,
): Change | null {
  if (action !== "proposal.win" && action !== "opportunity.win") return null;
  if (!canManageProposals(actor))
    fail(
      "Only an active internal Partner with financial access can record a win",
      403,
    );
  const input = parseCommandInput(action, raw, fail) as
    | z.infer<typeof proposalWinSchema>
    | z.infer<typeof opportunityWinSchema>;
  for (const ownerId of [input.creativeOwnerId, input.deliveryOwnerId]) {
    if (
      !state.people.some(
        (p) => p.id === ownerId && p.active !== false && p.type === "Employee",
      )
    )
      fail("Choose active internal creative and delivery owners");
  }
  // Even a failed direct domain call cannot leave a partly created offer/project.
  const next = structuredClone(state),
    at = now.toISOString();
  const proposalInput =
    action === "proposal.win"
      ? (input as z.infer<typeof proposalWinSchema>)
      : null;
  const opportunityInput =
    action === "opportunity.win"
      ? (input as z.infer<typeof opportunityWinSchema>)
      : null;
  const proposal = proposalInput
    ? (next.proposals?.find((p) => p.id === proposalInput.id) ??
      fail("Proposal not found", 404))
    : null;
  if (proposal && proposalInput) {
    if (
      proposalInput.selection.kind === "retainer" &&
      (proposalInput.importProposalPlan || proposalInput.importProposalStaffing)
    )
      fail("Dated phase and team imports apply to packages only");
    if (
      proposalInput.importProposalStaffing &&
      proposalInput.importProposalPlan === false
    )
      fail("Import the proposal schedule to staff its phases");
    if (proposal.won)
      fail("This proposal is already won. Open its existing project.", 409);
    if (proposal.archived)
      fail("Restore the proposal before recording its win", 409);
    if (proposal.revision !== proposalInput.expectedProposalRevision)
      fail(
        "This proposal changed. Reopen Mark as won to review the saved plan.",
        409,
      );
    if (
      !(
        proposalInput.selection.kind === "package"
          ? proposal.options
          : proposal.retainers
      ).some((p) => p.id === proposalInput.selection.id)
    )
      fail("Choose a package or retainer from this proposal");
    const selected = (
      proposalInput.selection.kind === "package"
        ? proposal.options
        : proposal.retainers
    ).find((p) => p.id === proposalInput.selection.id)!;
    if (
      !selected.name.trim() ||
      /^package\s*\d+$/i.test(selected.name.trim()) ||
      !selected.summary.trim()
    )
      fail(
        "Give the selected package a client-facing name and summary before recording approval.",
        409,
      );
    if (
      proposal.ownerId &&
      !next.people.some(
        (p) => p.id === proposal.ownerId && canManageProposals(p),
      )
    )
      fail(
        "Choose a proposal owner with proposal access before recording approval.",
        409,
      );
    if (proposalInput.selection.kind === "retainer" && !proposalInput.months)
      fail("Record the approved retainer term in months");
    if (
      proposalInput.selection.kind === "package" &&
      proposalInput.months !== undefined
    )
      fail("A package does not have a monthly retainer term");
    for (const fill of proposalInput.phaseDeliverables ?? []) {
      const phase =
        proposalInput.selection.kind === "package"
          ? proposal.phases.find(
              (p) =>
                p.id === fill.phaseId &&
                p.optionIds.includes(proposalInput.selection.id),
            )
          : undefined;
      if (!phase) fail("Choose a phase from the selected package");
      // Only missing deliverables are recorded here; written scope changes belong in the proposal.
      if (phase.deliverables.trim())
        fail(
          "This phase already has deliverables. Edit the proposal to change them.",
          409,
        );
      phase.deliverables = fill.deliverables;
    }
    // The approval record then cites the proposal revision that includes the recorded deliverables.
    if (proposalInput.phaseDeliverables?.length) {
      proposal.revision += 1;
      proposal.updatedAt = at;
    }
  }
  const phases =
    proposal && proposalInput
      ? proposalDeliveryPhases(proposal, proposalInput.selection)
      : [];
  if (
    proposal &&
    (!phases.length ||
      phases.some((p) => !p.name.trim() || !p.deliverables.trim()))
  )
    fail(
      "Add the approved phases and deliverables to the proposal before marking it won",
    );
  const fullScope =
    proposal && proposalInput
      ? proposalSelectionScope(proposal, proposalInput.selection)
      : "";
  const scopeHash = createHash("sha256").update(fullScope).digest("hex");
  const inheritedScope =
    fullScope.length <= 7000
      ? fullScope
      : `Approved ${proposal!.name}, proposal ${proposal!.id}, revision ${proposal!.revision}, selected ${proposalInput!.selection.kind} ${proposalInput!.selection.id}. Complete scope and deliverables retained in this proposal and project. Scope SHA-256: ${scopeHash}.`;
  if (
    proposalInput?.scope !== undefined &&
    proposalInput.scope !== inheritedScope
  )
    fail(
      "Scope and deliverables come from the selected proposal. Update the proposal before recording changed scope.",
      409,
    );
  const opportunityId = proposalInput
    ? proposalInput.opportunityId
    : opportunityInput!.id;
  let opportunity = opportunityId
    ? (next.opportunities.find((o) => o.id === opportunityId) ??
      fail("Pipeline opportunity not found", 404))
    : null;
  if (opportunity) {
    if (
      opportunity.convertedProjectId ||
      opportunity.lifecycle === "Won" ||
      next.projects.some((p) => p.opportunityId === opportunity!.id)
    )
      fail("This opportunity is already won. Open its existing project.", 409);
    if (!["Active", "Paused"].includes(opportunity.lifecycle))
      fail("Reopen the opportunity before recording a win", 409);
    if (input.expectedOpportunityRevision !== opportunity.revision)
      fail(
        "This opportunity changed. Reopen Mark as won before continuing.",
        409,
      );
    if (!next.organizations.some((c) => c.id === opportunity!.organizationId))
      fail("Link a saved client before recording a win");
    if (proposal && opportunity.organizationId !== proposal.organizationId)
      fail("Choose a pipeline opportunity for this proposal’s client");
    if (proposal && opportunity.currency !== proposal.currency)
      fail(
        "The proposal and pipeline opportunity must use the same currency",
        409,
      );
  } else if (proposal) {
    opportunity = {
      id: randomUUID(),
      name: proposal.name,
      organizationId: proposal.organizationId,
      ownerId: next.people.some(
        (p) =>
          p.id === proposal.ownerId &&
          p.active !== false &&
          p.type === "Employee",
      )
        ? proposal.ownerId
        : actor.id,
      currency: proposal.currency,
      stage: "Scoping",
      lifecycle: "Active",
      description: proposal.brief,
      nextAction: "",
      nextActionDate: null,
      source: "",
      valueCents: null,
      probability: null,
      stageEnteredOn: relationshipDate(at, next.studio.timezone),
      revision: 1,
    };
    next.opportunities.push(opportunity);
  } else fail("Choose a pipeline opportunity");
  const opp = opportunity!;
  let monthlyFeeCents: number | null = null,
    months: number | null = null;
  if (proposalInput?.selection.kind === "retainer") {
    monthlyFeeCents = proposalInput.feeCents;
    months = proposalInput.months!;
  }
  const feeCents =
    monthlyFeeCents === null
      ? "feeCents" in input
        ? input.feeCents
        : null
      : monthlyFeeCents * months!;
  if (
    feeCents !== null &&
    (!Number.isSafeInteger(feeCents) || feeCents > 100000000000)
  )
    fail("The agreed contract value exceeds the supported amount");
  let offerId: string;
  if (opportunityInput?.source === "offer") {
    const offer =
      next.offers.find((o) => o.id === opportunityInput.offerId) ??
      fail("Offer not found", 404);
    if (offer.opportunityId !== opp.id)
      fail("Choose an offer from this opportunity");
    if (
      offer.feeCents == null ||
      !offer.scope.trim() ||
      !offer.artifactText?.trim()
    )
      fail("The approved offer needs its exact scope, price and text");
    if (offer.currency !== opp.currency)
      fail("The offer and opportunity must use the same currency", 409);
    offerId = offer.id;
    if (offer.status === "Draft")
      apply(next, "offer.issue", { id: offerId, evidence: input.evidence });
    if (offer.status === "Issued")
      apply(next, "offer.authorize", { id: offerId, evidence: input.evidence });
  } else {
    const selection =
      proposalInput && proposal
        ? (proposalInput.selection.kind === "package"
            ? proposal.options
            : proposal.retainers
          ).find((p) => p.id === proposalInput.selection.id)!
        : null;
    const title = proposal
      ? `${proposal.name} · ${selection!.name}`.slice(0, 200)
      : (
          opportunityInput as z.infer<typeof opportunityWinSchema> & {
            title: string;
          }
        ).title;
    const scope = proposal
      ? inheritedScope
      : (input as { scope: string }).scope;
    const terms =
      monthlyFeeCents === null
        ? ""
        : `\nMonthly fee: ${(monthlyFeeCents / 100).toFixed(2)} ${opp.currency}. Term: ${months} months.`;
    const artifactText = `Client approval record\n${title}\n\n${scope}\n\nAgreed contract fee: ${(feeCents! / 100).toFixed(2)} ${opp.currency}.${terms}`;
    // This records the operator-confirmed approved terms; it never claims to send a message.
    offerId = String(
      apply(next, "offer.create", {
        opportunityId: opp.id,
        title,
        scope,
        feeCents,
        currency: opp.currency,
        artifactText,
      }).result.id,
    );
    apply(next, "offer.issue", { id: offerId, evidence: input.evidence });
    apply(next, "offer.authorize", { id: offerId, evidence: input.evidence });
  }
  const converted = apply(next, "opportunity.convert", {
    id: opp.id,
    offerId,
    name:
      proposal?.name ??
      (opportunityInput?.source === "manual"
        ? opportunityInput.title
        : opp.name),
    creativeOwnerId: input.creativeOwnerId,
    deliveryOwnerId: input.deliveryOwnerId,
    agreedDate: input.agreedDate,
    kickoffEstimatedHours: input.kickoffEstimatedHours,
    kickoffDueDate: input.kickoffDueDate,
    expectedBillingDate:
      monthlyFeeCents === null ? input.expectedBillingDate : null,
  });
  const projectId = String(converted.result.id),
    project = next.projects.find((p) => p.id === projectId)!;
  if (proposal && proposalInput) {
    const selected = (
      proposalInput.selection.kind === "package"
        ? proposal.options
        : proposal.retainers
    ).find((p) => p.id === proposalInput.selection.id)!;
    project.description = proposal.brief;
    project.purpose = proposal.outcome || proposal.brief;
    project.direction = selected.summary;
    const first = next.deliverables.find((d) => d.projectId === projectId)!;
    const importSchedule =
      proposalInput.selection.kind === "package" &&
      (proposalInput.importProposalPlan ?? true);
    const schedule = importSchedule
      ? optionSchedule(proposal, selected.id).phases
      : [];
    if (importSchedule) project.startDate = proposal.startDate;
    const inherited = phases.map((phase, index) => {
      const scheduled = schedule[index];
      const plan =
        scheduled &&
        phaseHandoff(next.people, selected.id, proposal.startDate, scheduled);
      const dueDate = plan?.dueDate ?? null;
      const deliverableId =
        index === 0
          ? first.id
          : String(
              apply(next, "deliverable.create", {
                projectId,
                title: phase.name,
                description: phase.deliverables,
                dueDate,
              }).result.id,
            );
      const deliverable = next.deliverables.find(
        (d) => d.id === deliverableId,
      )!;
      deliverable.title = phase.name;
      deliverable.description = phase.deliverables;
      deliverable.dueDate = dueDate;
      deliverable.status = "Not started";
      if (plan && (proposalInput.importProposalStaffing ?? true))
        addStaffing(next, project, deliverableId, plan);
      // The confirmed handoff publishes only operational copy, with the same
      // financial screening used by ordinary work creation and projections.
      const fields = Object.fromEntries(
        Object.entries({
          title: deliverable.title,
          description: deliverable.description,
        }).filter(([, v]) => !financialNarrative(v) && !financialArtifact(v)),
      );
      if (Object.keys(fields).length)
        publishOperationalFields(
          next,
          "deliverables",
          deliverable,
          fields,
          actor.id,
          at,
          true,
        );
      return {
        sourcePhaseId: phase.sourcePhaseId,
        name: phase.name,
        deliverableId: deliverable.id,
        weeks: phase.weeks,
        offsetWeeks: phase.offsetWeeks,
        revisions: phase.revisions,
      };
    });
    project.proposalPlan = {
      proposalId: proposal.id,
      proposalRevision: proposal.revision,
      selection: { ...proposalInput.selection },
      scopeHash,
      phases: inherited,
    };
    project.activePhaseId = inherited[0].deliverableId;
    project.phase = inherited[0].name;
    const fields = Object.fromEntries(
      Object.entries({
        name: project.name,
        phase: project.phase,
        description: project.description,
        purpose: project.purpose,
        direction: project.direction,
        brief: project.brief,
      }).filter(([, v]) => !financialNarrative(v) && !financialArtifact(v)),
    );
    if (Object.keys(fields).length)
      publishOperationalFields(
        next,
        "projects",
        project,
        fields,
        actor.id,
        at,
        true,
      );
  }
  if (monthlyFeeCents !== null) {
    // The approved finite monthly scope is kept in the source offer. Retainer
    // entitlement, rollover and renewal rules require their own explicit terms.
    if (input.expectedBillingDate) {
      const [year, month, day] = input.expectedBillingDate
          .split("-")
          .map(Number),
        endMonth = month - 1 + months! - 1;
      const endDate = new Date(
        Date.UTC(
          year,
          endMonth,
          Math.min(day, new Date(Date.UTC(year, endMonth + 1, 0)).getUTCDate()),
        ),
      )
        .toISOString()
        .slice(0, 10);
      if (endDate > "2100-12-31")
        fail("Keep the approved billing term within 2100");
      project.paymentTerms = {
        kind: "Monthly",
        amountCents: monthlyFeeCents,
        startDate: input.expectedBillingDate,
        endDate,
      };
    }
  }
  const winningOffer = next.offers.find((o) => o.id === offerId)!;
  opp.valueCents = winningOffer.feeCents;
  opp.probability = 100;
  opp.nextAction = "Confirm the delivery plan and kickoff requirements";
  opp.nextActionDate = input.kickoffDueDate;
  if (proposal && proposalInput) {
    const frozen = resolveProposalRates(proposal, next.people),
      selection = (
        proposalInput.selection.kind === "package"
          ? frozen.options
          : frozen.retainers
      ).find((p) => p.id === proposalInput.selection.id)!;
    Object.assign(proposal, frozen, {
      opportunityId: opp.id,
      revision: proposal.revision + 1,
      updatedAt: at,
      won: {
        projectId,
        offerId,
        proposalRevision: proposal.revision,
        selection: { ...proposalInput.selection, name: selection.name },
        feeCents: winningOffer.feeCents!,
        monthlyFeeCents,
        months,
        scope: winningOffer.scope,
        evidence: input.evidence,
        recordedAt: at,
        recordedBy: actor.id,
      },
    });
    next.schemaVersion = Math.max(
      next.schemaVersion ?? 1,
      PROPOSAL_WON_SCHEMA_VERSION,
    );
  }
  Object.assign(state, next);
  return {
    result: {
      id: projectId,
      projectId,
      offerId,
      opportunityId: opp.id,
      ...(proposal ? { proposalId: proposal.id } : {}),
    },
    projectId,
    text: proposal
      ? `Won proposal and created project: ${proposal.name}`
      : `Won opportunity and created project: ${opp.name}`,
    audience: "finance",
  };
}
