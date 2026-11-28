import { randomUUID } from "node:crypto";
import type { StudioState, Person } from "../shared/types.js";
/** Only prospective explicit authorization/handoff actions establish this source mapping.
 * Startup migration never reconstructs agreement acceptance from old project names or billing. */
export function recordAuthorizedOfferCoverage(
  state: StudioState,
  actor: Person,
  action: string,
  input: unknown,
  result: Record<string, unknown>,
  now: Date,
) {
  if (action !== "offer.authorize" && action !== "opportunity.convert") return;
  const payload = input as { id?: string; offerId?: string };
  const offer = state.offers.find(
    (o) =>
      o.id === (action === "offer.authorize" ? payload.id : payload.offerId),
  );
  if (
    !offer ||
    offer.status !== "Authorized" ||
    !offer.authorizationEvidence.trim()
  )
    return;
  const clientId = state.opportunities.find(
    (o) => o.id === offer.opportunityId,
  )?.organizationId;
  if (!clientId) return;
  state.agreements ??= [];
  let agreement = state.agreements.find((a) =>
    a.versions.some(
      (v) => v.sourceOfferId === offer.id && v.status === "approved",
    ),
  );
  if (!agreement) {
    agreement = {
      id: randomUUID(),
      clientId,
      title: offer.title,
      type: "project",
      versions: [
        {
          id: randomUUID(),
          version: 1,
          status: "approved",
          scope: offer.scope,
          terms: offer.artifactText ?? "",
          effectiveFrom: null,
          effectiveTo: null,
          evidence: offer.authorizationEvidence,
          sourceOfferId: offer.id,
          predecessorId: null,
          recordedBy: actor.id,
          recordedAt: now.toISOString(),
          retainer: null,
        },
      ],
    };
    state.agreements.push(agreement);
  }
  const projectId =
    typeof result.projectId === "string"
      ? result.projectId
      : typeof result.id === "string"
        ? result.id
        : null;
  if (
    action === "opportunity.convert" &&
    projectId &&
    state.projects.some((p) => p.id === projectId && p.clientId === clientId)
  ) {
    const version = agreement.versions.find(
      (v) => v.sourceOfferId === offer.id && v.status === "approved",
    )!;
    state.workCoverage ??= [];
    if (
      !state.workCoverage.some(
        (c) =>
          c.projectId === projectId &&
          c.agreementId === agreement.id &&
          c.versionId === version.id,
      )
    )
      state.workCoverage.push({
        id: randomUUID(),
        agreementId: agreement.id,
        versionId: version.id,
        projectId,
        deliverableId: null,
        taskId: null,
        status: "confirmed",
        originId: null,
        recordedBy: actor.id,
        recordedAt: now.toISOString(),
      });
  }
}
