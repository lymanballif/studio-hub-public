import { z } from "zod";

export const PROPOSAL_WON_SCHEMA_VERSION = 17;
const id = z.string().trim().min(1).max(200),
  text = z.string().trim().min(1).max(8000);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Use a valid calendar date",
  )
  .refine(
    (v) => v >= "2000-01-01" && v <= "2100-12-31",
    "Use a date between 2000 and 2100",
  );
const money = z.number().int().min(0).max(100000000000);
const handoff = {
  creativeOwnerId: id,
  deliveryOwnerId: id,
  agreedDate: date.nullable(),
  kickoffEstimatedHours: z.number().positive().max(10000),
  kickoffDueDate: date.nullable(),
  expectedBillingDate: date.nullable(),
};
const approved = { evidence: text, ...handoff };
export const proposalWinSchema = z
  .object({
    id,
    expectedProposalRevision: z.number().int().positive(),
    opportunityId: id.nullable(),
    expectedOpportunityRevision: z.number().int().positive().optional(),
    importProposalPlan: z.boolean().optional(),
    importProposalStaffing: z.boolean().optional(),
    selection: z.object({ kind: z.enum(["package", "retainer"]), id }).strict(),
    scope: text.max(7000).optional(),
    // Deliverables for selected phases the proposal left blank, saved to the proposal with the win.
    phaseDeliverables: z
      .array(
        z
          .object({
            phaseId: id,
            deliverables: z.string().trim().min(1).max(12000),
          })
          .strict(),
      )
      .max(100)
      .optional(),
    feeCents: money,
    months: z.number().int().min(1).max(120).optional(),
    ...approved,
  })
  .strict();
export const opportunityWinSchema = z.discriminatedUnion("source", [
  z
    .object({
      id,
      expectedOpportunityRevision: z.number().int().positive(),
      source: z.literal("offer"),
      offerId: id,
      ...approved,
    })
    .strict(),
  z
    .object({
      id,
      expectedOpportunityRevision: z.number().int().positive(),
      source: z.literal("manual"),
      title: id,
      scope: text.max(7000),
      feeCents: money,
      ...approved,
    })
    .strict(),
]);

export const projectProposalPlanSchema = z
  .object({
    proposalId: id,
    proposalRevision: z.number().int().positive(),
    selection: z.object({ kind: z.enum(["package", "retainer"]), id }).strict(),
    scopeHash: z.string().regex(/^[a-f0-9]{64}$/),
    phases: z
      .array(
        z
          .object({
            sourcePhaseId: id.nullable(),
            name: id,
            deliverableId: id,
            weeks: z.number().int().min(1).max(104).nullable(),
            offsetWeeks: z.number().int().min(-104).max(104),
            revisions: z.number().int().min(0).max(100).nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(32),
  })
  .strict();
