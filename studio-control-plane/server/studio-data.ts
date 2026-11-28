import { restoreUnstaffedProposalHours } from "./proposal-staffing-migration.js";
import { assertMigrationPreservesInput } from "./migration-preservation.js";
import {
  RECONCILED_STUDIO_SCHEMA_VERSION,
  PROJECT_REMOVAL_SCHEMA_VERSION,
  OPPORTUNITY_CLOSE_DATE_SCHEMA_VERSION,
  TIMER_RECOVERY_SCHEMA_VERSION,
} from "../shared/schema-versions.js";
import { paymentTermsSchema } from "./payment-terms.js";
import { projectProposalPlanSchema } from "./opportunity-win-schemas.js";
import { timerAttributionIssue } from "./time-intervals.js";
import { crmRecordsStateSchema } from "./crm-records-schemas.js";
import { validateCrmRecordsState } from "./crm-records.js";
import { crmGrowthStateSchema } from "./crm-growth-schemas.js";
import { validateCrmGrowthState } from "./crm-growth.js";
import {
  timeSettingsSchema,
  timeExtensionShape,
} from "./time-feature-schemas.js";
import { CONTRACTOR_SCHEMA_VERSION } from "../shared/contractor-onboarding.js";
import {
  contractorOnboardingRecordSchema,
  contractorAccessFollowUpSchema,
  validateContractorOnboarding,
} from "./contractor-onboarding.js";
import {
  FOLLOW_UP_SCHEMA_VERSION,
  FOLLOW_UP_COMPLETION_LIMIT,
  followUpCompletionSchema,
} from "./follow-ups.js";
import {
  timeOffRecordSchema,
  TIME_OFF_SCHEMA_VERSION,
  validateTimeOff,
} from "./time-off-schemas.js";
import {
  OPPORTUNITY_LIFECYCLES,
  hasStrategicRelationships,
} from "../shared/relationships.js";
import {
  STRATEGIC_RELATIONSHIPS_SCHEMA_VERSION,
  interactionRecordSchema,
  INTERACTION_LIMIT,
  relationshipCompanyFields,
  relationshipSettingsSchema,
  relationshipDay,
  lossFields,
} from "./relationship-schemas.js";
import { validateRelationshipState } from "./relationship-validation.js";
import { captureAttribution } from "../shared/work-attribution.js";
import {
  reconcileStrandedContractorTime,
  CONTRACTOR_TIME_SCHEMA_VERSION,
} from "./contractor-time.js";
import { timeDisplaySchema } from "./work-schemas.js";
import { validateCommercialReferences } from "./commercial-validation.js";
import {
  agreementSchema,
  coverageSchema,
  obligationSchema,
  invoiceCoverageSchema,
  servicePeriodSchema,
  effortAllocationSchema,
  attributionSchema,
  relocationSchema,
  pendingIntervalSchema,
} from "./work-schemas.js";
import {
  initializeWorkReferences,
  validateWorkReferences,
} from "./work-references.js";
import { contactRecordSchema, companyStatusSchema } from "./crm-schemas.js";
import { migrateCrmContacts } from "./crm-migration.js";
import { emptyOfficeHours } from "../shared/office-hours.js";
import {
  officeHoursSchema,
  validateOfficeHours,
} from "./office-hours-schemas.js";
import { defaultMixtapeSettings } from "../shared/mixtapes.js";
import {
  mixtapeContributorSchema,
  mixtapeReleaseSchema,
  mixtapeSettingsSchema,
  validateMixtapeReferences,
} from "./mixtape-schemas.js";
import {
  taskMentionsSchema,
  validCommentMentions,
  attachmentRecordSchema,
  commentReactionsSchema,
} from "./task-comment-schema.js";
import { clientTagShape } from "./client-segmentation.js";
import { personalDetailsSchema } from "./person-details.js";
import {
  PROPOSAL_PACKAGES_SCHEMA_VERSION,
  proposalRecordSchema,
  upgradeLegacyProposal,
  validateProposalReferences,
} from "./proposal-schemas.js";
import { operationalCollections } from "./operational-review.js";
import {
  relationshipSchema,
  rateSettingsSchema,
  datedRateSchema,
} from "./person-rates.js";
import { bidRecordSchema, validateBid } from "./government-bid-schemas.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { validBoardOrder } from "../shared/kanban.js";
import {
  REVENUE_PLAN_SCHEMA_VERSION,
  revenuePlanSchema,
  validateRevenuePlanReferences,
} from "./revenue-plan.js";
import type { StudioState } from "../shared/types.js";

const OPPORTUNITY_OUTCOMES_SCHEMA_VERSION = 15;
const CONNECTED_PROPOSALS_SCHEMA_VERSION = 16;
export const TASK_ATTACHMENT_SCHEMA_VERSION = 21;
export const TIME_TRACKING_SCHEMA_VERSION = RECONCILED_STUDIO_SCHEMA_VERSION;
export const CRM_GROWTH_SCHEMA_VERSION = 26;
export const CRM_RECORDS_SCHEMA_VERSION = 27;
export const STUDIO_SCHEMA_VERSION = RECONCILED_STUDIO_SCHEMA_VERSION;
const hasTimeFeatures = (s: StudioState) =>
  Boolean(
    s.projects.some((p) => p.billableByDefault !== undefined) ||
      s.timeSettings ||
      s.timeTrash?.length ||
      s.togglMappings ||
      s.timeReminders ||
      s.timeFavorites ||
      [...s.timeEntries, ...s.timers].some(
        (t) => t.tags || t.editHistory || t.billRateCents !== undefined,
      ) ||
      s.timeEntries.some((e) => e.splitGroupId || e.source === "Import"),
  );
const hasConnectedFlow = (state: StudioState) =>
  state.opportunities.some(
    (o) => o.contactId !== undefined || o.referrerContactId !== undefined,
  ) ||
  state.offers.some(
    (o) => o.proposalSource !== undefined || o.supersedesOfferId !== undefined,
  );
const DELIVERABLE_STATUS_SCHEMA_VERSION = 6;
const PERSONAL_DETAILS_SCHEMA_VERSION = 4;
const SOURCED_RECORDS_SCHEMA_VERSION = 3;
const LEGACY_SCHEMA_VERSION = 1;
// Constructing Intl formatters is expensive; validation runs over every entry on every write.
const timezoneValidity = new Map<string, boolean>(),
  dateFormatters = new Map<string, Intl.DateTimeFormat>();
export const validTimezone = (value: string) => {
  let valid = timezoneValidity.get(value);
  if (valid === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
      valid = true;
    } catch {
      valid = false;
    }
    if (timezoneValidity.size < 1000) timezoneValidity.set(value, valid);
  }
  return valid;
};
/** A cached en-CA (YYYY-MM-DD) formatter. Throws for an invalid timezone, like the constructor. */
const localDateFormatter = (timeZone: string) => {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    if (dateFormatters.size < 1000) dateFormatters.set(timeZone, formatter);
  }
  return formatter;
};
const short = z.string().trim().min(1).max(200),
  note = z.string().max(12000),
  ident = short;
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
  );
const instant = z.string().datetime({ offset: true }),
  currency = z.string().regex(/^[A-Z]{3}$/),
  cents = z.number().int().min(0).max(100000000000);
const quantity = z.number().finite().min(0).max(10000),
  revision = z.number().int().positive();
const color = z.string().regex(/^#[0-9a-f]{6}$/i),
  email = z.union([
    z.literal(""),
    z
      .string()
      .trim()
      .email()
      .max(320)
      .transform((value) => value.toLowerCase()),
  ]);
const url = z.union([
  z.literal(""),
  z
    .string()
    .url()
    .refine((value) => /^https?:/.test(value)),
]);
const object = <T extends z.ZodRawShape>(shape: T) =>
  z.object(shape).passthrough();
const sourceLinkSchema = z
  .object({
    id: ident,
    version: revision,
    title: short,
    content: note,
    url,
    linkedAt: instant,
    linkedBy: ident,
  })
  .strict();
const record = { id: ident };
const storedTimeEntrySchema = object({
  ...record,
  timesheetCell: z.boolean().optional(),
  legacyDurationCorrectionDetected: z.literal(true).optional(),
  sourceTimerId: ident.optional(),
  intervalStart: instant.optional(),
  intervalEnd: instant.optional(),
  intervalTimezone: z.string().refine(validTimezone).optional(),
  originalInterval: z
    .object({
      start: z.string().max(200),
      end: z.string().max(200),
      timezone: z.string().max(200),
      date: day,
      hours: z.number().positive().max(24),
    })
    .strict()
    .optional(),
  durationBasis: z.literal("corrected").optional(),
  intervalCorrections: z
    .array(
      z
        .object({
          previous: z
            .object({
              start: z.string().max(200),
              end: z.string().max(200),
              timezone: z.string().max(200),
              date: day,
              hours: z.number().positive().max(24),
            })
            .strict(),
          actorId: ident,
          recordedAt: instant,
          reason: short,
        })
        .strict(),
    )
    .optional(),
  ...timeExtensionShape,
  displaySnapshot: timeDisplaySchema.optional(),
  attribution: attributionSchema.optional(),
  personId: ident,
  projectId: ident.nullable(),
  assignmentId: ident.nullable(),
  phase: short.nullable().optional(),
  deliverableId: ident.nullable().optional(),
  date: day,
  hours: z.number().positive().max(24),
  note,
  billable: z.boolean(),
  source: z.enum(["Manual", "Timer", "Import"]),
  costRateCents: cents.nullable().optional(),
  revision,
});
const storedTimerSchema = object({
  ...record,
  ...timeExtensionShape,
  displaySnapshot: timeDisplaySchema.optional(),
  attribution: attributionSchema.optional(),
  personId: ident,
  projectId: ident.nullable(),
  assignmentId: ident.nullable(),
  phase: short.nullable().optional(),
  deliverableId: ident.nullable().optional(),
  note,
  billable: z.boolean(),
  startedAt: z.string().max(200).default(""),
  timezone: z.string().max(200).default(""),
  costRateCents: cents.nullable().optional(),
});
const storedUndoTimerSchema = storedTimerSchema.extend({
  startedAt: instant,
  timezone: z.string().refine(validTimezone),
});
/** Corrupt running records can be discarded, but must never be retained as undoable state. */
export const restorableTimer = (value: unknown) =>
  storedUndoTimerSchema.safeParse(value).success;
const stateSchema = object({
  migrationArchive: z
    .object({
      version: z.literal(1),
      entries: z
        .array(
          z
            .object({
              kind: z.enum([
                "linked-opportunity-category",
                "legacy-company-email",
              ]),
              ownerId: ident,
              path: z.string().max(1000),
              value: z.string().max(2048),
            })
            .strict(),
        )
        .max(200000),
    })
    .strict()
    .optional(),
  crmGrowth: crmGrowthStateSchema.optional(),
  crmRecords: crmRecordsStateSchema.optional(),
  importTombstones: z
    .array(
      z
        .object({
          provider: z.literal("toggl"),
          id: z.string().min(1).max(512),
          personId: ident,
          deletedAt: instant,
        })
        .strict(),
    )
    .max(500000)
    .optional(),
  timeTrash: z
    .array(
      z.discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("entry"),
            record: storedTimeEntrySchema,
            deletedAt: instant,
            deletedBy: ident,
            priorOverlaps: z
              .array(
                z
                  .object({
                    id: ident,
                    intervalStart: instant,
                    intervalEnd: instant,
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("timer"),
            record: storedUndoTimerSchema,
            deletedAt: instant,
            deletedBy: ident,
          })
          .strict(),
      ]),
    )
    .optional(),
  timeSettings: timeSettingsSchema.optional(),
  timeFavorites: z.record(ident, z.array(ident).max(100)).optional(),
  timeReminders: z
    .record(
      ident,
      z
        .object({
          eightHours: z.boolean(),
          endOfDay: z
            .string()
            .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
            .nullable(),
          noTime: z.boolean(),
        })
        .strict(),
    )
    .optional(),
  togglMappings: z
    .object({
      people: z.record(ident, ident),
      projects: z.record(note, ident.nullable()),
      tasks: z.record(note, ident.nullable()),
    })
    .strict()
    .optional(),
  contractorOnboarding: z
    .array(contractorOnboardingRecordSchema)
    .max(20000)
    .optional(),
  contractorAccessFollowUps: z
    .array(contractorAccessFollowUpSchema)
    .max(100000)
    .optional(),
  followUpCompletions: z
    .array(followUpCompletionSchema)
    .max(FOLLOW_UP_COMPLETION_LIMIT)
    .optional(),
  interactions: z
    .array(interactionRecordSchema)
    .max(INTERACTION_LIMIT)
    .optional(),
  relationshipSettings: relationshipSettingsSchema.optional(),
  workRelocations: z.array(relocationSchema).max(100000).optional(),
  pendingTimeIntervals: z.array(pendingIntervalSchema).max(100000).optional(),
  agreements: z.array(agreementSchema).max(20000).optional(),
  workCoverage: z.array(coverageSchema).max(50000).optional(),
  billingObligations: z.array(obligationSchema).max(50000).optional(),
  invoiceCoverage: z.array(invoiceCoverageSchema).max(50000).optional(),
  servicePeriods: z.array(servicePeriodSchema).max(20000).optional(),
  effortAllocations: z.array(effortAllocationSchema).max(100000).optional(),
  confirmedEngagements: z
    .array(
      z
        .object({
          id: ident,
          engagementKey: ident,
          organizationId: ident,
          opportunityId: ident,
          projectIds: z.array(ident),
          name: short,
          signedDate: day,
          routing: z.enum(["Historical", "Active client contract"]),
          workState: note,
          outcome: z.literal("Confirmed contracted"),
          privateEvidence: z.record(z.string(), z.unknown()),
          sourceFileSha256: z.string().regex(/^[a-f0-9]{64}$/),
          recordedBy: ident,
          recordedAt: instant,
          revision,
        })
        .strict(),
    )
    .optional(),
  contractReviewHolds: z.record(z.string(), z.unknown()).optional(),
  operationalReviews: z
    .array(
      z
        .object({
          collection: z.enum(operationalCollections),
          recordId: ident,
          sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
          fields: z.record(z.string().max(240), note),
          reviewedBy: ident,
          reviewedAt: instant,
          workflowFields: z.array(z.string().max(240)).optional(),
          fieldReviews: z
            .record(
              z.string().max(240),
              z.object({ reviewedBy: ident, reviewedAt: instant }).strict(),
            )
            .optional(),
        })
        .strict(),
    )
    .max(20000)
    .optional(),
  schemaVersion: z.number().int().min(1).max(STUDIO_SCHEMA_VERSION),
  revision,
  currentPersonId: z.string(),
  demo: z.boolean(),
  studio: object({
    id: ident.optional(),
    name: short,
    timezone: z.string().refine(validTimezone, "Use an IANA timezone"),
    currency,
    today: day,
    timeLockedThrough: day.nullable().optional(),
  }),
  people: z.array(
    object({
      ...record,
      rateHistory: z.array(datedRateSchema).max(1000).optional(),
      contractorContactId: ident.nullable().optional(),
      personalDetails: personalDetailsSchema
        .extend({ pronouns: z.unknown().optional() })
        .optional(),
      relationship: relationshipSchema.optional(),
      rateSettings: rateSettingsSchema.optional(),
      name: short,
      initials: short,
      title: note,
      email: email.optional(),
      active: z.boolean(),
      revision: revision.optional(),
      role: z.enum(["Partner", "Operations", "Designer"]),
      financeAccess: z.boolean(),
      type: z.enum(["Employee", "Contractor"]),
      color,
      weeklyCapacity: z.number().min(0).max(168).nullable(),
      costRateCents: cents.nullable().optional(),
      projectIds: z.array(ident),
    }),
  ),
  contacts: z.array(contactRecordSchema).max(20000).optional(),
  organizations: z.array(
    object({
      ...record,
      ...relationshipCompanyFields,
      relationshipStatus: companyStatusSchema.optional(),
      primaryContactId: ident.nullable().optional(),
      ...clientTagShape,
      name: short,
      website: z
        .string()
        .max(2048)
        .refine(
          (value) =>
            !value ||
            (URL.canParse(value) &&
              ["http:", "https:"].includes(new URL(value).protocol)),
        )
        .optional(),
      industry: note,
      contactName: note,
      email,
      phoneNumber: z.string().trim().max(100).optional(),
      color,
      avatarUrl: z.string().max(2048).optional(),
      logoUrl: z.string().max(2048).optional(),
      contacts: z
        .array(
          object({
            name: note,
            emails: z.array(email).max(20),
            role: note,
            notes: note,
          }),
        )
        .max(100)
        .optional(),
      notes: note.optional(),
      revision: revision.optional(),
    }),
  ),
  opportunities: z.array(
    object({
      ...record,
      sourceLinks: z.array(sourceLinkSchema).max(100).optional(),
      ...lossFields,
      boardOrder: z.string().refine(validBoardOrder).optional(),
      stageEnteredOn: relationshipDay.nullable().optional(),
      closedOn: relationshipDay.nullable().optional(),
      ...clientTagShape,
      name: short,
      contactId: ident.nullable().optional(),
      referrerContactId: ident.nullable().optional(),
      organizationId: z.union([ident, z.literal("")]),
      ownerId: ident.nullable(),
      stage: z.enum([
        "Unknown",
        "Discovery",
        "Scoping",
        "Proposal out",
        "Agreement",
      ]),
      lifecycle: z.enum(OPPORTUNITY_LIFECYCLES),
      valueCents: cents.nullable().optional(),
      probability: z.number().min(0).max(100).nullable().optional(),
      currency,
      nextAction: note,
      nextActionDate: day.nullable(),
      source: note,
      description: note,
      revision,
      convertedProjectId: ident.optional(),
    }),
  ),
  projects: z.array(
    object({
      ...record,
      completionHistory: z
        .array(
          z
            .object({
              closedAt: instant,
              closedBy: ident,
              deliverables: z.array(
                z
                  .object({
                    id: ident,
                    reference: short.optional(),
                    projectId: ident,
                    title: short,
                    description: note,
                    status: z.enum(["Not started", "In progress", "Delivered"]),
                    dueDate: day.nullable(),
                    obligations: z.array(
                      z
                        .object({
                          id: ident,
                          label: short,
                          satisfied: z.boolean(),
                          evidence: note,
                        })
                        .strict(),
                    ),
                    revision,
                  })
                  .strict(),
              ),
            })
            .strict(),
        )
        .max(1000)
        .optional(),
      removedAt: instant.optional(),
      statusBeforeRemoval: z
        .enum(["Active", "On hold", "Completed"])
        .optional(),
      proposalPlan: projectProposalPlanSchema.optional(),
      activePhaseId: ident.optional(),
      paymentTerms: paymentTermsSchema.optional(),
      name: short,
      clientId: ident,
      description: note,
      purpose: note,
      direction: note,
      phase: short,
      status: z.enum(["Active", "On hold", "Completed"]),
      health: z.enum(["On track", "At risk", "Needs attention"]),
      color,
      commercialOwnerId: ident.nullable(),
      creativeOwnerId: ident.nullable(),
      deliveryOwnerId: ident.nullable(),
      memberIds: z.array(ident),
      startDate: day.nullable().optional(),
      agreedDate: day.nullable(),
      forecastDate: day.nullable(),
      feeCents: cents.nullable().optional(),
      baselineFeeCents: cents.nullable().optional(),
      currency,
      brief: note,
      links: z.array(
        object({
          ...record,
          title: short,
          url: z
            .string()
            .url()
            .refine((value) => /^https?:/.test(value)),
          kind: z.enum(["Figma", "Document", "Website", "Folder", "Other"]),
        }),
      ),
      revision,
      offerId: ident.optional(),
      opportunityId: ident.optional(),
    }),
  ),
  deliverables: z.array(
    object({
      ...record,
      projectId: ident,
      title: short,
      description: note,
      status: z.enum(["Not started", "In progress", "Delivered"]),
      dueDate: day.nullable(),
      obligations: z.array(
        object({
          ...record,
          label: short,
          satisfied: z.boolean(),
          evidence: note,
        }),
      ),
      revision,
    }),
  ),
  assignments: z.array(
    object({
      ...record,
      unstaffedProposalHours: z.number().nonnegative().optional(),
      boardOrder: z
        .string()
        .refine(validBoardOrder, "Invalid board order")
        .optional(),
      abandoned: z.boolean().optional(),
      comments: z
        .array(
          object({
            ...record,
            authorId: ident,
            text: z.string().trim().max(8000),
            createdAt: instant,
            mentions: taskMentionsSchema.optional(),
            reactions: commentReactionsSchema.optional(),
            attachments: z.array(attachmentRecordSchema).max(4).optional(),
          })
            .refine(validCommentMentions, "Invalid comment mention positions")
            .refine(
              (comment) => !!comment.text || !!comment.attachments?.length,
              "Empty comment",
            ),
        )
        .optional(),
      commentReads: z.record(ident, ident).optional(),
      projectId: ident,
      deliverableId: ident,
      title: short,
      description: note,
      makerId: ident,
      reviewerId: ident.nullable(),
      status: z.enum(["To do", "In progress", "In review", "Done"]),
      dueDate: day.nullable(),
      reviewDate: day.nullable().optional(),
      estimatedHours: quantity.nullable(),
      remainingHours: quantity.nullable(),
      remainingUpdatedAt: instant,
      blocker: note,
      version: z.number().int().min(0),
      revision,
    }),
  ),
  reviews: z.array(
    object({
      ...record,
      assignmentId: ident,
      projectId: ident,
      reviewerId: ident.nullable(),
      submittedBy: ident,
      version: z.number().int().positive(),
      artifactUrl: url,
      note,
      status: z.enum([
        "Pending",
        "Approved",
        "Changes requested",
        "Superseded",
      ]),
      decisionNote: note,
      submittedAt: instant,
      decidedAt: instant.nullable(),
    }),
  ),
  sources: z.array(
    object({
      ...record,
      history: z
        .array(
          z
            .object({
              version: revision,
              title: short,
              content: note,
              occurredAt: z.union([day, instant]),
              changedBy: ident,
              changedAt: instant,
            })
            .strict(),
        )
        .max(1000)
        .optional(),
      capture: z
        .object({
          providerExternalId: z.string().min(1).max(300),
          sourceEventId: z.string().min(1).max(300),
          receivedAt: instant,
          meetingStartsAt: instant.nullable(),
          meetingEndsAt: instant.nullable(),
          referrer: z.string().max(500),
          campaign: z.record(
            z
              .string()
              .regex(
                /^(utm_source|utm_medium|utm_campaign|utm_term|utm_content)$/,
              ),
            z.string().max(300),
          ),
          recordId: ident,
          revision,
          provider: z.enum(["gmail", "google-calendar", "website", "calcom"]),
          direction: z.enum(["inbound", "outbound", "unknown"]),
          meetingStatus: z
            .enum(["scheduled", "cancelled", "completed"])
            .nullable(),
          contactId: ident.nullable(),
          opportunityId: ident.nullable(),
          interactionId: ident.nullable(),
        })
        .strict()
        .optional(),
      organizationId: ident.nullable().optional(),
      projectId: ident.nullable(),
      title: short,
      kind: z.enum(["Meeting", "Document", "Email", "Note"]),
      provider: short,
      externalId: ident,
      content: note,
      url,
      author: short,
      occurredAt: z.union([day, instant]),
      capturedAt: instant,
      audience: z.enum(["studio", "project", "finance"]),
      version: revision,
      availability: z.enum(["Readable", "Link only"]),
    }),
  ),
  timeEntries: z.array(storedTimeEntrySchema),
  timers: z.array(storedTimerSchema),
  weekReviews: z.array(
    object({
      ...record,
      personId: ident,
      weekStart: day,
      status: z.enum(["Submitted", "Approved", "Returned"]),
      reason: note,
      updatedAt: instant,
      reviewerId: ident.nullable(),
      administrativeFinalization: z
        .object({ actorId: ident, recordedAt: instant, reason: short })
        .strict()
        .optional(),
      history: z
        .array(
          z
            .object({
              status: z.enum(["Submitted", "Approved", "Returned"]),
              reason: note,
              updatedAt: instant,
              reviewerId: ident.nullable(),
              administrativeFinalization: z
                .object({ actorId: ident, recordedAt: instant, reason: short })
                .strict()
                .optional(),
            })
            .strict(),
        )
        .max(1000)
        .optional(),
    }),
  ),
  changes: z.array(
    object({
      ...record,
      projectId: ident,
      title: short,
      description: note,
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
        .optional(),
      hours: quantity.nullable(),
      requestedDate: day.nullable(),
      status: z.enum(["Proposed", "Approved", "Declined"]),
      sourceId: ident.nullable(),
      evidence: note,
      createdBy: ident,
      approvedBy: ident.nullable(),
      createdAt: instant,
    }),
  ),
  offers: z.array(
    object({
      ...record,
      sourceLinks: z.array(sourceLinkSchema).max(100).optional(),
      supersedesOfferId: ident.optional(),
      proposalSource: object({
        proposalId: ident,
        organizationId: ident,
        proposalRevision: revision,
        preparedAt: instant,
        optionId: ident,
        retainerIds: z.array(ident).max(12),
        startDate: day.nullable(),
        phases: z
          .array(
            object({
              name: z.string().max(200),
              deliverables: note,
              weeks: z.number().int().positive().nullable(),
              revisions: z.number().int().nonnegative().nullable(),
              offsetWeeks: z.number().int(),
              startWeek: z.number().int().nonnegative(),
              endWeek: z.number().int().nonnegative(),
            }),
          )
          .max(32),
      }).optional(),
      opportunityId: ident,
      title: short,
      scope: note,
      feeCents: cents.optional(),
      currency,
      status: z.enum(["Draft", "Issued", "Authorized"]),
      version: revision,
      artifactText: note.optional(),
      artifactHash: z.string().optional(),
      issueEvidence: note,
      authorizationEvidence: note,
      authorizedBy: ident.nullable(),
      createdAt: instant,
      issuedAt: instant.nullable(),
      authorizedAt: instant.nullable(),
    }),
  ),
  invoices: z.array(
    object({
      ...record,
      projectId: ident,
      number: short,
      amountCents: cents,
      paidCents: cents,
      issueDate: day,
      dueDate: day,
      status: z.enum(["Draft", "Issued", "Paid", "Void"]),
      source: note,
      currency: currency.optional(),
      issueEvidence: note.optional(),
      revision: revision.optional(),
      voidedAt: instant.nullable().optional(),
      voidReason: note.optional(),
    }),
  ),
  invoicePayments: z.array(
    object({
      ...record,
      invoiceId: ident,
      amountCents: cents.positive(),
      date: day,
      reference: short,
      evidence: note,
      createdAt: instant,
      recordedBy: ident,
      reversedAt: instant.nullable(),
      reversalReason: note,
    }),
  ),
  revenuePlans: z.array(revenuePlanSchema).optional(),
  proposals: z.array(proposalRecordSchema).max(500).optional(),
  timeOff: z.array(timeOffRecordSchema).max(20000).default([]),
  officeHours: officeHoursSchema.optional(),
  mixtapeContributors: z.array(mixtapeContributorSchema).max(5000).optional(),
  mixtapeReleases: z.array(mixtapeReleaseSchema).max(5000).optional(),
  mixtapeSettings: mixtapeSettingsSchema.optional(),
  governmentBids: z.array(bidRecordSchema).max(2000).optional(),
  events: z.array(
    object({
      ...record,
      title: short,
      projectId: ident.nullable(),
      start: instant,
      end: instant,
      attendeeIds: z.array(ident),
      organizerId: ident,
      location: note,
      notes: note,
      status: z.enum(["Scheduled", "Cancelled"]),
      allDay: z.boolean().optional(),
    }),
  ),
  activities: z.array(
    object({
      ...record,
      projectId: ident.nullable(),
      actorId: ident,
      action: short,
      text: note,
      createdAt: instant,
      audience: z.enum(["studio", "project", "finance"]),
    }),
  ),
});

export function promoteStudioSchema(state: StudioState) {
  if (
    state.projects.some(
      (p) => p.removedAt !== undefined || p.statusBeforeRemoval !== undefined,
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      PROJECT_REMOVAL_SCHEMA_VERSION,
    );
  if (state.opportunities.some((o) => o.closedOn !== undefined))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      OPPORTUNITY_CLOSE_DATE_SCHEMA_VERSION,
    );
  if (state.crmRecords)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      CRM_RECORDS_SCHEMA_VERSION,
    );
  if (state.crmGrowth || state.sources.some((source) => source.capture))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      CRM_GROWTH_SCHEMA_VERSION,
    );
  if (hasTimeFeatures(state))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      TIME_TRACKING_SCHEMA_VERSION,
    );
  if (
    state.contractorOnboarding?.length ||
    state.contractorAccessFollowUps?.length ||
    state.people.some((person) => person.contractorContactId !== undefined)
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      CONTRACTOR_SCHEMA_VERSION,
    );
  if (
    [...state.timeEntries, ...state.timers].some((t) => t.displaySnapshot) ||
    (state.pendingTimeIntervals ?? []).some(
      (p) => p.capture || p.originalCapture || p.corrections?.length,
    ) ||
    state.weekReviews.some(
      (w) => w.administrativeFinalization || w.history?.length,
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      CONTRACTOR_TIME_SCHEMA_VERSION,
    );
  if (state.followUpCompletions?.length)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      FOLLOW_UP_SCHEMA_VERSION,
    );
  if (
    state.assignments.some((task) =>
      task.comments?.some((comment) => comment.attachments?.length),
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      TASK_ATTACHMENT_SCHEMA_VERSION,
    );
  if (state.timeOff?.length)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      TIME_OFF_SCHEMA_VERSION,
    );
  if (hasConnectedFlow(state))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      CONNECTED_PROPOSALS_SCHEMA_VERSION,
    );
  if (state.opportunities.some((o) => o.lifecycle === "Abandoned"))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      OPPORTUNITY_OUTCOMES_SCHEMA_VERSION,
    );
  if (hasStrategicRelationships(state))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      STRATEGIC_RELATIONSHIPS_SCHEMA_VERSION,
    );
  if (
    state.relationshipSettings ||
    state.interactions?.length ||
    state.sources.some((s) => s.organizationId !== undefined) ||
    (state.contacts ?? []).some((c) => c.relationshipNotes !== undefined) ||
    state.organizations.some(
      (o) =>
        o.relationshipOwnerId !== undefined ||
        o.nextFollowUpOn !== undefined ||
        o.nextFollowUp !== undefined ||
        o.relationshipNotes !== undefined,
    ) ||
    state.opportunities.some(
      (o) =>
        o.stageEnteredOn !== undefined ||
        o.closeReason !== undefined ||
        o.closeNote !== undefined ||
        o.boardOrder !== undefined,
    )
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 12);
  if (
    (state.officeHours?.guests.length ?? 0) > 0 ||
    (state.officeHours?.episodes.length ?? 0) > 0
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 11);
  if (
    (state.contacts?.length ?? 0) > 0 ||
    state.organizations.some(
      (company) =>
        company.primaryContactId !== undefined ||
        company.relationshipStatus !== undefined,
    )
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 9);
  if (
    (state.mixtapeReleases?.length ?? 0) > 0 ||
    (state.mixtapeContributors?.length ?? 0) > 0 ||
    (state.mixtapeSettings?.revision ?? 1) > 1
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 8);
  if (state.people.some((person) => person.personalDetails !== undefined))
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 5);
  if ((state.proposals?.length ?? 0) > 0)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      PROPOSAL_PACKAGES_SCHEMA_VERSION,
    );
  if (state.confirmedEngagements?.length || state.contractReviewHolds)
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 5);
  if ((state.operationalReviews?.length ?? 0) > 0)
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 5);
  if (
    state.sources.some(
      (s) =>
        s.operationalContent !== undefined || s.operationalTitle !== undefined,
    ) ||
    state.opportunities.some(
      (o) =>
        o.sharedDescription !== undefined || o.sharedNextAction !== undefined,
    ) ||
    state.projects.some(
      (p) =>
        p.operationalBrief !== undefined ||
        p.operationalDescription !== undefined ||
        p.operationalPurpose !== undefined ||
        p.operationalDirection !== undefined,
    )
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 5);
  if (
    state.organizations.some(
      (o) => o.contacts !== undefined || o.notes !== undefined,
    ) ||
    state.projects.some((p) =>
      [p.commercialOwnerId, p.creativeOwnerId, p.deliveryOwnerId].some(
        (id) => id === null,
      ),
    ) ||
    state.opportunities.some(
      (o) =>
        o.ownerId === null ||
        o.stage === "Unknown" ||
        o.lifecycle === "Historical",
    )
  )
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 3);
  if (state.assignments.some((task) => task.comments?.length || task.abandoned))
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 7);
  if ((state.governmentBids?.length ?? 0) > 0)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? LEGACY_SCHEMA_VERSION,
      7,
    );
  if (
    state.deliverables.some(
      (deliverable) => deliverable.status === "Not started",
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? LEGACY_SCHEMA_VERSION,
      DELIVERABLE_STATUS_SCHEMA_VERSION,
    );
  if (state.people.some((person) => person.personalDetails !== undefined))
    state.schemaVersion = Math.max(
      state.schemaVersion ?? LEGACY_SCHEMA_VERSION,
      PERSONAL_DETAILS_SCHEMA_VERSION,
    );
  else if (
    state.organizations.some(
      (o) => o.contacts !== undefined || o.notes !== undefined,
    ) ||
    state.projects.some((p) =>
      [p.commercialOwnerId, p.creativeOwnerId, p.deliveryOwnerId].some(
        (id) => id === null,
      ),
    ) ||
    state.opportunities.some(
      (o) =>
        o.ownerId === null ||
        o.stage === "Unknown" ||
        o.lifecycle === "Historical",
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? LEGACY_SCHEMA_VERSION,
      SOURCED_RECORDS_SCHEMA_VERSION,
    );
  else if ((state.revenuePlans?.length ?? 0) > 0)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? LEGACY_SCHEMA_VERSION,
      REVENUE_PLAN_SCHEMA_VERSION,
    );
  if (
    (state.schemaVersion ?? 1) >= 10 ||
    state.people.some(
      (person) =>
        person.personalDetails &&
        Object.hasOwn(person.personalDetails, "pronouns"),
    )
  )
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      RECONCILED_STUDIO_SCHEMA_VERSION,
    );
}

/** A new real workspace is empty; fictional seed data never enters this path. */
export function makeEmptyStudio(
  options: {
    name?: string;
    timezone?: string;
    currency?: string;
    now?: Date;
  } = {},
): StudioState {
  const timezone = options.timezone ?? "America/Denver";
  if (!validTimezone(timezone)) throw new Error("Use a valid IANA timezone");
  return stateSchema.parse({
    schemaVersion: LEGACY_SCHEMA_VERSION,
    revision: 1,
    currentPersonId: "",
    demo: false,
    studio: {
      id: randomUUID(),
      name: options.name ?? "Your studio",
      timezone,
      currency: options.currency ?? "USD",
      today: new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(options.now ?? new Date()),
    },
    people: [],
    organizations: [],
    opportunities: [],
    officeHours: emptyOfficeHours(),
    governmentBids: [],
    mixtapeContributors: [],
    mixtapeReleases: [],
    mixtapeSettings: defaultMixtapeSettings(),
    projects: [],
    deliverables: [],
    assignments: [],
    reviews: [],
    sources: [],
    timeEntries: [],
    timers: [],
    weekReviews: [],
    changes: [],
    offers: [],
    invoices: [],
    invoicePayments: [],
    events: [],
    activities: [],
  }) as StudioState;
}

/** Structural and reference validation for stored state and consistent backup recovery. */
export function validateStudioState(raw: unknown): StudioState {
  const state = stateSchema.parse(raw) as StudioState;
  if (
    state.projects.some(
      (p) => Boolean(p.removedAt) !== Boolean(p.statusBeforeRemoval),
    )
  )
    throw new Error("Removed project state must include its previous status");
  if (
    (state.crmGrowth || state.sources.some((source) => source.capture)) &&
    (state.schemaVersion ?? 1) < CRM_GROWTH_SCHEMA_VERSION
  )
    throw new Error("CRM growth and capture require studio schema version 26");
  if (
    state.crmRecords &&
    (state.schemaVersion ?? 1) < CRM_RECORDS_SCHEMA_VERSION
  )
    throw new Error("CRM record operations require studio schema version 27");
  validateCrmRecordsState(state);
  validateCrmGrowthState(state);
  for (const source of state.sources) {
    const capture = source.capture;
    if (!capture) continue;
    if (
      source.provider !== "crm-capture" ||
      source.externalId !== capture.recordId ||
      source.version !== capture.revision ||
      source.audience !== "finance"
    )
      throw new Error("Captured evidence identity or privacy is invalid");
    if (
      (capture.contactId &&
        !state.contacts?.some((row) => row.id === capture.contactId)) ||
      (capture.opportunityId &&
        !state.opportunities.some((row) => row.id === capture.opportunityId)) ||
      (capture.interactionId &&
        !state.interactions?.some((row) => row.id === capture.interactionId))
    )
      throw new Error("Captured evidence references a missing record");
  }
  if (hasTimeFeatures(state) && (state.schemaVersion ?? 1) < 25)
    throw new Error("Time tracking features require studio schema version 25");
  if (
    (state.schemaVersion ?? 1) < CONTRACTOR_TIME_SCHEMA_VERSION &&
    ([...state.timeEntries, ...state.timers].some((t) => t.displaySnapshot) ||
      (state.pendingTimeIntervals ?? []).some(
        (p) => p.capture || p.originalCapture || p.corrections?.length,
      ) ||
      state.weekReviews.some(
        (w) => w.administrativeFinalization || w.history?.length,
      ))
  )
    throw new Error(
      "Contractor time history requires studio schema version 23",
    );
  if (
    state.assignments.some((task) =>
      task.comments?.some((comment) => comment.attachments?.length),
    ) &&
    (state.schemaVersion ?? 1) < TASK_ATTACHMENT_SCHEMA_VERSION
  )
    throw new Error("Task attachments require studio schema version 21");
  if (
    hasConnectedFlow(state) &&
    (state.schemaVersion ?? 1) < CONNECTED_PROPOSALS_SCHEMA_VERSION
  )
    throw new Error("Connected proposals require studio schema version 16");
  if (
    state.opportunities.some((o) => o.lifecycle === "Abandoned") &&
    (state.schemaVersion ?? 1) < OPPORTUNITY_OUTCOMES_SCHEMA_VERSION
  )
    throw new Error("Abandoned opportunities require studio schema version 15");
  if (
    state.timeOff?.length &&
    (state.schemaVersion ?? 1) < TIME_OFF_SCHEMA_VERSION
  )
    throw new Error("Time off requires studio schema version 17");
  validateTimeOff(state.timeOff ?? [], state, (message) => {
    throw new Error(message);
  });
  if (state.officeHours) {
    if (
      (state.officeHours.guests.length || state.officeHours.episodes.length) &&
      (state.schemaVersion ?? 1) < 11
    )
      throw new Error("Office Hours requires studio schema version 11");
    validateOfficeHours(state.officeHours, state, (message) => {
      throw new Error(message);
    });
  }
  if (
    ((state.mixtapeReleases?.length ?? 0) > 0 ||
      (state.mixtapeContributors?.length ?? 0) > 0) &&
    (state.schemaVersion ?? 1) < 8
  )
    throw new Error("Mixtapes require studio schema version 8");
  for (const rows of [
    state.mixtapeReleases ?? [],
    state.mixtapeContributors ?? [],
  ])
    if (new Set(rows.map((r) => r.id)).size !== rows.length)
      throw new Error("Duplicate mixtape identity");
  for (const release of state.mixtapeReleases ?? [])
    validateMixtapeReferences(release, state, (message) => {
      throw new Error(message);
    });
  if ((state.governmentBids?.length ?? 0) > 0 && (state.schemaVersion ?? 1) < 7)
    throw new Error("Government bids require studio schema version 7");
  if (
    new Set((state.governmentBids ?? []).map((bid) => bid.id)).size !==
    (state.governmentBids ?? []).length
  )
    throw new Error("Duplicate government bid identity");
  for (const bid of state.governmentBids ?? [])
    validateBid(bid, state, (message) => {
      throw new Error(message);
    });
  if (
    (state.proposals?.length ?? 0) > 0 &&
    (state.schemaVersion ?? LEGACY_SCHEMA_VERSION) <
      PROPOSAL_PACKAGES_SCHEMA_VERSION
  )
    throw new Error(
      `Proposals require studio schema version ${PROPOSAL_PACKAGES_SCHEMA_VERSION} or later`,
    );
  if (
    state.deliverables.some(
      (deliverable) => deliverable.status === "Not started",
    ) &&
    (state.schemaVersion ?? LEGACY_SCHEMA_VERSION) <
      DELIVERABLE_STATUS_SCHEMA_VERSION
  )
    throw new Error("Not started deliverables require studio schema version 6");
  if (
    new Set((state.proposals ?? []).map((proposal) => proposal.id)).size !==
    (state.proposals ?? []).length
  )
    throw new Error("Duplicate proposal identity");
  for (const proposal of state.proposals ?? [])
    validateProposalReferences(proposal, state, (message) => {
      throw new Error(message);
    });
  if (
    state.schemaVersion === LEGACY_SCHEMA_VERSION &&
    (state.revenuePlans?.length ?? 0) > 0
  )
    throw new Error("Revenue plans require studio schema version 2");
  for (const project of state.projects)
    if (project.proposalPlan) {
      const p = state.proposals?.find(
        (p) => p.id === project.proposalPlan!.proposalId,
      );
      if (!p?.won || p.won.projectId !== project.id)
        throw new Error(
          "A proposal delivery plan requires its winning proposal",
        );
    } else if (project.activePhaseId)
      throw new Error("A selected phase requires a proposal delivery plan");
  const collections = [
    "people",
    "organizations",
    "opportunities",
    "projects",
    "deliverables",
    "assignments",
    "reviews",
    "sources",
    "timeEntries",
    "timers",
    "weekReviews",
    "changes",
    "offers",
    "invoices",
    "events",
    "activities",
  ] as const;
  const ids = Object.fromEntries(
    collections.map((key) => {
      const set = new Set(state[key].map((item) => item.id));
      if (set.size !== state[key].length)
        throw new Error(`Duplicate identity in ${key}`);
      return [key, set];
    }),
  ) as Record<(typeof collections)[number], Set<string>>;
  const ref = (kind: keyof typeof ids, key: string | null | undefined) => {
    if (key && !ids[kind].has(key))
      throw new Error(`Missing ${kind} reference: ${key}`);
  };
  const contactIds = new Set(
    (state.contacts ?? []).map((contact) => contact.id),
  );
  if (contactIds.size !== (state.contacts?.length ?? 0))
    throw new Error("Duplicate contact identity");
  if (
    ((state.contacts?.length ?? 0) > 0 ||
      state.organizations.some(
        (company) =>
          company.primaryContactId !== undefined ||
          company.relationshipStatus !== undefined,
      )) &&
    (state.schemaVersion ?? 1) < 9
  )
    throw new Error(
      "Contacts and company relationships require studio schema version 9",
    );
  for (const contact of state.contacts ?? []) {
    const linkIds = new Set<string>(),
      currentCompanies = new Set<string>();
    for (const link of contact.affiliations) {
      if (linkIds.has(link.id))
        throw new Error("Duplicate company connection identity");
      linkIds.add(link.id);
      ref("organizations", link.organizationId);
      if (link.status === "Current") {
        if (currentCompanies.has(link.organizationId))
          throw new Error("Duplicate current company connection");
        currentCompanies.add(link.organizationId);
        if (link.endedOn)
          throw new Error("Current company connection has an end date");
      }
      if (link.startedOn && link.endedOn && link.endedOn < link.startedOn)
        throw new Error("Company connection dates are reversed");
    }
  }
  for (const company of state.organizations)
    if (company.primaryContactId) {
      const contact = state.contacts?.find(
        (item) => item.id === company.primaryContactId,
      );
      if (
        !contact?.affiliations.some(
          (link) =>
            link.organizationId === company.id && link.status === "Current",
        )
      )
        throw new Error(
          "Primary contact must have a current connection to this company",
        );
    }
  const completionIds = new Set<string>();
  if (
    state.followUpCompletions?.length &&
    (state.schemaVersion ?? 1) < FOLLOW_UP_SCHEMA_VERSION
  )
    throw new Error("Follow-up history requires studio schema version 22");
  for (const item of state.followUpCompletions ?? []) {
    if (completionIds.has(item.id))
      throw new Error("Duplicate follow-up completion identity");
    completionIds.add(item.id);
    if (item.targetType === "contact") {
      if (!contactIds.has(item.targetId))
        throw new Error("Missing follow-up contact");
    } else
      ref(
        item.targetType === "company" ? "organizations" : "opportunities",
        item.targetId,
      );
    ref("people", item.ownerId);
    ref("people", item.completedBy);
  }
  validateContractorOnboarding(state);
  if (
    (state.contractorOnboarding?.length ||
      state.contractorAccessFollowUps?.length ||
      state.people.some(
        (person) => person.contractorContactId !== undefined,
      )) &&
    (state.schemaVersion ?? 1) < CONTRACTOR_SCHEMA_VERSION
  )
    throw new Error("Contractor onboarding requires studio schema version 23");
  ref("people", state.currentPersonId);
  if (
    new Set((state.proposals ?? []).map((proposal) => proposal.id)).size !==
    (state.proposals ?? []).length
  )
    throw new Error("Duplicate proposal identity");
  for (const proposal of state.proposals ?? [])
    validateProposalReferences(proposal, state, (message) => {
      throw new Error(message);
    });
  const engagementKeys = new Set<string>();
  for (const e of state.confirmedEngagements ?? []) {
    if (engagementKeys.has(e.engagementKey))
      throw new Error("Duplicate engagement key");
    engagementKeys.add(e.engagementKey);
    ref("organizations", e.organizationId);
    ref("opportunities", e.opportunityId);
    ref("people", e.recordedBy);
    e.projectIds.forEach((id) => ref("projects", id));
  }
  for (const p of state.people)
    p.projectIds.forEach((id) => ref("projects", id));
  for (const project of state.projects)
    if (
      project.startDate &&
      [project.agreedDate, project.forecastDate].some(
        (date) => date && date < project.startDate!,
      )
    )
      throw new Error(
        "The project start date must be on or before its delivery dates",
      );
  for (const p of state.projects) {
    ref("organizations", p.clientId);
    [
      p.commercialOwnerId,
      p.creativeOwnerId,
      p.deliveryOwnerId,
      ...p.memberIds,
    ].forEach((id) => ref("people", id));
    ref("offers", p.offerId);
    ref("opportunities", p.opportunityId);
    if (new Set(p.links.map((link) => link.id)).size !== p.links.length)
      throw new Error("Duplicate project link identity");
  }
  for (const o of state.opportunities) {
    for (const key of [o.contactId, o.referrerContactId])
      if (key && !contactIds.has(key))
        throw new Error("Missing opportunity contact");
    ref("organizations", o.organizationId);
    ref("people", o.ownerId);
    ref("projects", o.convertedProjectId);
    if (o.organizationId) delete o.category;
  }
  for (const d of state.deliverables) {
    ref("projects", d.projectId);
    if (new Set(d.obligations.map((o) => o.id)).size !== d.obligations.length)
      throw new Error("Duplicate obligation identity");
  }
  const attachmentIds = new Set<string>();
  for (const a of state.assignments) {
    ref("projects", a.projectId);
    ref("deliverables", a.deliverableId);
    ref("people", a.makerId);
    ref("people", a.reviewerId);
    if (
      state.deliverables.find((d) => d.id === a.deliverableId)?.projectId !==
      a.projectId
    )
      throw new Error("Assignment and deliverable projects differ");
    const commentIds = new Set((a.comments ?? []).map((comment) => comment.id));
    if (commentIds.size !== (a.comments?.length ?? 0))
      throw new Error("Duplicate task comment identity");
    for (const comment of a.comments ?? []) {
      ref("people", comment.authorId);
      for (const reaction of comment.reactions ?? [])
        for (const personId of reaction.personIds) ref("people", personId);
      for (const mention of comment.mentions ?? [])
        ref("people", mention.personId);
      for (const attachment of comment.attachments ?? []) {
        if (attachmentIds.has(attachment.id))
          throw new Error("Duplicate task attachment identity");
        attachmentIds.add(attachment.id);
      }
    }
    for (const [personId, commentId] of Object.entries(a.commentReads ?? {})) {
      ref("people", personId);
      if (!commentIds.has(commentId))
        throw new Error("Missing task comment read reference");
    }
  }
  for (const r of state.reviews) {
    ref("assignments", r.assignmentId);
    ref("projects", r.projectId);
    ref("people", r.reviewerId);
    ref("people", r.submittedBy);
    if (
      state.assignments.find((a) => a.id === r.assignmentId)?.projectId !==
        r.projectId &&
      !state.workRelocations?.some(
        (m) => m.reviewIds.includes(r.id) && m.fromProjectId === r.projectId,
      )
    )
      throw new Error("Review and assignment projects differ");
  }
  // Historical time keeps its recorded deliverable when the task is moved later.
  const deliverableById = new Map(state.deliverables.map((d) => [d.id, d])),
    assignmentById = new Map(state.assignments.map((a) => [a.id, a]));
  for (const entry of state.timeEntries) {
    ref("people", entry.personId);
    ref("projects", entry.projectId);
    ref("assignments", entry.assignmentId);
    ref("deliverables", entry.deliverableId);
    if (
      entry.deliverableId &&
      deliverableById.get(entry.deliverableId)?.projectId !== entry.projectId &&
      !state.workRelocations?.some(
        (m) =>
          m.timeEntryIds.includes(entry.id) &&
          m.fromProjectId === entry.projectId &&
          entry.attribution?.projectId === entry.projectId &&
          entry.attribution?.deliverableId === entry.deliverableId,
      )
    )
      throw new Error("Time and deliverable projects differ");
    if (
      entry.assignmentId &&
      assignmentById.get(entry.assignmentId)?.projectId !== entry.projectId &&
      !state.workRelocations?.some(
        (m) =>
          m.timeEntryIds.includes(entry.id) &&
          m.taskIds.includes(entry.assignmentId!) &&
          m.fromProjectId === entry.projectId &&
          entry.attribution?.projectId === entry.projectId &&
          entry.attribution?.assignmentId === entry.assignmentId,
      )
    )
      throw new Error("Time and assignment projects differ");
  }
  for (const source of state.sources) ref("projects", source.projectId);
  for (const w of state.weekReviews) {
    ref("people", w.personId);
    ref("people", w.reviewerId);
    if (w.administrativeFinalization)
      ref("people", w.administrativeFinalization.actorId);
    for (const item of w.history ?? []) {
      ref("people", item.reviewerId);
      if (item.administrativeFinalization)
        ref("people", item.administrativeFinalization.actorId);
    }
  }
  for (const c of state.changes) {
    ref("projects", c.projectId);
    ref("sources", c.sourceId);
    ref("people", c.createdBy);
    ref("people", c.approvedBy);
  }
  for (const o of state.offers) {
    if (o.supersedesOfferId) {
      const prior = state.offers.find(
        (item) => item.id === o.supersedesOfferId,
      );
      if (
        !prior ||
        prior.opportunityId !== o.opportunityId ||
        prior.version >= o.version
      )
        throw new Error("Invalid prior offer version");
    }
    if (o.proposalSource) {
      ref("organizations", o.proposalSource.organizationId);
      if (
        !state.proposals?.some(
          (item) => item.id === o.proposalSource!.proposalId,
        )
      )
        throw new Error("Missing source proposal");
      if (
        new Set(o.proposalSource.retainerIds).size !==
        o.proposalSource.retainerIds.length
      )
        throw new Error("Duplicate selected retainer");
    }
    ref("opportunities", o.opportunityId);
    ref("people", o.authorizedBy);
  }
  for (const i of state.invoices) {
    ref("projects", i.projectId);
    if (i.paidCents > i.amountCents)
      throw new Error("Invoice payments exceed its amount");
  }
  const paymentIds = new Set<string>();
  for (const payment of state.invoicePayments ?? []) {
    if (paymentIds.has(payment.id))
      throw new Error("Duplicate payment identity");
    paymentIds.add(payment.id);
    ref("invoices", payment.invoiceId);
    ref("people", payment.recordedBy);
  }
  const planKeys = new Set<string>();
  for (const plan of state.revenuePlans ?? []) {
    const key = `${plan.year}:${plan.currency}`;
    if (planKeys.has(key))
      throw new Error("Duplicate revenue plan year and currency");
    planKeys.add(key);
    ref("people", plan.updatedBy);
    validateRevenuePlanReferences(plan, state);
  }
  for (const e of state.events) {
    ref("projects", e.projectId);
    ref("people", e.organizerId);
    e.attendeeIds.forEach((id) => ref("people", id));
    if (Date.parse(e.end) <= Date.parse(e.start))
      throw new Error("Event end must follow start");
  }
  for (const a of state.activities) {
    ref("projects", a.projectId);
    ref("people", a.actorId);
  }
  for (const move of state.workRelocations ?? []) {
    ref("projects", move.fromProjectId);
    ref("projects", move.toProjectId);
    ref("people", move.actorId);
    for (const id of move.taskIds) ref("assignments", id);
    for (const id of move.timeEntryIds) {
      ref("timeEntries", id);
      const time = state.timeEntries.find((t) => t.id === id)!;
      if (
        (time.projectId !== move.fromProjectId &&
          !time.attributionHistory?.some(
            (h) => h.previous.projectId === move.fromProjectId,
          )) ||
        (time.assignmentId &&
          !move.taskIds.includes(time.assignmentId) &&
          !time.attributionHistory?.some(
            (h) =>
              h.previous.assignmentId !== null &&
              move.taskIds.includes(h.previous.assignmentId),
          ))
      )
        throw new Error("Relocation time history does not match its source");
    }
    for (const id of move.reviewIds) {
      ref("reviews", id);
      if (
        !move.taskIds.includes(
          state.reviews.find((r) => r.id === id)!.assignmentId,
        )
      )
        throw new Error("Relocation review history mismatch");
    }
  }
  for (const timer of state.timers) {
    ref("people", timer.personId);
    if (
      (!Number.isFinite(Date.parse(timer.startedAt)) ||
        !validTimezone(timer.timezone) ||
        timerAttributionIssue(state, timer)) &&
      (state.schemaVersion ?? 1) < TIMER_RECOVERY_SCHEMA_VERSION
    )
      throw new Error("Raw timer recovery requires studio schema version 15");
  }
  const permanentReferences = new Set(
      (state.workReferenceRegistry?.entries ?? []).map(
        (e) => `${e.kind}\u0000${e.id}\u0000${e.reference}`,
      ),
    ),
    coverageIds = new Set((state.workCoverage ?? []).map((c) => c.id));
  for (const time of [
    ...state.timeEntries,
    ...state.timers.filter((timer) => !timerAttributionIssue(state, timer)),
    ...(state.pendingTimeIntervals ?? [])
      .filter(
        (p) =>
          !p.reasonCode &&
          p.status !== "needs-correction" &&
          !(p.capture && p.status === "dismissed"),
      )
      .map((p) => p.timer),
  ]) {
    const attribution = time.attribution;
    if (!attribution) continue;
    if (
      attribution.projectId !== time.projectId ||
      attribution.assignmentId !== time.assignmentId ||
      attribution.deliverableId !== (time.deliverableId ?? null)
    )
      throw new Error(
        "Saved attribution does not match the captured work identities",
      );
    for (const value of [
      attribution,
      ...(time.attributionHistory ?? []).map((h) => h.previous),
    ]) {
      for (const [kind, id, reference] of [
        ["project", value.projectId, value.projectReference],
        ["task", value.assignmentId, value.taskReference],
        ["deliverable", value.deliverableId, value.deliverableReference],
      ] as const)
        if (
          reference &&
          !permanentReferences.has(`${kind}\u0000${id}\u0000${reference}`)
        )
          throw new Error(
            "Saved attribution has an invalid permanent reference",
          );
      for (const id of value.coverageIds)
        if (!coverageIds.has(id))
          throw new Error("Saved attribution has missing commercial coverage");
      for (const id of value.servicePeriodIds)
        if (
          !state.servicePeriods?.some(
            (p) =>
              p.id === id &&
              value.coverageIds.some((id) =>
                state.workCoverage?.some(
                  (c) =>
                    c.id === id &&
                    c.agreementId === p.agreementId &&
                    c.versionId === p.versionId,
                ),
              ),
          )
        )
          throw new Error("Saved attribution has an invalid service period");
    }
  }
  for (const entry of state.timeEntries) {
    const start = entry.intervalStart,
      end = entry.intervalEnd;
    if (
      Boolean(start) !== Boolean(end) ||
      (start &&
        end &&
        (!entry.intervalTimezone ||
          Date.parse(end) <= Date.parse(start) ||
          Math.abs(
            (Date.parse(end) - Date.parse(start)) / 3600000 - entry.hours,
          ) > 0.000001 ||
          localDateFormatter(entry.intervalTimezone).format(new Date(start)) !==
            entry.date))
    )
      throw new Error("Recorded interval does not match its date and duration");
    if (
      entry.durationBasis === "corrected" &&
      (!entry.originalInterval ||
        (!entry.intervalCorrections?.length &&
          !entry.legacyDurationCorrectionDetected))
    )
      throw new Error(
        "Corrected timer time must retain its original provenance",
      );
    for (const correction of entry.intervalCorrections ?? [])
      ref("people", correction.actorId);
  }
  const splitGroups = new Map<string, typeof state.timeEntries>();
  for (const entry of state.timeEntries)
    if (entry.splitGroupId)
      splitGroups.set(entry.splitGroupId, [
        ...(splitGroups.get(entry.splitGroupId) ?? []),
        entry,
      ]);
  for (const entries of splitGroups.values()) {
    const first = entries[0];
    if (
      entries.some(
        (e) =>
          e.personId !== first.personId ||
          e.projectId !== first.projectId ||
          e.assignmentId !== first.assignmentId,
      )
    )
      throw new Error(
        "Split time group has inconsistent ownership or attribution",
      );
    for (const entry of entries)
      if (
        entry.intervalStart &&
        entry.intervalEnd &&
        Math.abs(
          (Date.parse(entry.intervalEnd) - Date.parse(entry.intervalStart)) /
            3600000 -
            entry.hours,
        ) > 1e-6
      )
        throw new Error(
          "Split time duration does not match its captured interval",
        );
  }
  const pendingIds = new Set<string>(),
    capturedIds = new Set<string>();
  for (const interval of state.pendingTimeIntervals ?? []) {
    if (
      pendingIds.has(interval.id) ||
      capturedIds.has(interval.timer.id) ||
      state.timers.some((t) => t.id === interval.timer.id)
    )
      throw new Error("Duplicate captured timer interval");
    pendingIds.add(interval.id);
    capturedIds.add(interval.timer.id);
    ref("people", interval.timer.personId);
    ref("people", interval.capturedBy);
    ref("people", interval.resolvedBy);
    if (interval.capture?.actorId) ref("people", interval.capture.actorId);
    if (interval.workPublication) {
      ref("people", interval.workPublication.reviewedBy);
      for (const review of Object.values(
        interval.workPublication.fieldReviews ?? {},
      ))
        ref("people", review.reviewedBy);
    }
    if (
      interval.originalCapture &&
      (interval.originalCapture.timer.id !== interval.timer.id ||
        interval.originalCapture.timer.personId !== interval.timer.personId ||
        interval.originalCapture.timer.projectId !== interval.timer.projectId)
    )
      throw new Error("Capture correction changed time ownership");
    if (
      interval.originalTimer &&
      (
        [
          "id",
          "personId",
          "projectId",
          "assignmentId",
          "deliverableId",
          "startedAt",
          "timezone",
          "costRateCents",
        ] as const
      ).some(
        (key) =>
          interval.originalTimer![key] !==
          (interval.originalCapture?.timer ?? interval.timer)[key],
      )
    )
      throw new Error("Original timer evidence changed");
    if (
      interval.reasonCode &&
      (!interval.originalTimer ||
        !interval.capturedAt ||
        !interval.capturedBy ||
        interval.requestedEventAt === undefined ||
        Date.parse(interval.stoppedAt) > Date.parse(interval.capturedAt))
    )
      throw new Error(
        "Recovery capture requires original evidence and a server bounded cutoff",
      );
    if (
      interval.status === "needs-correction" &&
      !interval.capture &&
      !interval.reasonCode
    )
      throw new Error("Correction capture requires provenance");
    const start = Date.parse(interval.timer.startedAt),
      end = Date.parse(interval.stoppedAt),
      validBounds = Number.isFinite(start) && end > start,
      validSpan = validBounds && validTimezone(interval.timer.timezone);
    if (!interval.reasonCode && !interval.capture) {
      ref("projects", interval.timer.projectId);
      ref("assignments", interval.timer.assignmentId);
      ref("deliverables", interval.timer.deliverableId);
      if (timerAttributionIssue(state, interval.timer))
        throw new Error("Legacy captured attribution is invalid");
      if (!validSpan || end - start > 86400000 || !interval.portions.length)
        throw new Error("Invalid captured interval boundary");
    }
    if (
      interval.capture &&
      interval.status !== "needs-correction" &&
      interval.status !== "dismissed" &&
      (!validSpan || end - start > 86400000 || !interval.portions.length)
    )
      throw new Error("Invalid captured interval boundary");
    if (
      interval.portions.length &&
      (!validSpan ||
        Math.abs(
          interval.portions.reduce((n, p) => n + p.hours, 0) -
            (end - start) / 3600000,
        ) > 0.000001)
    )
      throw new Error("Captured duration is not conserved");
    let cursor = start;
    for (const segment of [...(interval.reviewedSegments ?? [])].sort(
      (a, b) => Date.parse(a.start) - Date.parse(b.start),
    )) {
      const a = Date.parse(segment.start),
        b = Date.parse(segment.end);
      if (
        !validBounds ||
        !validTimezone(interval.reviewedTimezone ?? interval.timer.timezone) ||
        a < start ||
        b > end ||
        a < cursor ||
        b <= a ||
        b - a > 86400000
      )
        throw new Error("Invalid reviewed worked interval");
      cursor = b;
    }
    if (interval.status === "posted") {
      if (!interval.entryIds.length)
        throw new Error("Posted capture needs daily entries");
      for (const id of interval.entryIds) ref("timeEntries", id);
      if (
        interval.reasonCode &&
        interval.reasonCode !== "locked-week" &&
        !interval.reviewedSegments?.length
      )
        throw new Error(
          "Recovery posting requires owner confirmed worked intervals",
        );
    } else if (interval.entryIds.length)
      throw new Error("Unposted capture contains ledger entries");
  }
  validateRelationshipState(state, (message) => {
    throw new Error(message);
  });
  validateCommercialReferences(state);
  validateWorkReferences(state);
  return state;
}

/** Additive, deterministic migration. Newer schemas are never downgraded or reset. */
export function migrateStudioState(raw: unknown): StudioState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Studio state must be an object");
  const state = structuredClone(raw) as StudioState;
  state.schemaVersion ??= LEGACY_SCHEMA_VERSION;
  if (
    !Number.isInteger(state.schemaVersion) ||
    state.schemaVersion! < 1 ||
    state.schemaVersion! > STUDIO_SCHEMA_VERSION
  )
    throw new Error(`Unsupported studio schema version ${state.schemaVersion}`);
  for (const timer of state.timers ?? []) {
    timer.startedAt ??= "";
    timer.timezone ??= "";
  }
  state.agreements ??= [];
  state.workCoverage ??= [];
  state.billingObligations ??= [];
  state.invoiceCoverage ??= [];
  state.servicePeriods ??= [];
  state.effortAllocations ??= [];
  state.pendingTimeIntervals ??= [];
  state.workRelocations ??= [];
  if (state.proposals === undefined) state.proposals = [];
  else if (!Array.isArray(state.proposals))
    throw new Error("Invalid proposals: expected an array");
  else
    state.proposals = state.proposals.map((rawProposal) => {
      const upgraded = upgradeLegacyProposal(rawProposal);
      if (upgraded !== rawProposal) {
        if (Object.hasOwn(rawProposal, "legacyMigrationOriginal"))
          throw new Error(
            "A legacy proposal already contains migration evidence",
          );
        return {
          ...(upgraded as object),
          legacyMigrationOriginal: {
            version: 1,
            original: structuredClone(rawProposal),
          },
        };
      }
      return upgraded;
    }) as StudioState["proposals"];
  state.governmentBids ??= [];
  state.contractorOnboarding ??= [];
  state.contractorAccessFollowUps ??= [];
  state.timeOff ??= [];
  state.officeHours ??= emptyOfficeHours();
  state.mixtapeContributors ??= [];
  state.mixtapeReleases ??= [];
  state.mixtapeSettings ??= defaultMixtapeSettings();
  if (Array.isArray(state.organizations)) migrateCrmContacts(state);
  for (const entry of state.timeEntries ?? []) {
    if (
      entry.intervalStart &&
      entry.intervalEnd &&
      entry.intervalTimezone &&
      validTimezone(entry.intervalTimezone)
    ) {
      const elapsed =
          (Date.parse(entry.intervalEnd) - Date.parse(entry.intervalStart)) /
          3600000,
        recordedDate = localDateFormatter(entry.intervalTimezone).format(
          new Date(entry.intervalStart),
        );
      if (
        Math.abs(elapsed - entry.hours) > 0.000001 ||
        recordedDate !== entry.date
      ) {
        const previous = {
          start: entry.intervalStart,
          end: entry.intervalEnd,
          timezone: entry.intervalTimezone,
          date: recordedDate,
          hours: elapsed,
        };
        entry.originalInterval ??= previous;
        entry.legacyDurationCorrectionDetected = true;
        entry.durationBasis = "corrected";
        delete entry.intervalStart;
        delete entry.intervalEnd;
        delete entry.intervalTimezone;
      }
    }
  }
  promoteStudioSchema(state);
  state.proposals ??= [];
  state.invoicePayments ??= [];
  if (Array.isArray(state.people))
    for (const person of state.people) person.active ??= true;
  initializeWorkReferences(state);
  for (const time of [...state.timeEntries, ...state.timers])
    time.attribution ??= captureAttribution(
      state,
      time,
      null,
      null,
      "legacy-derived",
    );
  restoreUnstaffedProposalHours(state);
  reconcileStrandedContractorTime(state);
  promoteStudioSchema(state);
  const validated = validateStudioState(state),
    evidence = assertMigrationPreservesInput(raw, validated);
  if (evidence.length) {
    const archive = (validated.migrationArchive ??= {
      version: 1,
      entries: [],
    });
    archive.entries.push(...evidence);
    return validateStudioState(validated);
  }
  return validated;
}
