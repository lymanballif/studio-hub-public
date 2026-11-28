import { z } from "zod";
const object = <S extends z.ZodRawShape>(shape: S) => z.object(shape).strict();
const id = z.string().trim().min(1).max(200),
  short = z.string().trim().min(1).max(200),
  revision = z.number().int().positive(),
  recordsRevision = z.number().int().min(0);
const kind = z.enum(["contact", "organization"]),
  hash = z.string().regex(/^[a-f0-9]{64}$/),
  instant = z.string().datetime({ offset: true });
const mapping = object({
  name: short,
  email: short.optional(),
  phoneNumber: short.optional(),
  website: short.optional(),
  industry: short.optional(),
  notes: short.optional(),
  organizationId: short.optional(),
});
const values = object({
  name: z.string().max(12000).optional(),
  email: z.string().max(12000).optional(),
  phoneNumber: z.string().max(12000).optional(),
  website: z.string().max(12000).optional(),
  industry: z.string().max(12000).optional(),
  notes: z.string().max(12000).optional(),
  organizationId: z.string().max(12000).optional(),
});
const row = object({
  row: z.number().int().min(2).max(501),
  values,
  matchIds: z.array(id).max(1000),
  errors: z.array(z.string().max(1000)).max(20),
  recordId: id.nullable(),
});
export const crmRecordsStateSchema = object({
  version: z.literal(1),
  revision: recordsRevision,
  imports: z
    .array(
      object({
        id,
        revision,
        kind,
        label: short,
        fingerprint: hash,
        previewHash: hash,
        status: z.enum(["Preview", "Committed", "Cancelled"]),
        mapping,
        rows: z.array(row).max(500),
        createdAt: instant,
        updatedAt: instant,
        recordedBy: id,
        committedAt: instant.nullable(),
      }),
    )
    .max(100),
  aliases: z
    .array(
      object({
        id,
        revision,
        kind,
        canonicalId: id,
        duplicateId: id,
        status: z.enum(["Active", "Undone"]),
        reason: z.string().trim().min(1).max(2000),
        affectedHash: hash,
        createdAt: instant,
        recordedBy: id,
        undoneAt: instant.nullable(),
        undoneBy: id.nullable(),
      }),
    )
    .max(2000),
});
const expected = { expectedRecordsRevision: recordsRevision },
  batch = { ...expected, id, expectedBatchRevision: revision };
const merge = { ...expected, kind, canonicalId: id, duplicateId: id };
export const crmRecordsSchemas = {
  "crm.records.import.preview": object({
    ...expected,
    kind,
    label: short,
    csv: z.string().min(1).max(512000),
    mapping,
  }),
  "crm.records.import.commit": object({
    ...batch,
    previewHash: hash,
    createRows: z
      .array(z.number().int().min(2).max(501))
      .min(1)
      .max(500)
      .refine(
        (rows) => new Set(rows).size === rows.length,
        "Select each CSV row once",
      ),
  }),
  "crm.records.import.cancel": object(batch),
  "crm.records.alias.preview": object(merge),
  "crm.records.alias.merge": object({
    ...merge,
    previewHash: hash,
    canonicalRevision: revision,
    duplicateRevision: revision,
    reason: z.string().trim().min(1).max(2000),
  }),
  "crm.records.alias.undo.preview": object({
    ...expected,
    id,
    expectedAliasRevision: revision,
  }),
  "crm.records.alias.undo": object({
    ...expected,
    id,
    expectedAliasRevision: revision,
    previewHash: hash,
  }),
};
const ref = "REPLACE_WITH_RECORD_ID",
  previewHash = "0".repeat(64);
const examples: Record<
  keyof typeof crmRecordsSchemas,
  Record<string, unknown>
> = {
  "crm.records.import.preview": {
    expectedRecordsRevision: 0,
    kind: "contact",
    label: "Reviewed contact import",
    csv: "Name,Email\nAvery Example,avery@example.test",
    mapping: { name: "Name", email: "Email" },
  },
  "crm.records.import.commit": {
    expectedRecordsRevision: 1,
    id: ref,
    expectedBatchRevision: 1,
    previewHash,
    createRows: [2],
  },
  "crm.records.import.cancel": {
    expectedRecordsRevision: 1,
    id: ref,
    expectedBatchRevision: 1,
  },
  "crm.records.alias.preview": {
    expectedRecordsRevision: 0,
    kind: "contact",
    canonicalId: ref,
    duplicateId: "REPLACE_WITH_DUPLICATE_ID",
  },
  "crm.records.alias.merge": {
    expectedRecordsRevision: 0,
    kind: "contact",
    canonicalId: ref,
    duplicateId: "REPLACE_WITH_DUPLICATE_ID",
    canonicalRevision: 1,
    duplicateRevision: 1,
    previewHash,
    reason: "Reviewed as the same person",
  },
  "crm.records.alias.undo.preview": {
    expectedRecordsRevision: 1,
    id: ref,
    expectedAliasRevision: 1,
  },
  "crm.records.alias.undo": {
    expectedRecordsRevision: 1,
    id: ref,
    expectedAliasRevision: 1,
    previewHash,
  },
};
const descriptions: Record<keyof typeof crmRecordsSchemas, string> = {
  "crm.records.import.preview":
    "Map a CSV into a duplicate-checked CRM import preview",
  "crm.records.import.commit":
    "Create explicitly selected clean rows from a current import preview",
  "crm.records.import.cancel": "Cancel a pending CRM import preview",
  "crm.records.alias.preview":
    "Review duplicate identity conflicts and retained record history",
  "crm.records.alias.merge":
    "Group a reviewed duplicate under a canonical directory identity",
  "crm.records.alias.undo.preview":
    "Review current retained history before undoing duplicate grouping",
  "crm.records.alias.undo":
    "Undo duplicate grouping after reviewing current retained history",
};
export const recordsCommandDefinitions = Object.fromEntries(
  Object.entries(crmRecordsSchemas).map(([action, schema]) => [
    action,
    {
      schema,
      description: descriptions[action as keyof typeof crmRecordsSchemas],
      example: examples[action as keyof typeof crmRecordsSchemas],
      notes: [
        "Active financial Partner only. Requires current workspace and CRM records revisions. Imports never overwrite matched records. Duplicate grouping retains original identities, fields, affiliations and immutable commercial history; the directory resolves their canonical identity. Undo requires an unchanged current review hash and preserves later edits.",
      ],
      agentAllowed: true,
    },
  ]),
) as {
  [K in keyof typeof crmRecordsSchemas]: {
    schema: (typeof crmRecordsSchemas)[K];
    description: string;
    example: Record<string, unknown>;
    notes: string[];
    agentAllowed: boolean;
  };
};
