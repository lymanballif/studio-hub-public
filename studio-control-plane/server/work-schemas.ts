import { timeExtensionShape } from "./time-feature-schemas.js";
import { z } from "zod";
const id = z.string().min(1).max(200),
  text = z.string().max(12000),
  short = z.string().min(1).max(200),
  instant = z.string().datetime({ offset: true }),
  day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  money = z.number().int().min(0).max(100000000000),
  hours = z.number().finite().min(0).max(10000),
  currency = z.string().regex(/^[A-Z]{3}$/),
  nullable = id.nullable();
export const retainerTermsSchema = z
  .object({
    basis: z.enum(["hours", "capacity", "outputs", "combination"]),
    timezone: short.refine((v) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }),
    allowanceHours: hours.nullable(),
    qualifyingWork: text,
    rollover: text,
    expiry: text,
    overage: text,
    renewal: text,
    termination: text,
    feeCents: money.nullable(),
    currency,
  })
  .strict();
export const agreementVersionInput = z
  .object({
    feeCents: money.nullable().optional(),
    currency: currency.optional(),
    scope: text,
    terms: text,
    effectiveFrom: day.nullable(),
    effectiveTo: day.nullable(),
    evidence: text,
    sourceOfferId: nullable,
    predecessorId: nullable,
    retainer: retainerTermsSchema.nullable(),
    status: z.enum(["draft", "approved"]),
  })
  .strict();
export const agreementSchema = z
  .object({
    id,
    reference: short.optional(),
    clientId: id,
    title: short,
    type: z.enum(["project", "retainer"]),
    versions: z
      .array(
        agreementVersionInput
          .extend({
            amendment: z
              .object({
                id,
                sequence: z.number().int().positive(),
                reason: short,
              })
              .strict()
              .optional(),
            id,
            version: z.number().int().positive(),
            recordedBy: id,
            recordedAt: instant,
          })
          .strict(),
      )
      .min(1),
  })
  .strict();
export const coverageInput = z
  .object({
    agreementId: id,
    versionId: id,
    projectId: id,
    deliverableId: nullable,
    taskId: nullable,
    status: z.enum(["pending", "confirmed", "superseded", "unresolved"]),
    originId: nullable,
  })
  .strict();
export const coverageSchema = coverageInput
  .extend({ id, recordedBy: id, recordedAt: instant })
  .strict();
export const obligationInput = z
  .object({
    agreementId: id,
    versionId: id,
    projectId: nullable,
    servicePeriodId: nullable,
    title: short,
    amountCents: money.nullable(),
    currency,
    dueDate: day.nullable(),
  })
  .strict();
export const obligationSchema = obligationInput.extend({ id }).strict();
export const invoiceCoverageInput = z
  .object({
    invoiceId: id,
    obligationId: nullable,
    agreementId: id,
    versionId: id,
    projectId: id,
    taskId: nullable,
    amountCents: money.nullable(),
    sourceLine: z.string().max(200),
    evidence: short,
  })
  .strict();
export const invoiceCoverageSchema = invoiceCoverageInput
  .extend({ id })
  .strict();
export const servicePeriodInput = z
  .object({
    agreementId: id,
    versionId: id,
    label: short,
    start: instant,
    end: instant,
    planningOpen: z.boolean(),
    allowanceHours: hours.nullable(),
    carryoverHours: hours.nullable(),
    carryoverEvidence: text,
    authorizedExcessHours: hours,
    authorizationEvidence: text,
  })
  .strict();
export const servicePeriodSchema = servicePeriodInput.extend({ id }).strict();
export const effortAllocationSchema = z
  .object({
    status: z.enum(["active", "superseded"]).optional(),
    needsReview: z.boolean().optional(),
    id,
    taskId: id,
    periodId: id,
    hours,
    recordedBy: id,
    recordedAt: instant,
    remainingAtReview: hours,
  })
  .strict();
export const attributionSchema = z
  .object({
    basis: z.enum(["recorded", "legacy-derived", "correction"]),
    actorId: nullable,
    recordedAt: instant.nullable(),
    projectId: nullable,
    assignmentId: nullable,
    deliverableId: nullable,
    projectReference: nullable,
    taskReference: nullable,
    deliverableReference: nullable,
    projectName: short.optional(),
    taskTitle: short.optional(),
    deliverableTitle: short.optional(),
    clientName: short.optional(),
    clientCode: short.optional(),
    coverageIds: z.array(id),
    servicePeriodIds: z.array(id),
  })
  .strict();
export const relocationSchema = z
  .object({
    id,
    kind: z.enum(["task", "deliverable"]),
    recordId: id,
    taskIds: z.array(id),
    fromProjectId: id,
    toProjectId: id,
    fromDeliverableIds: z.array(id),
    toDeliverableId: nullable,
    timeEntryIds: z.array(id),
    reviewIds: z.array(id),
    coverageIds: z.array(id),
    invoiceCoverageIds: z.array(id).optional(),
    actorId: id,
    recordedAt: instant,
    reason: short,
  })
  .strict();
export const timeDisplaySchema = z
  .object({
    projectName: short,
    taskTitle: short.optional(),
    capturedAt: instant.nullable(),
  })
  .strict();
export const capturedTimerSchema = z
  .object({
    ...timeExtensionShape,
    displaySnapshot: timeDisplaySchema.optional(),
    id,
    personId: id,
    projectId: nullable,
    assignmentId: nullable,
    phase: short.nullable().optional(),
    deliverableId: nullable.optional(),
    note: text,
    billable: z.boolean(),
    startedAt: z.string().max(200),
    timezone: z.string().max(200),
    costRateCents: money.nullable().optional(),
    attribution: attributionSchema.optional(),
    attributionHistory: z
      .array(
        z
          .object({
            previous: attributionSchema,
            reason: short,
            actorId: id,
            recordedAt: instant,
          })
          .strict(),
      )
      .optional(),
  })
  .passthrough();
const capturedFieldReview = z
  .object({ reviewedBy: id, reviewedAt: instant })
  .strict();
const capturedWorkPublication = z
  .object({
    fields: z
      .object({ note: text.optional(), phase: text.optional() })
      .strict(),
    reviewedBy: id,
    reviewedAt: instant,
    workflowFields: z.array(z.enum(["note", "phase"])).optional(),
    fieldReviews: z
      .object({
        note: capturedFieldReview.optional(),
        phase: capturedFieldReview.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const pendingIntervalSchema = z
  .object({
    id,
    capture: z
      .object({
        kind: z.enum(["access-removal", "legacy-access"]),
        actorId: nullable,
        observedAt: instant.nullable(),
        cutoffKnown: z.boolean(),
        issue: text.optional(),
      })
      .strict()
      .optional(),
    originalCapture: z
      .object({ timer: capturedTimerSchema, stoppedAt: instant })
      .strict()
      .optional(),
    corrections: z
      .array(
        z
          .object({
            timer: capturedTimerSchema,
            stoppedAt: instant,
            actorId: id,
            recordedAt: instant,
            reason: short,
          })
          .strict(),
      )
      .max(1000)
      .optional(),
    workPublication: capturedWorkPublication.optional(),
    reviewedTimezone: short
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: value });
          return true;
        } catch {
          return false;
        }
      })
      .optional(),
    timer: capturedTimerSchema,
    originalTimer: capturedTimerSchema.optional(),
    reasonCode: z
      .enum([
        "locked-week",
        "long-running",
        "invalid-clock",
        "day-cap",
        "access-removed",
        "invalid-attribution",
        "manager-recovery",
        "offboarding",
      ])
      .optional(),
    requestedEventAt: z.string().max(200).optional(),
    capturedAt: instant.optional(),
    capturedBy: id.optional(),
    reviewedSegments: z
      .array(
        z
          .object({
            start: instant,
            end: instant,
            projectId: nullable.optional(),
            assignmentId: nullable.optional(),
            note: text.optional(),
            billable: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .optional(),
    stoppedAt: instant,
    portions: z.array(
      z.object({ date: day, hours: z.number().finite().positive() }).strict(),
    ),
    reason: text.min(1),
    status: z.enum(["needs-review", "needs-correction", "posted", "dismissed"]),
    entryIds: z.array(id),
    resolvedBy: id.optional(),
    resolvedAt: instant.optional(),
    resolutionReason: short.optional(),
  })
  .strict();
