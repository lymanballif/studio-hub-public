import { crmAliasIds } from "../shared/crm-records.js";
import type { Person, StudioState } from "../shared/types.js";
import type { CrmCaptureLookup } from "../shared/crm-capture.js";
import { canAccessFinance } from "../shared/permissions.js";
import { relationshipDate } from "../shared/relationships.js";
import { captureImportSchema } from "./crm-capture-schemas.js";
import type { ConnectorResult } from "./connector-imports.js";
import { captureImportState } from "../shared/capture-state.js";

type Fail = (message: string, status?: number) => never;
export function authorizeCaptureImport(
  actor: Person,
  action: string,
  fail: Fail,
): boolean {
  if (action !== "crm.capture.import") return false;
  if (!canAccessFinance(actor))
    fail(
      "Only a Partner with financial access can review captured conversations.",
      403,
    );
  return true;
}

/** Provider evidence becomes studio records only through an explicit atomic studio change. */
export function applyCaptureImport(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  helpers: {
    lookup: CrmCaptureLookup;
    fail: Fail;
    at: string;
    apply: (
      action: string,
      payload: Record<string, unknown>,
    ) => ConnectorResult;
  },
): ConnectorResult | null {
  const { fail, lookup, apply, at } = helpers;
  if (!authorizeCaptureImport(actor, action, fail)) return null;
  const parsed = captureImportSchema.safeParse(raw);
  if (!parsed.success)
    return fail(parsed.error.issues.map((issue) => issue.message).join("; "));
  const input = parsed.data;
  const captured =
    lookup(input.captureId) ??
    fail("This captured item is unavailable. Refresh the inbox.", 404);
  if (
    captureImportState(captured.suppressed, captured.revision, []) ===
    "suppressed"
  )
    fail("Restore the captured item before recording it.", 409);
  if (captured.revision !== input.expectedCaptureRevision)
    fail("This captured item changed. Review the current version.", 409);
  const prior = state.sources
    .filter(
      (source) =>
        source.provider === "crm-capture" && source.externalId === captured.id,
    )
    .sort((a, b) => b.version - a.version);
  const recorded = prior.find((source) => source.version >= captured.revision);
  if (
    captureImportState(
      false,
      captured.revision,
      prior.map((source) => source.version),
    ) === "recorded" &&
    recorded
  )
    return {
      result: { id: recorded.id, alreadyRecorded: true },
      projectId: recorded.projectId,
      text: "Captured evidence is already recorded",
      audience: "finance",
    };

  const opportunity = input.opportunityId
    ? (state.opportunities.find((row) => row.id === input.opportunityId) ??
      fail("Opportunity not found.", 404))
    : null;
  if (opportunity && input.createOpportunity)
    fail("Choose an existing opportunity or create one, not both.");
  const organizationId =
    input.organizationId ?? (opportunity?.organizationId || undefined);
  if (
    organizationId &&
    !state.organizations.some((row) => row.id === organizationId)
  )
    fail("Company not found.", 404);
  if (opportunity && organizationId !== opportunity.organizationId)
    fail("The opportunity belongs to another company.");
  if (prior.length && prior[0]!.organizationId !== (organizationId ?? null))
    fail(
      "This item was previously recorded for another company. Keep its original association and add a correction note.",
      409,
    );
  let contactId = input.contactId;
  if (contactId && input.createContact)
    fail("Choose an existing contact or create one, not both.");
  const contact = contactId
    ? (state.contacts?.find((row) => row.id === contactId) ??
      fail("Contact not found.", 404))
    : null;
  if (
    contact &&
    organizationId &&
    !(state.contacts ?? []).some(
      (row) =>
        crmAliasIds(state, "contact", contact.id).includes(row.id) &&
        row.affiliations.some((link) =>
          crmAliasIds(state, "organization", organizationId).includes(
            link.organizationId,
          ),
        ),
    )
  )
    fail("The selected contact needs a connection to this company first.");
  const ownerId = input.ownerId ?? captured.ownerId ?? actor.id;
  const owner = state.people.find((row) => row.id === ownerId);
  if (!owner || !canAccessFinance(owner))
    fail(
      "Choose an active Partner with financial access as the capture owner.",
    );
  if (input.createContact) {
    if (!captured.email)
      fail("A captured email address is required to create this contact.");
    const existing = state.contacts?.find((row) =>
      [...row.emails, ...row.affiliations.flatMap((link) => link.emails)].some(
        (email) => email.toLowerCase() === captured.email.toLowerCase(),
      ),
    );
    if (existing)
      fail(
        "This email is already on a contact. Select the existing person.",
        409,
      );
    contactId = String(
      apply("contact.create", {
        name: captured.name || captured.email,
        emails: [captured.email],
        ...(organizationId
          ? { affiliation: { organizationId, emails: [captured.email] } }
          : {}),
      }).result.id,
    );
  }
  if (!organizationId && !contactId)
    fail("Choose a company or contact before recording this evidence.");
  if (input.createOpportunity && captured.meetingStatus === "cancelled")
    fail("A cancelled meeting cannot create an inquiry.");
  let opportunityId = opportunity?.id;
  if (input.createOpportunity) {
    const due = input.responseDueAt ?? captured.responseDueAt;
    opportunityId = String(
      apply("opportunity.create", {
        name: (captured.subject || "New inquiry").slice(0, 200),
        organizationId: organizationId ?? "",
        contactId: contactId ?? null,
        ownerId,
        stage: "Unknown",
        lifecycle: "Active",
        currency: state.studio.currency,
        description: captured.content.slice(0, 12000),
        source: captured.campaign.utm_source || captured.provider,
        nextAction: "Review the inquiry and agree the next conversation",
        nextActionDate: due
          ? relationshipDate(due, state.studio.timezone)
          : null,
      }).result.id,
    );
  }
  const sourceContext = [
    captured.content,
    `Channel: ${captured.provider}`,
    `Direction: ${captured.direction}`,
    captured.meetingStatus ? `Meeting status: ${captured.meetingStatus}` : "",
    captured.referrer ? `Referrer: ${captured.referrer}` : "",
    ...Object.entries(captured.campaign).map(
      ([key, value]) => `${key}: ${value}`,
    ),
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 12000);
  const projectId = opportunity?.convertedProjectId ?? null;
  const created = apply("source.create", {
    projectId,
    organizationId: organizationId ?? null,
    title: (captured.subject || "Captured conversation").slice(0, 200),
    kind:
      captured.kind === "meeting"
        ? "Meeting"
        : captured.kind === "email"
          ? "Email"
          : "Note",
    content: sourceContext,
    url: captured.sourceUrl,
    author: (captured.name || captured.email || captured.provider).slice(
      0,
      200,
    ),
    occurredAt: captured.occurredAt,
    audience: "finance",
  });
  const source = state.sources.find((row) => row.id === created.result.id)!;
  source.provider = "crm-capture";
  source.externalId = captured.id;
  source.version = captured.revision;
  let interactionId =
    prior.find((row) => row.capture?.interactionId)?.capture?.interactionId ??
    null;
  const occurredOn = relationshipDate(
    captured.occurredAt,
    state.studio.timezone,
  );
  const actualConversation =
    (captured.kind === "email" && captured.direction !== "unknown") ||
    (captured.kind === "meeting" && captured.meetingStatus === "completed");
  if (
    !interactionId &&
    actualConversation &&
    occurredOn <= state.studio.today
  ) {
    interactionId = String(
      apply("interaction.log", {
        kind: captured.kind === "email" ? "Email" : "Meeting",
        occurredOn,
        organizationId: organizationId ?? null,
        contactIds: contactId ? [contactId] : [],
        opportunityId: organizationId ? (opportunityId ?? null) : null,
        projectId,
        summary: [
          captured.subject,
          captured.direction === "unknown" ? "" : captured.direction,
          captured.content,
        ]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 12000),
        audience: "finance",
      }).result.id,
    );
  }
  source.capture = {
    providerExternalId: captured.externalId,
    sourceEventId: captured.sourceEventId,
    receivedAt: captured.receivedAt,
    meetingStartsAt: captured.meetingStartsAt,
    meetingEndsAt: captured.meetingEndsAt,
    referrer: captured.referrer,
    campaign: structuredClone(captured.campaign),
    recordId: captured.id,
    revision: captured.revision,
    provider: captured.provider,
    direction: captured.direction,
    meetingStatus: captured.meetingStatus,
    contactId: contactId ?? null,
    opportunityId: opportunityId ?? null,
    interactionId,
  };
  return {
    result: {
      id: source.id,
      contactId: contactId ?? null,
      opportunityId: opportunityId ?? null,
      interactionId,
    },
    projectId,
    text: "Recorded reviewed conversation evidence",
    audience: "finance",
  };
}
