import { z } from "zod";
import {
  INTERACTION_KINDS,
  LOSS_REASONS,
  OPPORTUNITY_STAGES,
} from "../shared/relationships.js";
import { RELATIONSHIP_TYPES } from "../shared/crm.js";
export const STRATEGIC_RELATIONSHIPS_SCHEMA_VERSION = 14;
export const INTERACTION_LIMIT = 20000;
const id = z.string().trim().min(1).max(200);
export const relationshipDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) =>
      Number.isFinite(Date.parse(d)) &&
      new Date(d).toISOString().slice(0, 10) === d,
    "Use a valid calendar date",
  );
const revision = z.number().int().positive();
export const relationshipSettingsSchema = z
  .object({
    revision,
    highDays: z.number().int().min(1).max(3650),
    mediumDays: z.number().int().min(1).max(3650),
    coldDays: z.number().int().min(1).max(3650),
  })
  .strict();
export const relationshipCompanyFields = {
  relationshipTypes: z
    .array(z.enum(RELATIONSHIP_TYPES))
    .max(RELATIONSHIP_TYPES.length)
    .refine(
      (types) => new Set(types).size === types.length,
      "Choose each relationship type once",
    )
    .optional(),
  relationshipOwnerId: id.nullable().optional(),
  nextFollowUpOn: relationshipDay.nullable().optional(),
  nextFollowUp: z.string().max(12000).optional(),
  relationshipNotes: z.string().max(12000).optional(),
};
const fields = {
  kind: z.enum(INTERACTION_KINDS),
  occurredOn: relationshipDay,
  organizationId: id.nullable(),
  contactIds: z
    .array(id)
    .max(200)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Choose each contact once",
    ),
  opportunityId: id.nullable(),
  projectId: id.nullable(),
  summary: z.string().trim().min(1).max(12000),
  audience: z.enum(["studio", "project", "finance"]),
};
export const interactionRecordSchema = z
  .object({ id, ...fields, authorId: id, revision })
  .strict();
const followUp = z
  .object({
    expectedOrganizationRevision: revision,
    nextFollowUpOn: relationshipDay.nullable(),
    nextFollowUp: z.string().max(12000),
  })
  .strict();
const contactFollowUp = followUp
  .omit({ expectedOrganizationRevision: true })
  .extend({ contactId: id, expectedContactRevision: revision });
export const interactionLogSchema = z
  .object({
    ...fields,
    organizationId: fields.organizationId.default(null),
    contactIds: fields.contactIds.default([]),
    opportunityId: fields.opportunityId.default(null),
    projectId: fields.projectId.default(null),
    audience: fields.audience.default("studio"),
    followUp: followUp.optional(),
    contactFollowUp: contactFollowUp.optional(),
  })
  .strict()
  .refine(
    (p) => !(p.followUp && p.contactFollowUp),
    "Choose one follow-up target per touch",
  );
export const interactionUpdateSchema = z
  .object({
    id,
    expectedInteractionRevision: revision,
    organizationId: fields.organizationId.optional(),
    kind: fields.kind.optional(),
    occurredOn: fields.occurredOn.optional(),
    contactIds: fields.contactIds.optional(),
    opportunityId: fields.opportunityId.optional(),
    projectId: fields.projectId.optional(),
    summary: fields.summary.optional(),
    audience: fields.audience.optional(),
  })
  .strict()
  .refine((p) => Object.keys(p).length > 2, "Provide a field to update");
export const interactionRemoveSchema = z
  .object({ id, expectedInteractionRevision: revision })
  .strict();
export const relationshipSettingsInput = relationshipSettingsSchema
  .omit({ revision: true })
  .extend({ expectedSettingsRevision: revision });
export const lossFields = {
  closeReason: z.enum(LOSS_REASONS).nullable().optional(),
  closeNote: z.string().max(12000).optional(),
};
export const opportunityMoveSchema = z
  .object({
    id,
    expectedOpportunityRevision: revision,
    stage: z.enum(OPPORTUNITY_STAGES),
    beforeId: id.nullable().optional(),
    afterId: id.nullable().optional(),
  })
  .strict();
