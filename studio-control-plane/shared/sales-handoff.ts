import { proposalBasis, type Proposal } from "./proposals.js";
import type { Offer, Opportunity, StudioState } from "./types.js";

/** Pricing readiness is derived: changes to a plan or its dependencies can make a snapshot stale. */
export function proposalPricingState(
  proposal: Proposal,
  state: StudioState,
): "archived" | "unprepared" | "stale" | "current" {
  if (proposal.archived) return "archived";
  if (!proposal.planningSnapshot) return "unprepared";
  return proposal.planningSnapshot.basis === proposalBasis(proposal, state)
    ? "current"
    : "stale";
}

type Failure = { ok: false; message: string; status?: number };
type Success<T> = { ok: true; next: T };
type OfferEvent =
  | { type: "issue" }
  | {
      type: "authorize";
      newerVersionExists: boolean;
      acknowledgeOlderVersion: boolean;
    };
type OfferNext = {
  status: Offer["status"];
  opportunityStage: Opportunity["stage"];
};

/** Validate the commercial transition without changing either record. Callers commit both together. */
export function offerTransition(
  offer: Offer,
  opportunity: Opportunity,
  event: OfferEvent,
): Success<OfferNext> | Failure {
  if (event.type === "issue") {
    if (offer.status !== "Draft")
      return { ok: false, message: "Only a draft can be issued", status: 409 };
    if (opportunity.convertedProjectId)
      return {
        ok: false,
        message:
          "This opportunity is already handed off. Record a project change.",
        status: 409,
      };
    if (!opportunity.organizationId)
      return {
        ok: false,
        message: "Link a client before issuing an offer",
        status: 409,
      };
    if (
      offer.proposalSource &&
      offer.proposalSource.organizationId !== opportunity.organizationId
    )
      return {
        ok: false,
        message:
          "The prepared offer belongs to another client. Create a new offer for this opportunity.",
        status: 409,
      };
    if (!offer.artifactText)
      return { ok: false, message: "An exact offer artifact is required" };
    return {
      ok: true,
      next: { status: "Issued", opportunityStage: "Proposal out" },
    };
  }
  if (offer.status !== "Issued")
    return {
      ok: false,
      message: "Authorization must refer to an exact issued offer",
      status: 409,
    };
  if (opportunity.convertedProjectId)
    return {
      ok: false,
      message:
        "This opportunity is already handed off. Record a project change.",
      status: 409,
    };
  if (event.newerVersionExists && !event.acknowledgeOlderVersion)
    return {
      ok: false,
      message:
        "A newer offer exists. Open this opportunity in Pipeline and explicitly acknowledge accepting this older version.",
      status: 409,
    };
  return {
    ok: true,
    next: { status: "Authorized", opportunityStage: "Agreement" },
  };
}

/** The existing-project replay check precedes this guard in the command handler. */
export function handoffTransition(
  opportunity: Opportunity,
  offer: Offer,
  importProposalPlan: boolean,
): Success<{ lifecycle: "Won"; stage: "Agreement" }> | Failure {
  if (!opportunity.organizationId)
    return {
      ok: false,
      message: "Link a client before creating a project",
      status: 409,
    };
  if (
    offer.opportunityId !== opportunity.id ||
    offer.status !== "Authorized" ||
    !offer.issuedAt ||
    !offer.authorizationEvidence
  )
    return {
      ok: false,
      message: "Conversion requires an issued offer and authorization evidence",
      status: 409,
    };
  if (importProposalPlan && !offer.proposalSource)
    return {
      ok: false,
      message: "This offer does not have a reviewed proposal plan to import",
      status: 409,
    };
  return { ok: true, next: { lifecycle: "Won", stage: "Agreement" } };
}
