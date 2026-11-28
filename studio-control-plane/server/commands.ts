import {
  proposalWinSchema,
  opportunityWinSchema,
} from "./opportunity-win-schemas.js";
import { projectFinancialInputSchema } from "./project-financials.js";
import { recordsCommandDefinitions } from "./crm-records-schemas.js";
import { growthCommandDefinitions } from "./crm-growth-schemas.js";
import { captureImportSchema } from "./crm-capture-schemas.js";
import { timeImportSchema } from "./time-import.js";
import { timeSettingsPatchSchema, tagsSchema } from "./time-feature-schemas.js";
import { contractorOnboardingInputSchema } from "./contractor-onboarding.js";
import {
  followUpCompleteSchema,
  followUpRescheduleSchema,
} from "./follow-ups.js";
import { timeOffSchemas } from "./time-off-schemas.js";
import { publicResearchUrl } from "../shared/crm-enrichment.js";
import { OPPORTUNITY_LIFECYCLES } from "../shared/relationships.js";
import {
  relationshipCompanyFields,
  interactionLogSchema,
  interactionUpdateSchema,
  interactionRemoveSchema,
  relationshipSettingsInput,
  opportunityMoveSchema,
  lossFields,
} from "./relationship-schemas.js";
import { officeHoursSchemas } from "./office-hours-schemas.js";
import {
  agreementVersionInput,
  coverageInput,
  obligationInput,
  invoiceCoverageInput,
  servicePeriodInput,
} from "./work-schemas.js";
import {
  companyStatusSchema,
  contactCreateSchema,
  contactUpdateSchema,
  contactAffiliationAddSchema,
  contactAffiliationUpdateSchema,
} from "./crm-schemas.js";
import { mixtapeSchemas } from "./mixtape-schemas.js";
import {
  taskMentionsSchema,
  validCommentMentions,
  attachmentInputSchema,
  commentEmojiSchema,
} from "./task-comment-schema.js";
import { clientTagShape } from "./client-segmentation.js";
import { personalDetailsSchema } from "./person-details.js";
import {
  proposalCreateSchema,
  proposalUpdateSchema,
  proposalIdSchema,
  proposalArchiveSchema,
} from "./proposal-schemas.js";
import { operationalCollections } from "./operational-review.js";
import { relationshipSchema, rateSettingsSchema } from "./person-rates.js";
import { z } from "zod";
import {
  bidCreateSchema,
  bidUpdateSchema,
  bidMoveSchema,
} from "./government-bid-schemas.js";
import { friendlyMessage } from "./validation-messages.js";
import { validTimezone } from "./studio-data.js";
import { revenuePlanInputSchema } from "./revenue-plan.js";

/** Request contracts and human guidance live together. Stored-state recovery has separate schemas. */
const text = z.string().trim().min(1).max(8000);
const short = z.string().trim().min(1).max(200);
const emptyText = z.string().max(12000).default("");
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) =>
      !Number.isNaN(Date.parse(d)) &&
      new Date(d).toISOString().slice(0, 10) === d,
    "Use a valid calendar date",
  );
const nullableDate = date.nullable();
const money = z.number().int().min(0).max(100000000000);
const hours = z.number().min(0).max(10000).nullable();
const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
const optionalInput = (schema: z.ZodType) =>
  (
    (schema instanceof z.ZodDefault
      ? schema.removeDefault()
      : schema) as z.ZodType
  ).optional();
const partialShape = (shape: z.ZodRawShape) =>
  Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [
      key,
      optionalInput(schema as z.ZodType),
    ]),
  );
const workingLinkSchema = object({
  id: short,
  title: short,
  url: z
    .string()
    .url()
    .refine((u) => /^https?:/.test(u), "Only HTTP links are supported"),
  kind: z.enum(["Figma", "Document", "Website", "Folder", "Other"]),
});
const assignmentShape = {
  projectId: short,
  deliverableId: short,
  title: short,
  description: emptyText,
  makerId: short,
  reviewerId: short.nullable(),
  dueDate: nullableDate,
  reviewDate: nullableDate.optional(),
  estimatedHours: hours,
  remainingHours: hours,
  blocker: emptyText,
  links: z.array(workingLinkSchema).max(20).optional(),
};
const projectShape = {
  billableByDefault: z.boolean().optional(),
  name: short,
  clientId: short,
  description: emptyText,
  purpose: emptyText,
  direction: emptyText,
  phase: short.default("Kickoff"),
  health: z
    .enum(["On track", "At risk", "Needs attention"])
    .default("On track"),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default("#bccbab"),
  commercialOwnerId: short.nullable(),
  creativeOwnerId: short.nullable(),
  deliveryOwnerId: short.nullable(),
  memberIds: z.array(short).max(100),
  startDate: nullableDate.default(null),
  agreedDate: nullableDate.default(null),
  forecastDate: nullableDate.default(null),
  feeCents: money.nullable().default(null),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default("USD"),
  brief: emptyText,
  links: z.array(workingLinkSchema).max(30).default([]),
};
const opportunityShape = {
  contactId: short.nullable().optional(),
  referrerContactId: short.nullable().optional(),
  ...lossFields,
  ...clientTagShape,
  name: short,
  organizationId: z.union([short, z.literal("")]),
  ownerId: short.nullable(),
  stage: z.enum([
    "Unknown",
    "Discovery",
    "Scoping",
    "Proposal out",
    "Agreement",
  ]),
  lifecycle: z.enum(OPPORTUNITY_LIFECYCLES),
  valueCents: money.nullable().optional(),
  probability: z.number().min(0).max(100).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  nextAction: emptyText,
  nextActionDate: nullableDate,
  source: emptyText,
  description: emptyText,
};
const eventShape = {
  title: short,
  projectId: short.nullable().default(null),
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
  attendeeIds: z.array(short).max(100),
  location: emptyText,
  notes: emptyText,
  allDay: z.boolean().default(false),
};
const timeMetadataShape = {
  tags: tagsSchema.optional(),
  phase: z.string().trim().min(1).max(200).nullable().optional(),
  deliverableId: short.nullable().optional(),
};
const timeShape = {
  allowOverlap: z.boolean().optional(),
  overlapReason: short.optional(),
  personId: short.optional(),
  projectId: short.nullable(),
  assignmentId: short.nullable().optional(),
  ...timeMetadataShape,
  intervalStart: z.string().datetime({ offset: true }).nullable().optional(),
  intervalEnd: z.string().datetime({ offset: true }).nullable().optional(),
  intervalTimezone: z
    .string()
    .max(100)
    .refine(validTimezone, "Use a valid timezone")
    .nullable()
    .optional(),
  date,
  hours: z.number().positive().max(24),
  note: emptyText,
  billable: z.boolean().optional(),
};
const contactEmail = z.union([
  z.literal(""),
  z
    .string()
    .trim()
    .email()
    .max(320)
    .transform((value) => value.toLowerCase()),
]);
const personShape = {
  contractorContactId: short.nullable().optional(),
  personalDetails: personalDetailsSchema.optional(),
  relationship: relationshipSchema.optional(),
  rateSettings: rateSettingsSchema.optional(),
  name: short,
  title: z.string().trim().max(200).default(""),
  email: contactEmail.default(""),
  type: z.enum(["Employee", "Contractor"]),
  role: z.enum(["Partner", "Operations", "Designer"]).default("Designer"),
  financeAccess: z.boolean().default(false),
  weeklyCapacity: z.number().min(0).max(168).nullable().default(null),
  costRateCents: money.nullable().optional(),
  projectIds: z.array(short).max(1000).default([]),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
};
const organizationShape = {
  ...relationshipCompanyFields,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3,4}$/)
    .optional(),
  ...clientTagShape,
  relationshipStatus: companyStatusSchema.optional(),
  primaryContactId: short.nullable().optional(),
  name: short,
  avatarUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) =>
        !value ||
        (value.startsWith("/") && !value.startsWith("//")) ||
        (/^https?:/.test(value) && URL.canParse(value)),
      "Use an HTTP image URL or a local image path",
    )
    .optional(),
  logoUrl: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) =>
        !value ||
        (value.startsWith("/") && !value.startsWith("//")) ||
        (/^https?:/.test(value) && URL.canParse(value)),
      "Use an HTTP image URL or a local image path",
    )
    .optional(),
  website: z
    .string()
    .trim()
    .max(2048)
    .refine(
      (value) => !value || !!publicResearchUrl(value),
      "Use a public HTTPS website",
    )
    .optional(),
  industry: z.string().trim().max(200).default(""),
  contactName: z.string().trim().max(200).default(""),
  email: contactEmail.default(""),
  phoneNumber: z.string().trim().max(100).optional(),
  contacts: z
    .array(
      object({
        name: z.string().trim().max(200),
        emails: z.array(contactEmail).max(20),
        role: z.string().max(200),
        notes: emptyText,
      }),
    )
    .max(100)
    .optional(),
  notes: z.string().max(12000).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .default("#bccbab"),
};
const { projectId: _project, ...editableShape } = assignmentShape;
const evidence = text;
const invoiceFields = {
  number: short,
  amountCents: money,
  issueDate: date,
  dueDate: date,
  source: evidence,
};
const invoiceOptionalFields = z.object(invoiceFields).partial().shape;
const id = "REPLACE_WITH_RECORD_ID",
  projectId = "REPLACE_WITH_PROJECT_ID",
  personId = "REPLACE_WITH_PERSON_ID",
  clientId = "REPLACE_WITH_CLIENT_ID";
const command = <S extends z.ZodType>(
  schema: S,
  description: string,
  example: Record<string, unknown>,
  ...notes: string[]
) => ({ schema, description, example, notes, agentAllowed: true });
export const commands = {
  ...growthCommandDefinitions,
  ...recordsCommandDefinitions,
  "crm.capture.import": {
    ...command(
      captureImportSchema,
      "Record reviewed captured evidence",
      {
        captureId: "REVIEWED_CAPTURE_ID",
        expectedCaptureRevision: 1,
        organizationId: "COMPANY_ID",
      },
      "Requires an active internal Partner with financial access and a signed-in session. Review exact provider revision. Ambiguous matches need explicit selection; creates contacts or inquiries only when explicitly requested. Booking alone is not a completed meeting.",
    ),
    agentAllowed: false,
  },
  "time-off.save": command(
    timeOffSchemas["time-off.save"],
    "Request or record time off",
    { kind: "PTO", startDate: "2026-11-02", endDate: "2026-11-04", note: "" },
    "Active employees only. Updates require id and expectedRecordRevision. Employees see their own requests; Partners and Operations see all. Sick leave, Partner self-booking and approver-added leave are approved immediately. PTO has 10 standard plus 10 extra days per year. Only Partners can override 20 days with overrideLimitReason. Records leave only; never sends email, calendar invitations or creates time entries.",
  ),
  "time-off.decide": command(
    timeOffSchemas["time-off.decide"],
    "Approve or decline pending time off",
    { id, expectedRecordRevision: 1, decision: "Approved", note: "" },
    "Requires an active internal Partner or Operations approver. Operations cannot decide their own request. Declining requires a reason. Only Partners can approve over 20 days with overrideLimitReason. Records leave only; never sends email, calendar invitations or creates time entries.",
  ),
  "time-off.cancel": command(
    timeOffSchemas["time-off.cancel"],
    "Withdraw or cancel time off",
    { id, expectedRecordRevision: 1, note: "" },
    "The person who is out can cancel through the last day; approvers can cancel any time. Cancelling for someone else requires a reason. Pending becomes Withdrawn; Approved becomes Cancelled. Final records are retained. Records leave only; never sends email, calendar invitations or creates time entries.",
  ),
  "followup.complete": command(
    followUpCompleteSchema,
    "Complete a scheduled CRM follow-up and retain its outcome",
    {
      targetType: "company",
      targetId: clientId,
      expectedRevision: 1,
      outcome: "Discussed the next brief",
    },
    "Internal Partner or Operations. Current target revision required. Saves immutable completion history and clears the pending action, or atomically replaces it with nextFollowUp {date,text}. Does not log a conversation or send messages.",
  ),
  "followup.reschedule": command(
    followUpRescheduleSchema,
    "Reschedule one pending CRM follow-up",
    {
      targetType: "company",
      targetId: clientId,
      expectedRevision: 1,
      date: "2026-11-01",
    },
    "Internal Partner or Operations. Current target revision required. Changes only the pending date, preserving its text and owner; no completion is recorded.",
  ),
  "interaction.log": command(
    interactionLogSchema,
    "Log a company or personal touch and one optional follow-up",
    {
      organizationId: clientId,
      kind: "Call",
      occurredOn: "2026-10-16",
      summary: "Discussed the next brief",
      contactIds: [],
    },
    "Internal Partner or Operations. Use a company or at least one contact. organizationId may be null for a personal touch. followUp atomically sets a company reminder using expectedOrganizationRevision; contactFollowUp uses contactId and expectedContactRevision for a participating contact. Choose one follow-up target. Relationship types are Client / prospect, Studio partner, Referral partner, Industry connection. Never sends messages. Financial interactions require financial access.",
  ),
  "interaction.update": command(
    interactionUpdateSchema,
    "Correct a relationship touch",
    {
      id,
      expectedInteractionRevision: 1,
      summary: "Corrected conversation context",
    },
    "Use the current interaction revision. Links must belong to the same company. Only permitted internal managers can edit; financial touches require finance access.",
  ),
  "interaction.remove": command(
    interactionRemoveSchema,
    "Remove a mistaken relationship touch",
    { id, expectedInteractionRevision: 1 },
    "Requires current internal management authority and interaction revision. The original is retained in audit history.",
  ),
  "relationship.settings.update": command(
    relationshipSettingsInput,
    "Set relationship staleness thresholds",
    {
      expectedSettingsRevision: 1,
      highDays: 14,
      mediumDays: 45,
      coldDays: 120,
    },
    "Internal Partners only. Each threshold is 1 to 3650 days. No company records are automatically changed.",
  ),
  "opportunity.move": command(
    opportunityMoveSchema,
    "Move an opportunity to another stage or board position",
    { id, expectedOpportunityRevision: 1, stage: "Scoping" },
    "Internal Partners and Operations. All opportunity lifecycles can move, including records already linked to a project. Lifecycle is preserved, including Historical and closed outcomes. Optional beforeId/afterId must be same-stage neighbors from the visible destination column. Moving does not issue or authorize an offer.",
  ),
  "office-hours.guest.save": command(
    officeHoursSchemas["office-hours.guest.save"],
    "Add or update an Office Hours guest",
    {
      name: "Example guest",
      organization: "",
      email: "",
      profileUrl: "",
      topic: "",
      stage: "Potential",
      ownerId: null,
      invitedOn: null,
      confirmedOn: null,
      followUpOn: null,
      notes: "",
    },
    "Active internal teammates only. For updates supply id and expectedRecordRevision. All editable fields are required. Invitations and confirmations need actual dates. Never sends outreach or creates a staff account.",
  ),
  "office-hours.episode.save": command(
    officeHoursSchemas["office-hours.episode.save"],
    "Plan or update an Office Hours episode",
    {
      title: "Example conversation",
      topic: "",
      guestIds: [],
      hostId: null,
      startsAt: null,
      durationMinutes: 60,
      status: "Planning",
      streamUrl: "",
      recordingUrl: "",
      notes: "",
    },
    "Active internal teammates only. For updates supply id and expectedRecordRevision. All editable fields are required. startsAt is an ISO instant with offset or null for an unscheduled plan. Scheduled and Aired require a date. A future episode cannot be Aired. Guest links do not claim acceptance; no external broadcast or calendar invite is sent.",
  ),
  "office-hours.guest.reorder": command(
    officeHoursSchemas["office-hours.guest.reorder"],
    "Reorder an Office Hours guest within its current stage",
    { id, expectedRecordRevision: 1, beforeId: null, afterId: null },
    "Supply at most one same-stage anchor. With no anchor move to the end. This changes board order only; stage changes use guest.save.",
  ),
  "mixtape.create": command(
    mixtapeSchemas["mixtape.create"],
    "Capture a March 2004 contribution",
    { contributor: { displayName: "Example contributor" } },
    "Active internal teammates can manage the series without finance access. Creates an editorial contact and contribution atomically; no message, task, project or Team account. Matching contact or unfinished work requires deliberate allowRepeat:true.",
  ),
  "mixtape-contributor.update": command(
    mixtapeSchemas["mixtape-contributor.update"],
    "Correct an editorial contributor",
    { id, expectedContributorRevision: 1, handles: "@example" },
    "Does not rewrite historical invitation destinations or published credits.",
  ),
  "mixtape.update": command(
    mixtapeSchemas["mixtape.update"],
    "Edit mixtape metadata",
    {
      id,
      expectedMixtapeRevision: 1,
      title: "Example release",
      attribution: "Example contributor",
    },
    "Public metadata invalidates readiness. Private notes, owner and next action do not change content revision. Workflow facts require their dedicated commands.",
  ),
  "mixtape.contact.record": command(
    mixtapeSchemas["mixtape.contact.record"],
    "Record external invitations, replies and follow-ups",
    {
      id,
      expectedMixtapeRevision: 1,
      kind: "invitation",
      channel: "Email",
      destination: "example@example.test",
      date: "2026-10-14",
    },
    "Never sends outreach. Acceptance needs note or threadUrl. Follow-up requires nextFollowUpDate (date or explicit null). Declined reply closes atomically; correction needs a reason.",
  ),
  "mixtape.production.update": command(
    mixtapeSchemas["mixtape.production.update"],
    "Record independent playlist, MP3 and artwork progress",
    {
      id,
      expectedMixtapeRevision: 1,
      playlist: { status: "Requested", requestedDate: "2026-10-14" },
    },
    "Received assets require content/link and receipt date. Mixing handoff requires mixerName and handoffDate. mixing.confirmCurrentPlaylist explicitly confirms the current playlist version. Each asset supports recordNewVersion:true even at the same URL.",
  ),
  "mixtape.ready.set": command(
    mixtapeSchemas["mixtape.ready.set"],
    "Confirm or withdraw the final ready check",
    { id, expectedMixtapeRevision: 1, ready: true, confirmed: true },
    "Current acceptance, received assets, MP3 correspondence, public credits and no blocker required. Withdrawal requires reason. A release date is separate.",
  ),
  "mixtape.schedule.set": command(
    mixtapeSchemas["mixtape.schedule.set"],
    "Set, change or clear a planned release date",
    {
      id,
      expectedMixtapeRevision: 1,
      date: "2026-10-20",
      reason: "Editorial plan",
    },
    "First date requires current readiness. Existing dates can be changed or cleared while at risk. Cadence warnings are advisory. Never schedules a Calendar copy or publishes automatically.",
  ),
  "mixtape.site.record": command(
    mixtapeSchemas["mixtape.site.record"],
    "Record external website work",
    {
      id,
      expectedMixtapeRevision: 1,
      kind: "staging",
      url: "https://example.test/staging",
      date: "2026-10-14",
      checked: false,
    },
    "Kinds: draft, staging, staging-check, publication, removal, correction. Correction clears mistaken draft/staging evidence with a reason while retaining history. Publication requires current ready and checked staging, planned date, URL, publishedAt with offset and checkedLive:true. No external website write. Removal requires a reason and preserves publication history.",
  ),
  "mixtape.lifecycle.set": command(
    mixtapeSchemas["mixtape.lifecycle.set"],
    "Pause, close, archive or resume a contribution",
    {
      id,
      expectedMixtapeRevision: 1,
      lifecycle: "Paused",
      reason: "Contributor needs more time",
    },
    "Active resumes while preserving intended date and all evidence. No deletion or automatic archival.",
  ),
  "mixtape.reorder": command(
    mixtapeSchemas["mixtape.reorder"],
    "Persist order in the derived board column",
    { id, expectedMixtapeRevision: 1, stage: "To invite", beforeId: null },
    "Anchors must be active contributions in the same current derived column. Cannot move stages or reverse facts.",
  ),
  "mixtape.settings.update": command(
    mixtapeSchemas["mixtape.settings.update"],
    "Update March 2004 cadence",
    { expectedSettingsRevision: 1, cadenceMinimum: 1, cadenceMaximum: 2 },
    "Only active internal Partner or Operations. Uses the studio timezone.",
  ),
  "government-bid.create": command(
    bidCreateSchema,
    "Create a bid in the separate government contracts pipeline",
    { name: "Public website redesign", agency: "Example city" },
    "Requires an active internal Partner with financial access. Government bids never create commercial opportunities, projects, or forecast revenue. Currency is inherited from the studio; unknown value remains null.",
  ),
  "government-bid.update": command(
    bidUpdateSchema,
    "Update government bid details, readiness, or outcome",
    {
      id,
      expectedBidRevision: 1,
      nextAction: "Review solicitation requirements",
    },
    "Supply the current bid revision. Submitted and Awarded require their dates and evidence. Checklist and contributor arrays replace their respective collections. No-go, Lost and Withdrawn stay in Closed.",
  ),
  "government-bid.move": command(
    bidMoveSchema,
    "Move or reorder a government bid",
    { id, expectedBidRevision: 1, stage: "Drafting" },
    "Optionally provide beforeId or afterId from the destination stage, and ownerId to reassign. Closed bids must be reopened. Record submission or award evidence through update before moving to those stages.",
  ),
  "person.details.update": command(
    object({
      id: short,
      personalDetails: personalDetailsSchema.refine(
        (value) => Object.keys(value).length > 0,
        "Provide at least one personal detail",
      ),
    }),
    "Update personal contact details and preferences",
    {
      id: personId,
      personalDetails: {
        personalEmail: "colleague@example.test",
        timezone: "America/Denver",
      },
    },
    "The person or an internal Partner can edit these private details. Omitted fields are preserved; empty strings clear values. Account emails and permissions are separate.",
  ),
  "proposal.create": command(
    proposalCreateSchema,
    "Start an internal project proposal",
    { name: "New project proposal", organizationId: "REPLACE_WITH_CLIENT_ID" },
    "An active internal Partner with financial access can plan proposals. The client must already exist. Starts with one empty package and no price, target margin, project or capacity booking.",
  ),
  "proposal.update": command(
    proposalUpdateSchema,
    "Update scope, packages, staffing, costs, prices or retainers",
    { id, brief: "Known client needs" },
    "Up to three packages share the phases. Each effort row and phase cost holds one value per package id: 0 leaves it out, null is unknown; missing package values are filled with 0. Unknown package keys are rejected. Remove or explicitly reassign costs when deleting their phase. A package price of null follows cost at its target margin, including zero for a complete zero-cost plan. Arrays replace their own collection. Overlong migrated drafts can be shortened in stages but not lengthened. Currency is inherited from the studio; no exchange rate is assumed.",
  ),
  "proposal.prepare-pricing": command(
    proposalIdSchema,
    "Review and record every package and retainer price",
    { id },
    "All scope, schedule, staffing, capacity, cost and price checks must pass. Saves each price, cost and margin with the plan; does not send, accept or authorize anything with the client.",
  ),
  "proposal.win": command(
    proposalWinSchema,
    "Record a proposal win and create its project",
    {
      id,
      expectedProposalRevision: 1,
      opportunityId: null,
      selection: { kind: "package", id: "REPLACE_WITH_PACKAGE_ID" },
      feeCents: 100000,
      evidence: "Actual client approval of this scope and price",
      creativeOwnerId: personId,
      deliveryOwnerId: personId,
      agreedDate: null,
      kickoffEstimatedHours: 4,
      kickoffDueDate: null,
      expectedBillingDate: null,
    },
    "Requires current Partner financial access and actual client approval. One atomic action links or creates a pipeline opportunity, records the approved package/retainer and offer, marks Won and creates one project with its inherited phases, real deliverables and kickoff task. Scope comes from the selected proposal; name every phase and its deliverables there before winning. Do not substitute a different scope in this command. When linking an existing opportunity, include its expectedOpportunityRevision; client and currency must match. For retainers feeCents is monthly and months is required; other packages use the total agreed fee. Packages import their schedule and planned team by default. Set importProposalStaffing to false to staff later, or importProposalPlan to false to keep only the phase names and scope. Missing proposal dates stay unknown. Sends no message, invoice or payment. Won proposals retain their approved plan.",
  ),
  "opportunity.win": command(
    opportunityWinSchema,
    "Record a pipeline win and create its project",
    {
      id,
      expectedOpportunityRevision: 1,
      source: "manual",
      title: "Approved client engagement",
      scope: "Exact approved scope",
      feeCents: 100000,
      evidence: "Actual client approval of this scope and price",
      creativeOwnerId: personId,
      deliveryOwnerId: personId,
      agreedDate: null,
      kickoffEstimatedHours: 4,
      kickoffDueDate: null,
      expectedBillingDate: null,
    },
    "Requires current Partner financial access and actual client approval. Use source:offer with offerId for an existing exact offer, or source:manual with title, scope and feeCents for recorded approved terms. Linked proposals use proposal.win. Creates one authorized project and kickoff task atomically; sends no message, invoice or payment.",
  ),
  "proposal.archive": command(
    proposalArchiveSchema,
    "Archive or restore a proposal",
    { id, archived: true },
    "Archiving preserves the plan and audit history. Restore before editing or preparing pricing.",
  ),
  "engagement.confirm": command(
    object({
      engagementKey: short,
      organizationId: short,
      opportunityId: short,
      projectIds: z.array(short).max(20).default([]),
      name: short,
      signedDate: date,
      routing: z.enum(["Historical", "Active client contract"]),
      workState: emptyText,
      privateEvidence: z.record(z.string(), z.unknown()),
      sourceFileSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    "Record verified historical contract execution",
    {
      engagementKey: "REPLACE_WITH_VERIFIED_ENGAGEMENT_KEY",
      organizationId: clientId,
      opportunityId: id,
      name: "Verified historical scope",
      signedDate: "2025-01-12",
      routing: "Historical",
      privateEvidence: {
        engagement_id: "REPLACE_WITH_VERIFIED_ENGAGEMENT_KEY",
        signed_status: "fully_executed",
        signed_date: "2025-01-12",
      },
      sourceFileSha256: "0".repeat(64),
    },
    "Requires current active internal Partner financial access and already-executed signature evidence. Reuses a stable engagement key. Does not create or authorize an offer, start a project, record completion, invoice, or payment. All economics and evidence remain private to Partners.",
  ),
  "engagement.review-hold": command(
    object({ key: short, details: z.record(z.string(), z.unknown()) }),
    "Preserve unresolved signature evidence privately",
    {
      key: "REPLACE_WITH_REVIEW_KEY",
      details: { status: "Signature review required" },
    },
    "Partner-only review storage. Does not mark an opportunity won or create a financial ledger record.",
  ),
  "operational.publish": command(
    object({
      collection: z.enum(operationalCollections),
      id: short,
      sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
      fields: z.record(z.string(), z.string().max(12000)),
    }),
    "Publish reviewed operational labels and summaries",
    {
      collection: "projects",
      id: projectId,
      sourceHash: "0".repeat(64),
      fields: { name: "Client website" },
    },
    "Only active internal Partners with financial access may publish or replay. Review each label and individual URL for financial information; approval is bound to exact current source content and invalidates on change.",
  ),
  "finance.plan.save": command(
    revenuePlanInputSchema,
    "Save the studio revenue goal and billing schedule",
    {
      year: 2026,
      currency: "USD",
      goalCents: null,
      projectBilling: [],
      opportunityBilling: [],
    },
    "Requires an active internal Partner with financial access. Replaces the entire plan for this year and currency; retain entries you still need. Goal cents may be zero or null (unknown). Billing entries are {projectId,date} or {opportunityId,date}; dates must be within the selected year, references must exist in the same currency, and each record may appear once. Maximum 1,000 combined entries. This is planning only; it does not issue invoices or promise work.",
  ),
  "finance.project.save": command(
    projectFinancialInputSchema,
    "Record project fees and payment terms",
    {
      id: projectId,
      expectedProjectRevision: 1,
      paymentTerms: {
        kind: "Monthly",
        amountCents: 500000,
        startDate: "2026-11-01",
        endDate: null,
      },
      evidence: "Signed retainer agreement reference",
    },
    "Requires an active internal Partner with financial access and current project revision. Supply paymentTerms: {kind:Monthly,amountCents,startDate,endDate} for recurring monthly billing (null endDate continues), {kind:Installments,installments:[{id,date,amountCents}]} for split payments, or null to clear terms. Terms require agreement evidence and replace this project’s legacy dates across years. Installment totals cannot exceed a known agreed fee. The start day recurs monthly, clamped to the last day of short months. Issued invoices consume the oldest scheduled billing first; monthly retainers use only invoices from their start month onward. A missing fixed fee can be recorded once with evidence; known fees and baselines require an authorized scope change. Legacy {year,billingDate} remains supported for projects without payment terms. Does not issue invoices or record payments.",
  ),
  "studio.update": command(
    object({
      name: short.optional(),
      timezone: z
        .string()
        .refine(validTimezone, "Use an IANA timezone")
        .optional(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
    }),
    "Update studio settings",
    { name: "Studio name" },
    "An internal Partner is required. Supply at least one changed field; currency changes are constrained by monetary history.",
  ),
  "contractor.onboarding.update": {
    ...command(
      contractorOnboardingInputSchema,
      "Update your contractor guide",
      { guideVersion: 1, action: "acknowledge", lessonId: "find-work" },
      "An active contractor can acknowledge, dismiss, or resume their own guide. Learning never creates work, time, or submissions.",
    ),
    agentAllowed: false,
  },
  "person.create": command(
    object({
      ...personShape,
      accessReviewedRevision: z.number().int().positive().optional(),
    }),
    "Add a roster person",
    {
      name: "Colleague",
      email: "colleague@example.test",
      type: "Employee",
      role: "Designer",
      financeAccess: false,
    },
    "Only an internal Partner may manage people. A roster entry alone does not activate an account. Agent tokens cannot send invitations.",
  ),
  "person.rate.schedule": command(
    object({
      id: short,
      from: date,
      to: nullableDate,
      relationship: relationshipSchema,
      settings: rateSettingsSchema,
      expectedPersonRevision: z.number().int().positive(),
      confirmRemoval: z.boolean().optional(),
    }),
    "Record an effective-dated rate",
    {
      id: personId,
      from: "2026-11-05",
      to: null,
      relationship: "Employee",
      settings: {
        basis: "Hourly rate",
        amountCents: 9500,
        hoursPerWeek: 30,
        weeksPerYear: 46,
        hoursPerDay: 8,
        feeHours: null,
        annualTeamCostCents: 0,
      },
      expectedPersonRevision: 1,
    },
    "Partner with finance access only. A later rate closes a preceding open interval. Overlapping dates are rejected. Rate removal needs explicit confirmation; historical time costs do not change.",
  ),
  "person.update": command(
    object({
      id: short,
      ...partialShape(personShape),
      active: z.boolean().optional(),
      accessReviewedRevision: z.number().int().positive().optional(),
      studioAccessAcknowledged: z.boolean().optional(),
    }),
    "Update a roster person",
    { id: personId, weeklyCapacity: 32 },
    "Supply a changed field. Bound account emails cannot change through the roster. Deactivation revokes access.",
  ),
  "contact.create": command(
    contactCreateSchema,
    "Create an independent business contact",
    { name: "Contact name", emails: ["person@example.test"], phoneNumber: "" },
    "Company affiliation is optional. Relationship types, priority, status, owner and personal follow-ups are independent of company relationships and sales. Business contacts are separate from staff accounts.",
  ),
  "contact.update": command(
    contactUpdateSchema,
    "Update a contact without replacing their company history",
    {
      id: "contact-id",
      expectedContactRevision: 1,
      phoneNumber: "+1 202 555 0100",
    },
  ),
  "contact.affiliation.add": command(
    contactAffiliationAddSchema,
    "Connect a contact to a company",
    {
      id: "contact-id",
      expectedContactRevision: 1,
      organizationId: clientId,
      title: "Design director",
      status: "Current",
    },
    "A contact can have several current companies and multiple dated past connections.",
  ),
  "contact.affiliation.update": command(
    contactAffiliationUpdateSchema,
    "Update or end a company connection",
    {
      id: "contact-id",
      expectedContactRevision: 1,
      affiliationId: "connection-id",
      status: "Past",
      endedOn: "2026-10-14",
    },
    "Ending a connection preserves the contact and its history and clears their primary-contact designation at that company.",
  ),
  "agreement.create": command(
    object({
      projectIds: z.array(short).max(1000).optional(),
      clientId: short,
      title: short,
      type: z.enum(["project", "retainer"]),
      version: agreementVersionInput,
    }),
    "Record an evidenced agreement",
    {
      clientId,
      title: "Agreement",
      type: "project",
      version: {
        scope: "Recorded scope",
        terms: "Recorded terms",
        effectiveFrom: null,
        effectiveTo: null,
        evidence: "",
        sourceOfferId: null,
        predecessorId: null,
        retainer: null,
        status: "draft",
      },
    },
    "Internal financial Partner only. Approval requires explicit evidence; drafts authorize nothing.",
  ),
  "agreement.version": command(
    object({
      id: short,
      amendmentReason: short.optional(),
      version: agreementVersionInput,
    }),
    "Append an immutable agreement version",
    {
      id,
      version: {
        scope: "Amended scope",
        terms: "Recorded terms",
        effectiveFrom: null,
        effectiveTo: null,
        evidence: "Actual approval evidence",
        sourceOfferId: null,
        predecessorId: "EXACT_VERSION_ID",
        retainer: null,
        status: "approved",
      },
    },
    "Keeps original versions and their coverage. Requires exact predecessor.",
  ),
  "coverage.create": command(
    coverageInput,
    "Link an exact agreement version to work",
    {
      agreementId: id,
      versionId: id,
      projectId,
      deliverableId: null,
      taskId: null,
      status: "pending",
      originId: null,
    },
    "Confirmed links need an approved version for the same client. Specific task/deliverable links override defaults; overlapping sources stay explicit.",
  ),
  "coverage.supersede": command(
    object({ id: short, reason: short }),
    "Retain a superseded coverage link",
    { id, reason: "Replaced by an evidenced amendment" },
  ),
  "billing.obligation.create": command(
    obligationInput,
    "Record a planned billing obligation",
    {
      agreementId: id,
      versionId: id,
      projectId,
      servicePeriodId: null,
      title: "Planned installment",
      amountCents: null,
      currency: "USD",
      dueDate: null,
    },
    "Does not issue an invoice or infer a signed schedule.",
  ),
  "invoice.coverage.create": command(
    invoiceCoverageInput,
    "Record verified invoice coverage",
    {
      invoiceId: id,
      obligationId: null,
      agreementId: id,
      versionId: id,
      projectId,
      taskId: null,
      amountCents: null,
      sourceLine: "",
      evidence: "Actual source evidence",
    },
    "Amounts reconcile to the invoice gross total including tax and discounts. Null amounts mean contextual links only. Multi-project invoices remain disabled until every reader supports them.",
  ),
  "retainer.period.create": command(
    servicePeriodInput,
    "Record an explicit retainer service period",
    {
      agreementId: id,
      versionId: id,
      label: "October 2026",
      start: "2026-10-01T06:00:00Z",
      end: "2026-11-01T06:00:00Z",
      planningOpen: true,
      allowanceHours: 40,
      carryoverHours: null,
      carryoverEvidence: "",
      authorizedExcessHours: 0,
      authorizationEvidence: "",
    },
    "Requires approved retainer terms. No automatic carryover, renewal, or overage approval.",
  ),
  "retainer.excess.authorize": command(
    object({
      id: short,
      hours: z.number().finite().positive().max(10000),
      evidence: short,
      expectedHours: z.number().min(0),
    }),
    "Authorize additional retainer hours with evidence",
    {
      id,
      hours: 4,
      evidence: "Client approval of four additional hours",
      expectedHours: 0,
    },
    "Adds to the authorized excess and retains the previous evidence. Requires an open period and current authorized hours.",
  ),
  "retainer.allocation.release": command(
    object({ id: short, reason: short }),
    "Release a reviewed remaining-effort plan",
    { id, reason: "Reviewed changed coverage or relocation" },
    "Retains the original plan as superseded; does not alter actual time or entitlement.",
  ),
  "retainer.allocate": command(
    object({
      periodId: short,
      groupKind: z.enum(["project", "deliverable"]),
      groupId: short,
      replace: z.boolean(),
      taskIds: z.array(short).max(10000),
      previewHash: short,
    }),
    "Commit reviewed remaining-effort allocations",
    {
      periodId: id,
      groupKind: "project",
      groupId: projectId,
      replace: false,
      taskIds: [id],
      previewHash: "REVIEWED_PREVIEW_HASH",
    },
    "Review GET /api/work/effort-preview first. Whole batch rejects when its revision, membership, estimates, splits, or coverage changes. Unknown estimates stay unresolved.",
  ),
  "organization.create": command(
    object(organizationShape),
    "Create a company or relationship organization",
    {
      name: "Client name",
      contactName: "Client contact",
      email: "contact@example.test",
    },
  ),
  "organization.update": command(
    object({
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{3,4}$/)
        .optional(),
      reason: short.optional(),
      id: short,
      expectedOrganizationRevision: z.number().int().positive().optional(),
      ...partialShape(organizationShape),
    }),
    "Update a company or relationship organization",
    { id: clientId, contactName: "Updated contact" },
    "Supply at least one changed field.",
  ),
  "project.create": command(
    object(projectShape),
    "Create a project and its initial delivery package",
    {
      name: "Project name",
      clientId,
      commercialOwnerId: personId,
      creativeOwnerId: personId,
      deliveryOwnerId: personId,
      memberIds: [personId],
      feeCents: null,
      currency: "USD",
    },
    "An internal manager with financial access is required. Owner IDs may be null when unknown; assigned owners and members must be active. Do not replace an unknown fee with zero.",
  ),
  "project.phase": command(
    object({ id: short, phaseId: short }),
    "Select the current phase from the won proposal",
    { id: projectId, phaseId: "REPLACE_WITH_PHASE_DELIVERABLE_ID" },
    "Planning access is required. The phase must belong to this project’s accepted proposal plan.",
  ),
  "project.update": command(
    object({
      id: short,
      billableByDefault: z.boolean().optional(),
      accessReviewedRevision: z.number().int().positive().optional(),
      name: short.optional(),
      description: z.string().max(12000).optional(),
      brief: z.string().max(12000).optional(),
      operationalDescription: z.string().max(12000).optional(),
      operationalPurpose: z.string().max(12000).optional(),
      operationalDirection: z.string().max(12000).optional(),
      operationalBrief: z.string().max(12000).optional(),
      phase: short.optional(),
      health: z.enum(["On track", "At risk", "Needs attention"]).optional(),
      startDate: nullableDate.optional(),
      forecastDate: nullableDate.optional(),
      links: projectShape.links.removeDefault().optional(),
      memberIds: projectShape.memberIds.optional(),
      commercialOwnerId: short.nullable().optional(),
      creativeOwnerId: short.nullable().optional(),
      deliveryOwnerId: short.nullable().optional(),
      status: z.enum(["Active", "On hold"]).optional(),
      reason: z.string().max(12000).optional(),
    }),
    "Update project planning",
    { id: projectId, phase: "Design" },
    "Planning ownership and role are checked. Status is Active or On hold. Pausing requires a reason. Promised dates and known commercial baselines are preserved. brief may be refined only when no authorized offer, known fee or agreed date establishes a baseline.",
  ),
  "project.delete": command(
    object({ id: short }),
    "Remove a project from active work while retaining its history",
    { id: projectId },
    "Requires planning access and no unfinished tasks or running timers. The project and historical records remain recoverable.",
  ),
  "project.restore": command(
    object({ id: short }),
    "Restore a removed project",
    { id: projectId },
  ),
  "project.reopen": command(
    object({ id: short, reason: short }),
    "Explicitly reopen a completed project",
    { id: projectId, reason: "Client requested a further delivery" },
    "Preserves the completed deliverables and the closing evidence history. New scope must still be approved separately.",
  ),
  "project.close": command(
    object({
      id: short,
      completeDeliverables: z.boolean().optional(),
      evidence: text.optional(),
    }),
    "Close a completed project",
    { id: projectId },
    "Every assignment, deliverable, and completion obligation must be complete. Pass completeDeliverables: true (with evidence when checks remain) to record remaining deliveries while closing.",
  ),
  "deliverable.create": command(
    object({
      projectId: short,
      title: short,
      description: emptyText,
      dueDate: nullableDate.default(null),
      obligations: z
        .array(object({ label: short }))
        .min(1)
        .max(100)
        .default([
          { label: "Agreed outputs completed" },
          { label: "Handoff evidence recorded" },
        ]),
    }),
    "Plan a deliverable",
    { projectId, title: "Design handoff", dueDate: null },
    "Obligations are objects with label. Default completion obligations are provided if omitted.",
  ),
  "deliverable.update": command(
    object({
      id: short,
      title: short.optional(),
      description: z.string().max(12000).optional(),
      dueDate: nullableDate.optional(),
      obligations: z
        .array(object({ id: short.optional(), label: short }))
        .min(1)
        .max(100)
        .optional(),
      reason: text,
    }),
    "Revise a deliverable",
    {
      id,
      description: "Updated delivery details",
      reason: "Agreed scope clarification",
    },
    "A changed field is required. Obligation objects may retain existing id and require label.",
  ),
  "deliverable.obligation": command(
    object({
      id: short,
      obligationId: short,
      satisfied: z.boolean(),
      evidence: emptyText,
    }),
    "Record or remove completion evidence",
    {
      id,
      obligationId: "REPLACE_WITH_OBLIGATION_ID",
      satisfied: true,
      evidence: "Verified handoff evidence",
    },
    "Evidence is required when satisfied is true. Removing evidence reopens the commitment.",
  ),
  "deliverable.complete": command(
    object({
      id: short,
      obligations: z
        .array(object({ id: short, evidence: text }))
        .max(100)
        .optional(),
    }),
    "Complete a deliverable",
    {
      id,
      obligations: [
        {
          id: "REPLACE_WITH_OBLIGATION_ID",
          evidence: "Verified handoff evidence",
        },
      ],
    },
    "Every assignment must be Done and every obligation must have completion evidence.",
  ),
  "assignment.relocate": command(
    object({
      id: short,
      projectId: short,
      deliverableId: short,
      reason: short,
    }),
    "Relocate a task with its permanent reference",
    {
      id,
      projectId,
      deliverableId: id,
      reason: "Reviewed delivery reorganization",
    },
    "Requires planning authority in both projects and access for all assignees. Resolve running and pending timers first. Historical time and reviews keep their original project.",
  ),
  "deliverable.relocate": command(
    object({ id: short, projectId: short, reason: short }),
    "Relocate a deliverable and its tasks",
    { id, projectId, reason: "Reviewed delivery reorganization" },
    "Retains all D/T references, original time, review versions, and commercial history. Does not move confirmed period allocations.",
  ),
  "assignment.create": command(
    object(assignmentShape),
    "Create work on the Kanban board",
    {
      projectId,
      deliverableId: "REPLACE_WITH_DELIVERABLE_ID",
      title: "Prepare the next design version",
      makerId: personId,
      reviewerId: null,
      dueDate: null,
      estimatedHours: null,
      remainingHours: null,
    },
    "The maker/reviewer must be active and have project access. A planning role or delivery ownership is required.",
  ),
  "assignment.update": command(
    object({
      id: short,
      supersedeVersion: z.number().int().positive().optional(),
      ...partialShape(editableShape),
      status: z.enum(["To do", "In progress", "In review", "Done"]).optional(),
    }),
    "Update work details",
    { id, remainingHours: 3, blocker: "" },
    "Maker permissions are narrower than planner permissions. Initial estimate becomes immutable after work starts. Anyone with project access may update status or blockers; For review and Done do not require a reviewer or artifact.",
  ),
  "assignment.move": command(
    object({
      id: short,
      status: z.enum(["To do", "In progress", "In review", "Done"]),
      beforeId: short.nullable().optional(),
      afterId: short.nullable().optional(),
      makerId: short.optional(),
      blocker: z.string().max(12000).optional(),
      abandoned: z.boolean().optional(),
    }),
    "Move or reorder a Kanban card",
    { id, status: "In progress" },
    "beforeId and afterId refer to adjacent cards in the destination column, not numeric order. Supplying blocker uses the visible board columns: a nonempty reason places open work in Stuck while retaining its lifecycle stage; an empty string clears the blocker. A makerId change requires planning authority and an active person with project access. abandoned=true moves work into Abandoned without erasing its stage, effort or review history; abandoned=false restores it. Abandoned tasks are excluded from active workload. Reassignment, blocker, abandonment and ordering save together. Internal viewers may move tasks to For review or Done without a reviewer or artifact. Contractors may only change their own task status or blocker, without neighbor, abandonment, or reassignment fields. Moving a task does not record an artifact approval; versioned submission and review are optional.",
  ),
  "assignment.submit": command(
    object({
      id: short,
      artifactUrl: z
        .string()
        .url()
        .refine((u) => /^https?:/.test(u)),
      note: emptyText,
      clearBlocker: z.boolean().optional(),
      supersedeVersion: z.number().int().positive().optional(),
    }),
    "Submit a new work version for review",
    {
      id,
      artifactUrl: "https://example.test/artifact",
      note: "What changed in this version",
    },
    "Appoint a reviewer first. clearBlocker clears a recorded blocker only when the submission succeeds. The receipt result.id is the new review ID, and result.version identifies the submitted version.",
  ),
  "assignment.review": command(
    object({
      id: short,
      decision: z.enum(["Approved", "Changes requested"]),
      note: text,
      version: z.number().int().positive().optional(),
    }),
    "Decide the current submitted review",
    {
      id: "REPLACE_WITH_REVIEW_ID",
      decision: "Changes requested",
      note: "Explain the requested change",
      version: 1,
    },
    "Only the appointed reviewer can decide. id is a review ID, not an assignment ID. decision is Approved or Changes requested.",
  ),
  "assignment.comment": command(
    object({
      id: short,
      text: z.string().trim().max(8000),
      mentions: taskMentionsSchema.optional(),
      attachments: z.array(attachmentInputSchema).max(4).optional(),
    })
      .refine(
        (value) => !!value.text || !!value.attachments?.length,
        "Write a comment or add an attachment",
      )
      .refine(
        validCommentMentions,
        "Mention positions must match the comment text",
      ),
    "Add a task comment",
    { id, text: "The next direction is ready to discuss." },
    "Requires access to the task project. Optional mentions contain personId, start and end positions in the trimmed text. Mentioned people must have project access. Authorship and creation time are recorded by the server. Comment text is private until a Partner publishes a content-bound operational review.",
  ),
  "assignment.comment.react": command(
    object({
      id: short,
      commentId: short,
      emoji: commentEmojiSchema,
      active: z.boolean(),
    }),
    "Add or remove your reaction to a task comment",
    { id, commentId: "REPLACE_WITH_COMMENT_ID", emoji: "👍", active: true },
    "Requires access to the task project. Sets only the authenticated actor’s reaction; repeating the same active value is safe. Reactions do not approve work, change task status, or mark comments as read.",
  ),
  "assignment.comments.read": {
    ...command(
      object({ id: short, commentId: short }),
      "Mark task comments as read",
      { id, commentId: "REPLACE_WITH_COMMENT_ID" },
      "Marks only this actor as having read through the specified comment. Later comments remain unread.",
    ),
    agentAllowed: false,
  },
  "source.create": command(
    object({
      organizationId: short.nullable().optional(),
      projectId: short.nullable(),
      title: short,
      kind: z.enum(["Meeting", "Document", "Email", "Note"]),
      content: emptyText,
      operationalTitle: short.optional(),
      operationalContent: z.string().max(12000).optional(),
      url: z
        .union([
          z.literal(""),
          z
            .string()
            .url()
            .refine((u) => /^https?:/.test(u)),
        ])
        .default(""),
      author: short.optional(),
      occurredAt: z
        .union([z.string().datetime({ offset: true }), date])
        .optional(),
      audience: z.enum(["studio", "project", "finance"]).default("project"),
      externalId: short.optional(),
    }),
    "Attach a readable source or external link",
    {
      projectId,
      title: "Working brief",
      kind: "Document",
      content: "Source material supplied by the studio",
      audience: "project",
    },
    "kind is Meeting, Document, Email, or Note. Provide content or a URL. Financial sources require financial access. Linking does not prove the source was read.",
  ),
  "source.link": command(
    object({
      id: short,
      expectedVersion: z.number().int().positive(),
      opportunityId: short,
      offerId: short.optional(),
    }),
    "Link exact source evidence to sales work",
    { id, expectedVersion: 1, opportunityId: id },
    "Financial Partner only. Offers must be drafts; the linked text and source version are retained.",
  ),
  "source.update": command(
    object({
      id: short,
      expectedVersion: z.number().int().positive().optional(),
      organizationId: short.nullable().optional(),
      title: short.optional(),
      content: z.string().max(12000).optional(),
      operationalTitle: short.optional(),
      operationalContent: z.string().max(12000).optional(),
      occurredAt: z
        .union([z.string().datetime({ offset: true }), date])
        .optional(),
    }),
    "Correct a captured source",
    { id, occurredAt: "2026-10-12" },
    "Requires planning authority for its project, or internal management for a studio source. Financial sources require financial access. Preserve the original identity and URL; use the actual source occurrence date.",
  ),
  "opportunity.create": command(
    object(opportunityShape),
    "Create an opportunity",
    {
      name: "Potential engagement",
      organizationId: clientId,
      ownerId: personId,
      stage: "Discovery",
      lifecycle: "Active",
      currency: "USD",
      nextActionDate: null,
    },
    "Buying evidence and monetary fields require financial access. Unknown value and probability should be omitted or null. ownerId may be null; use Unknown for an unverified stage and Historical for past records. Category is editable on unlinked prospects; linked opportunities use the category of the client.",
  ),
  "opportunity.update": command(
    object({
      id: short,
      expectedOpportunityRevision: z.number().int().positive().optional(),
      reopenReason: short.optional(),
      sharedDescription: z.string().max(12000).optional(),
      sharedNextAction: z.string().max(12000).optional(),
      ...partialShape(opportunityShape),
    }),
    "Update an opportunity",
    { id, nextAction: "Confirm the brief", nextActionDate: null },
    "Supply a changed field. Changing lifecycle requires expectedOpportunityRevision. Won records the sales outcome without creating a project or authorization. Abandoned, Lost and Declined require a close reason. After project handoff only stage, lifecycle and close details can change; the linked project and authorization remain unchanged. Issued offers remain bound to their original client. Edit the linked client with organization.update to change its category.",
  ),
  "offer.create": command(
    object({
      opportunityId: short,
      title: short,
      scope: text,
      feeCents: money,
      currency: z.string().regex(/^[A-Z]{3}$/),
      artifactText: text,
    }),
    "Prepare an exact offer version",
    {
      opportunityId: id,
      title: "Offer title",
      scope: "Agreed proposed scope",
      feeCents: 100000,
      currency: "USD",
      artifactText: "Exact proposed offer text",
    },
    "Requires financial management access. This creates a draft, not a sent or authorized agreement.",
  ),
  "offer.from-proposal": command(
    object({
      proposalId: short,
      optionId: short,
      retainerIds: z.array(short).max(12).optional(),
      title: short.optional(),
      terms: z.string().max(12000).optional(),
    }),
    "Create an offer from a reviewed proposal package",
    { proposalId: id, optionId: "PACKAGE_ID" },
    "Requires a current prepared proposal and its linked client opportunity. Creates an immutable draft with selected scope and prices; never sends it.",
  ),
  "offer.revise": command(
    object({
      id: short,
      title: short.optional(),
      scope: text.optional(),
      feeCents: money.optional(),
      artifactText: text.optional(),
    }),
    "Create a new offer version",
    { id, title: "Revised offer" },
    "Copies an offer to a new draft and preserves the original version. Commercial edits require a complete matching artifact.",
  ),
  "offer.issue": command(
    object({ id: short, evidence: text }),
    "Record external offer issuance",
    { id, evidence: "Actual external issuance evidence" },
    "Requires an internal Partner with financial access. No email or external publication is performed.",
  ),
  "offer.authorize": command(
    object({
      id: short,
      evidence: text,
      acknowledgeOlderVersion: z.boolean().optional(),
    }),
    "Record authorization of an issued offer",
    { id, evidence: "Actual authorization evidence for this exact version" },
    "Requires an internal Partner with financial access. Never infer client authorization from a draft or a sent message.",
  ),
  "opportunity.convert": command(
    object({
      id: short,
      offerId: short,
      importProposalPlan: z.boolean().optional(),
      importProposalStaffing: z.boolean().optional(),
      name: short.optional(),
      creativeOwnerId: short,
      deliveryOwnerId: short,
      agreedDate: nullableDate.default(null),
      expectedBillingDate: nullableDate.optional(),
      kickoffEstimatedHours: z.number().positive().max(10000).optional(),
      kickoffDueDate: nullableDate.optional(),
    }),
    "Hand off an authorized offer to a project",
    {
      id,
      offerId: "REPLACE_WITH_OFFER_ID",
      creativeOwnerId: personId,
      deliveryOwnerId: personId,
      agreedDate: null,
      expectedBillingDate: null,
      kickoffEstimatedHours: 4,
      kickoffDueDate: null,
    },
    "Requires the exact authorized offer and an internal Partner with financial access. kickoffEstimatedHours is a positive planning estimate; kickoffDueDate and expectedBillingDate may be left blank.",
  ),
  "change.create": command(
    object({
      projectId: short,
      title: short,
      description: text,
      classification: z.enum([
        "Included work",
        "Additional scope",
        "Correction",
      ]),
      feeCents: z
        .number()
        .int()
        .min(-100000000000)
        .max(100000000000)
        .default(0),
      hours,
      requestedDate: nullableDate.default(null),
      sourceId: short.nullable().default(null),
      evidence: emptyText,
    }),
    "Propose a scope or scheduling change",
    {
      projectId,
      title: "Scope clarification",
      description: "Describe the proposed change",
      classification: "Included work",
      hours: null,
      feeCents: 0,
    },
    "classification is Included work, Additional scope, or Correction. Nonzero monetary changes require financial access.",
  ),
  "change.approve": command(
    object({ id: short, evidence: text }),
    "Approve a recorded change",
    { id, evidence: "Actual approval evidence" },
    "Authority depends on classification, financial impact, and planning role.",
  ),
  "time.import": {
    ...command(
      object({
        provider: z.literal("toggl"),
        externalId: short,
        projectId: short,
        assignmentId: short.nullable().optional(),
      }),
      "Import a synced Toggl time entry as your Helm time",
      { provider: "toggl", externalId: "1234567", projectId: "pr-forma" },
      "Only the person who connected Toggl can import; each entry imports once.",
    ),
    agentAllowed: false,
  },
  "source.import": {
    ...command(
      object({
        provider: z.literal("granola"),
        externalId: short,
        projectId: short.nullable(),
        organizationId: short.optional(),
      }),
      "Import a synced Granola note as a project meeting source",
      {
        provider: "granola",
        externalId: "not_1d3tmYTlCICgjy",
        projectId: "pr-forma",
      },
      "Each note imports once. Notes are kept as meeting sources with their original Granola identity.",
    ),
    agentAllowed: false,
  },
  "time.import.batch": {
    ...command(
      timeImportSchema,
      "Import a reviewed Toggl Detailed CSV or Reports API batch",
      { csv: "REPLACE_WITH_TOGGL_DETAILED_CSV" },
      "Preview first with /api/time/import/preview. Maps team history, retains exact intervals and source metadata, skips duplicates, and holds locked or overlapping portions for review. Only Partners may enable historical mode.",
    ),
    agentAllowed: false,
  },
  "time.period.lock": {
    ...command(
      object({ through: date.nullable(), reason: emptyText }),
      "Close billed time through a date, or reopen it",
      { through: "2026-10-31", reason: "" },
      "Finance Partners only. Time dated on or before the date cannot be added, changed, deleted, imported or returned for review. Reopening needs a reason.",
    ),
    agentAllowed: false,
  },
  "time.settings.update": {
    ...command(
      timeSettingsPatchSchema,
      "Set historical cost and hourly billing rates",
      { defaultRate: { cents: 15000, currency: "USD" } },
      "Finance Partners only. Rates are snapshotted on new time; saved entries keep their rates.",
    ),
    agentAllowed: false,
  },
  "time.reminders.update": command(
    object({
      eightHours: z.boolean(),
      endOfDay: z
        .string()
        .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
        .nullable(),
      noTime: z.boolean(),
    }),
    "Set your time reminders",
    { eightHours: true, endOfDay: "17:00", noTime: false },
    "Uses the studio timezone and existing time notification preferences.",
  ),
  "time.favorite.toggle": command(
    object({ id: short }),
    "Pin or unpin a past time entry",
    { id },
    "Only your own permitted time can be pinned.",
  ),
  "time.bulk": {
    ...command(
      object({
        ids: z.array(short).min(1).max(200),
        operation: z.enum(["edit", "delete", "duplicate", "restore"]),
        date: date.optional(),
        patch: object({
          projectId: short.nullable().optional(),
          assignmentId: short.nullable().optional(),
          phase: short.nullable().optional(),
          billable: z.boolean().optional(),
        }).optional(),
        reason: short,
      }),
      "Edit, delete, restore or duplicate selected time entries atomically",
      {
        ids: [id],
        operation: "edit",
        patch: { billable: false },
        reason: "Reviewed time correction",
      },
      "Owner or time manager. All affected dates, locks, projects, tasks and overlaps are validated before any records change.",
    ),
    agentAllowed: false,
  },
  "time.sheet.set": command(
    object({ ...timeShape, hours: z.number().min(0).max(24) }),
    "Set a weekly timesheet cell",
    { projectId, date: "2026-10-12", hours: 2, note: "Timesheet" },
    "Adjusts a duration-only timesheet entry; other recorded intervals and notes remain intact. Locked weeks cannot change.",
  ),
  "time.restore": command(
    object({ id: short }),
    "Undo a time entry deletion",
    { id },
    "Restores the captured deleted group unchanged within 24 hours, subject to current access, locks and a fresh overlap check.",
  ),
  "timer.restore": command(
    object({ id: short }),
    "Undo a timer discard",
    { id },
    "Owner only. Within 24 hours, restores its original start, project and task if no timer is running and its start remains within the past 24 hours.",
  ),
  "time.create": command(
    object(timeShape),
    "Log time",
    {
      projectId,
      date: "2026-10-12",
      hours: 1,
      note: "Recorded work",
      billable: true,
    },
    "Use the actual date and hours. projectId may be null for internal time. Another person's time requires management authority. Locked weeks cannot change. Optional intervalStart, intervalEnd and intervalTimezone must be supplied together, with hours matching elapsed time. Overnight intervals split by local date.",
  ),
  "time.update": command(
    object({
      id: short,
      reason: short.optional(),
      ...timeShape,
      projectId: timeShape.projectId.optional(),
      date: date.optional(),
      hours: timeShape.hours.optional(),
      note: emptyText.removeDefault().optional(),
      billable: z.boolean().optional(),
    }),
    "Correct a time entry",
    {
      id,
      projectId,
      date: "2026-10-12",
      hours: 1.5,
      note: "Corrected recorded hours",
      billable: true,
    },
    "Any member id edits the whole overnight split group. Omitted date, hours and metadata preserve the group; supplied date and hours describe the whole group. Locked weeks and saved rate snapshots are protected; changing the project or task resolves a new billing rate. Supply intervalStart, intervalEnd and intervalTimezone together to edit clock times, or all null to clear them. Overlap overrides require an internal user and an overlapReason (or correction reason).",
  ),
  "time.delete": command(
    object({ id: short, group: z.boolean().default(true) }),
    "Delete an unlocked time entry",
    { id },
    "Only the person or permitted manager can delete it. Deletes the whole overnight group by default; group:false deletes one member. Undo restores the deleted group for 24 hours.",
  ),
  "timer.start": command(
    object({
      projectId: short.nullable(),
      assignmentId: short.nullable().optional(),
      ...timeMetadataShape,
      note: emptyText,
      billable: z.boolean().optional(),
      timezone: short.optional(),
      eventAt: z.string().datetime({ offset: true }).optional(),
    }),
    "Start the account's timer",
    { projectId, note: "Working on the next version", billable: false },
    "Only one running timer per account. Do not start a timer on behalf of another person. A recent eventAt preserves the click time.",
  ),
  "timer.update": command(
    object({
      id: short,
      startedAt: z.string().datetime({ offset: true }).optional(),
      reason: short.optional(),
      projectId: short.nullable().optional(),
      assignmentId: short.nullable().optional(),
      ...timeMetadataShape,
      note: z.string().max(12000).optional(),
      billable: z.boolean().optional(),
    }),
    "Update your running timer details",
    { id, note: "Preparing the client presentation" },
    "Only the timer owner may edit it. Start time may be corrected within the past 24 hours, without overlap or locked dates. Timezone and captured cost rate stay unchanged. Changing projects clears the task, phase and deliverable, and defaults to non-billable unless explicitly selected.",
  ),
  "timer.stop": command(
    object({
      id: short,
      eventAt: z.string().datetime({ offset: true }).optional(),
      note: z.string().max(12000).optional(),
      billable: z.boolean().optional(),
      tags: tagsSchema.optional(),
    }),
    "Stop the account's timer and record elapsed time",
    { id },
    "Only the timer owner may stop it.",
  ),
  "timer.switch": command(
    object({
      id: short,
      projectId: short.nullable(),
      assignmentId: short.nullable().optional(),
      ...timeMetadataShape,
      note: emptyText,
      billable: z.boolean().optional(),
      timezone: short.optional(),
      eventAt: z.string().datetime({ offset: true }).optional(),
    }),
    "Switch work now",
    { id, projectId, assignmentId: null, note: "", billable: false },
    "Atomically closes the old interval and starts this target at eventAt. Reuse the original eventAt and retry key. Locked old work is held for review.",
  ),
  "timer.recover": {
    ...command(
      object({ id: short, reason: short }),
      "Capture a timer for support or offboarding",
      { id, reason: "Owner needs recovery assistance" },
      "Internal managers only. Retains observed work for owner review without posting hours.",
    ),
    agentAllowed: false,
  },
  "time.pending.reconcile": command(
    object({
      id: short,
      reason: short,
      allowOverlap: z.boolean().optional(),
      reviewedTimezone: short
        .refine((value) => {
          try {
            new Intl.DateTimeFormat("en-US", { timeZone: value });
            return true;
          } catch {
            return false;
          }
        }, "Choose a valid IANA timezone")
        .optional(),
      segments: z
        .array(
          object({
            start: z.string().datetime({ offset: true }),
            end: z.string().datetime({ offset: true }),
            projectId: short.nullable().optional(),
            assignmentId: short.nullable().optional(),
            note: z.string().max(12000).optional(),
            billable: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(100)
        .optional(),
    }),
    "Post a stopped interval after its week is reopened",
    { id, reason: "Authorized week correction" },
    "Owner or time manager; revalidates all dates and limits, posts once, and retains the capture. Internal users may explicitly allowOverlap with the required reason to preserve intentional source overlaps; locks and daily caps cannot be overridden.",
  ),
  "time.pending.dismiss": command(
    object({ id: short, reason: short }),
    "Dismiss a captured interval with a reason",
    { id, reason: "Duplicate observed interval" },
    "Owner or time manager. The original interval remains in history.",
  ),
  "time.pending.correct": command(
    object({
      id: short,
      reason: short,
      startedAt: z.string().datetime({ offset: true }),
      stoppedAt: z.string().datetime({ offset: true }),
      timezone: short,
      assignmentId: short.nullable().optional(),
      deliverableId: short.nullable().optional(),
    }),
    "Correct captured time before internal review",
    {
      id,
      reason: "Confirmed the actual work interval",
      startedAt: "2026-10-12T15:00:00Z",
      stoppedAt: "2026-10-12T16:00:00Z",
      timezone: "America/Denver",
    },
    "Internal time managers only. Retains the original capture and correction history, keeps person/project ownership, and validates daily limits. A locked week must be returned before posting.",
  ),
  "timer.discard": command(
    object({ id: short }),
    "Discard the account's timer",
    { id },
    "Only the timer owner may discard it; no elapsed-time entry is created.",
  ),
  "week.submit": command(
    object({ personId: short.optional(), weekStart: date, reason: emptyText }),
    "Submit the account's time week",
    { weekStart: "2026-10-12" },
    "weekStart must be a Monday. Stop any running timer first.",
  ),
  "week.approve": {
    ...command(
      object({
        personId: short.optional(),
        weekStart: date,
        reason: emptyText,
      }),
      "Approve a submitted time week",
      { personId, weekStart: "2026-10-12" },
      "Requires an internal manager and a currently submitted week.",
    ),
    agentAllowed: false,
  },
  "week.return": {
    ...command(
      object({
        personId: short.optional(),
        weekStart: date,
        reason: emptyText,
      }),
      "Return a locked time week",
      {
        personId,
        weekStart: "2026-10-12",
        reason: "Correct the recorded hours",
      },
      "Requires an internal manager and a nonempty reason; returning unlocks the week.",
    ),
    agentAllowed: false,
  },
  "week.finalize-inactive": {
    ...command(
      object({
        personId: short,
        weekStart: date,
        reason: short,
        reviewedEntries: z.literal(true),
      }),
      "Finalize an inactive person’s corrected week",
      {
        personId,
        weekStart: "2026-10-12",
        reason: "Reviewed the corrected recorded work",
        reviewedEntries: true,
      },
      "Internal time managers only, inactive owner, no unresolved captures or timers. Records administrative finalization separately from owner submission and preserves prior review history.",
    ),
    agentAllowed: false,
  },
  "event.create": command(
    object({ id: short.optional(), ...eventShape }),
    "Schedule an internal calendar event",
    {
      title: "Project review",
      projectId,
      start: "2026-10-13T10:00:00-06:00",
      end: "2026-10-13T10:30:00-06:00",
      attendeeIds: [personId],
    },
    "Attendees must be active and, for project events, have project access. This does not send calendar invitations.",
  ),
  "event.update": command(
    object({
      id: short,
      ...partialShape(eventShape),
      status: z.enum(["Scheduled", "Cancelled"]).optional(),
    }),
    "Update an internal calendar event",
    { id, notes: "Updated review agenda" },
    "Supply a changed field. Only the organizer or an internal Partner may update it.",
  ),
  "event.delete": command(
    object({ id: short }),
    "Cancel an internal calendar event",
    { id },
    "Only the organizer or an internal Partner may cancel it. The event remains in history.",
  ),
  "invoice.create": command(
    object({ projectId: short, ...invoiceFields }),
    "Record an invoice draft",
    {
      projectId,
      number: "EXAMPLE-001",
      amountCents: 100000,
      issueDate: "2026-10-12",
      dueDate: "2026-11-12",
      source: "Actual accounting reference",
    },
    "Requires an internal Partner with financial access. No external invoice is issued or sent.",
  ),
  "invoice.update": command(
    object({ id: short, ...invoiceOptionalFields }),
    "Correct an unissued invoice draft",
    { id, dueDate: "2026-11-12" },
    "Only unissued drafts may be edited. Supply a changed field.",
  ),
  "invoice.issue": command(
    object({ id: short, evidence }),
    "Record external invoice issue evidence",
    { id, evidence: "Actual external invoice issue evidence" },
    "This updates Helm records only. It does not send an invoice.",
  ),
  "invoice.payment": command(
    object({
      id: short,
      amountCents: money.positive(),
      date,
      reference: short,
      evidence,
    }),
    "Record an external payment",
    {
      id,
      amountCents: 10000,
      date: "2026-10-12",
      reference: "ACTUAL-PAYMENT-REFERENCE",
      evidence: "Actual payment receipt evidence",
    },
    "id is the invoice ID. This records a payment; it does not move money. Duplicate references and overpayments are rejected.",
  ),
  "invoice.payment.reverse": command(
    object({ id: short, evidence }),
    "Reverse a mistaken payment record",
    {
      id: "REPLACE_WITH_PAYMENT_ID",
      evidence: "Correction reason and evidence",
    },
    "id is the payment ID. This does not initiate a bank refund.",
  ),
  "invoice.void": command(
    object({ id: short, reason: evidence }),
    "Void an unpaid invoice record",
    { id, reason: "Documented cancellation reason" },
    "Recorded payments must be reconciled or reversed before voiding.",
  ),
  "activity.note": command(
    object({ projectId: short.nullable(), text }),
    "Add an activity note",
    { projectId, text: "A studio update supported by recorded work" },
    "projectId may be null for studio notes; external collaborators require an accessible project.",
  ),
  "invoice.import": {
    ...command(
      object({
        provider: z.literal("quickbooks"),
        externalId: short,
        projectId: short,
      }),
      "Import a synced QuickBooks invoice",
      {
        provider: "quickbooks",
        externalId: "REPLACE_WITH_EXTERNAL_ID",
        projectId,
      },
      "Requires an authenticated financial operator session; agent tokens cannot import or link provider records.",
    ),
    agentAllowed: false,
  },
  "invoice.link": {
    ...command(
      object({
        provider: z.literal("quickbooks"),
        externalId: short,
        invoiceId: short,
      }),
      "Link a synced QuickBooks invoice",
      {
        provider: "quickbooks",
        externalId: "REPLACE_WITH_EXTERNAL_ID",
        invoiceId: id,
      },
      "Requires an authenticated financial operator session; agent tokens cannot import or link provider records.",
    ),
    agentAllowed: false,
  },
  "invoice.payment.import": {
    ...command(
      object({
        provider: z.enum(["quickbooks", "mercury"]),
        externalId: short,
        invoiceId: short,
        amountCents: money.positive().optional(),
      }),
      "Allocate a synced receipt",
      {
        provider: "mercury",
        externalId: "REPLACE_WITH_EXTERNAL_ID",
        invoiceId: id,
      },
      "Requires an authenticated financial operator session; agent tokens cannot import or link provider records.",
    ),
    agentAllowed: false,
  },
  "invoice.external.acknowledge": {
    ...command(
      object({ id: short }),
      "Acknowledge a reviewed provider invoice change",
      { id },
      "Requires an authenticated financial operator session; agent tokens cannot import or link provider records.",
    ),
    agentAllowed: false,
  },
};
export type CommandName = keyof typeof commands;
export const commandNames = Object.keys(commands) as CommandName[];
export const isCommandName = (name: string): name is CommandName =>
  Object.hasOwn(commands, name);

/** The same input contract is exercised by writes, validation and discovery. */
export function parseCommandInput<K extends CommandName>(
  name: K,
  raw: unknown,
  fail: (message: string, status?: number) => never,
): z.output<(typeof commands)[K]["schema"]> {
  const parsed = commands[name].schema.safeParse(raw);
  if (!parsed.success) fail(friendlyMessage(parsed.error.issues));
  return parsed.data as z.output<(typeof commands)[K]["schema"]>;
}
export function commandCatalog() {
  return commandNames
    .filter((name) => commands[name].agentAllowed)
    .map((name) => {
      const { schema, description, example, notes } = commands[name];
      const schemaType: z.ZodType = schema;
      const shapes: Record<string, z.ZodType>[] =
        schemaType instanceof z.ZodObject
          ? [schemaType.shape]
          : schemaType instanceof z.ZodUnion
            ? schemaType.options.flatMap((option) =>
                option instanceof z.ZodObject ? [option.shape] : [],
              )
            : [];
      const merged = Object.assign({}, ...shapes) as Record<string, z.ZodType>;
      const fields = Object.entries(merged) as [string, z.ZodType][];
      return {
        name,
        description,
        inputSchema: z.toJSONSchema(schema, {
          io: "input",
          unrepresentable: "any",
        }),
        validation:
          "Server validation also enforces refinements, permissions, and current record relationships.",
        required: fields
          .filter(([key]) =>
            shapes.every((shape) => shape[key] && !shape[key].isOptional()),
          )
          .map(([key]) => key),
        optional: fields
          .filter(
            ([key]) =>
              !shapes.every((shape) => shape[key] && !shape[key].isOptional()),
          )
          .map(([key]) => key),
        example,
        notes,
      };
    });
}
