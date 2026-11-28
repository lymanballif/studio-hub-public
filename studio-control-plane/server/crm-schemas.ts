import { z } from "zod";
import { COMPANY_STATUSES } from "../shared/crm.js";
import { relationshipCompanyFields } from "./relationship-schemas.js";
import { clientTagShape } from "./client-segmentation.js";

const id = z.string().trim().min(1).max(200);
const label = z.string().trim().max(200);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid date",
  );
const emails = z
  .array(
    z
      .string()
      .trim()
      .email()
      .max(320)
      .transform((value) => value.toLowerCase()),
  )
  .max(20)
  .refine(
    (values) => new Set(values).size === values.length,
    "Record each email once",
  );
export const companyStatusSchema = z.enum(COMPANY_STATUSES).nullable();
const affiliationShape = {
  organizationId: id,
  title: label.default(""),
  emails: emails.default([]),
  status: z.enum(["Current", "Past"]).default("Current"),
  startedOn: date.nullable().default(null),
  endedOn: date.nullable().default(null),
};
export const affiliationRecordSchema = z
  .object({ id, ...affiliationShape, title: z.string().max(12000) })
  .strict();
const relationshipFields = {
  ...relationshipCompanyFields,
  priority: clientTagShape.priority,
  relationshipStatus: companyStatusSchema.optional(),
};
export const contactRecordSchema = z
  .object({
    id,
    ...relationshipFields,
    name: z.string().max(12000),
    emails,
    phoneNumber: z.string().trim().max(100),
    notes: z.string().max(12000),
    affiliations: z.array(affiliationRecordSchema).max(200),
    revision: z.number().int().positive(),
  })
  .strict();
const fields = {
  ...relationshipFields,
  name: label.min(1),
  emails: emails.default([]),
  phoneNumber: z.string().trim().max(100).default(""),
  notes: z.string().max(12000).default(""),
};
export const contactCreateSchema = z
  .object({
    ...fields,
    affiliation: z.object(affiliationShape).strict().optional(),
    primary: z.boolean().default(false),
    shareWithStudio: z.boolean().default(false),
  })
  .strict();
export const contactUpdateSchema = z
  .object({
    id,
    expectedContactRevision: z.number().int().positive(),
    shareWithStudio: z.boolean().optional(),
    name: fields.name.optional(),
    emails: emails.optional(),
    phoneNumber: fields.phoneNumber.removeDefault().optional(),
    notes: fields.notes.removeDefault().optional(),
    ...relationshipFields,
  })
  .strict()
  .refine(
    (value) =>
      Object.keys(value).some(
        (key) => !["id", "expectedContactRevision"].includes(key),
      ),
    "Provide a field to update",
  );
export const contactAffiliationAddSchema = z
  .object({
    id,
    expectedContactRevision: z.number().int().positive(),
    ...affiliationShape,
    primary: z.boolean().default(false),
    shareWithStudio: z.boolean().default(false),
  })
  .strict();
export const contactAffiliationUpdateSchema = z
  .object({
    id,
    expectedContactRevision: z.number().int().positive(),
    affiliationId: id,
    shareWithStudio: z.boolean().optional(),
    title: label.optional(),
    emails: emails.optional(),
    status: z.enum(["Current", "Past"]).optional(),
    startedOn: date.nullable().optional(),
    endedOn: date.nullable().optional(),
    primary: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      Object.keys(value).some(
        (key) =>
          !["id", "expectedContactRevision", "affiliationId"].includes(key),
      ),
    "Provide a connection field to update",
  );
