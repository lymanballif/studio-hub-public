import { canAccessFinance } from "../shared/permissions.js";
import { z } from "zod";
import { friendlyMessage } from "./validation-messages.js";
import type { Person, RevenuePlan, StudioState } from "../shared/types.js";

type Fail = (message: string, status?: number) => never;
export const REVENUE_PLAN_SCHEMA_VERSION = 2;
const ident = z.string().trim().min(1).max(200);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date",
  );
const fields = {
  year: z.number().int().min(2000).max(2100),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Use an uppercase three-letter currency"),
  goalCents: z.number().int().min(0).max(100_000_000_000).nullable(),
  projectBilling: z
    .array(z.object({ projectId: ident, date: day }).strict())
    .max(1000),
  opportunityBilling: z
    .array(z.object({ opportunityId: ident, date: day }).strict())
    .max(1000),
};
type PlanInput = z.infer<z.ZodObject<typeof fields>>;
function validateSchedule(plan: PlanInput, context: z.RefinementCtx) {
  if (plan.projectBilling.length + plan.opportunityBilling.length > 1000)
    context.addIssue({
      code: "custom",
      message: "A plan can contain at most 1,000 billing references",
    });
  for (const [collection, idKey] of [
    ["projectBilling", "projectId"],
    ["opportunityBilling", "opportunityId"],
  ] as const) {
    const seen = new Set<string>();
    plan[collection].forEach((item, index) => {
      const key = "projectId" in item ? item.projectId : item.opportunityId;
      if (seen.has(key))
        context.addIssue({
          code: "custom",
          path: [collection, index, idKey],
          message: "A record can appear only once in this plan",
        });
      seen.add(key);
      if (item.date.slice(0, 4) !== String(plan.year))
        context.addIssue({
          code: "custom",
          path: [collection, index, "date"],
          message: "Billing date must be within the selected year",
        });
    });
  }
}
export const revenuePlanInputSchema = z
  .object(fields)
  .strict()
  .superRefine(validateSchedule);
export const revenuePlanSchema = z
  .object({
    ...fields,
    updatedAt: z.string().datetime({ offset: true }),
    updatedBy: ident,
  })
  .strict()
  .superRefine(validateSchedule);

export function authorizeRevenuePlan(actor: Person, fail: Fail) {
  if (!canAccessFinance(actor))
    fail(
      "Revenue planning requires an active internal Partner with financial access.",
      403,
    );
}

/** Shared by new writes and recovery validation; lifecycle changes retain history. */
export function validateRevenuePlanReferences(
  plan: PlanInput,
  state: StudioState,
  fail: Fail = (message) => {
    throw new Error(message);
  },
) {
  for (const entry of plan.projectBilling) {
    const project = state.projects.find((item) => item.id === entry.projectId);
    if (!project) fail("Revenue plan project not found.", 404);
    if (project.currency !== plan.currency)
      fail("Revenue plan projects must use the selected currency.");
  }
  for (const entry of plan.opportunityBilling) {
    const opportunity = state.opportunities.find(
      (item) => item.id === entry.opportunityId,
    );
    if (!opportunity) fail("Revenue plan opportunity not found.", 404);
    if (opportunity.currency !== plan.currency)
      fail("Revenue plan opportunities must use the selected currency.");
  }
}

export function saveRevenuePlan(
  state: StudioState,
  actor: Person,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  authorizeRevenuePlan(actor, fail);
  const parsed = revenuePlanInputSchema.safeParse(raw);
  if (!parsed.success) fail(friendlyMessage(parsed.error.issues));
  const input = parsed.data;
  validateRevenuePlanReferences(input, state, fail);
  const plan: RevenuePlan = {
    ...input,
    updatedAt: now.toISOString(),
    updatedBy: actor.id,
  };
  // Older readers do not redact this private field. Raise the version in the
  // same transaction as its first save so an old server refuses this database.
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    REVENUE_PLAN_SCHEMA_VERSION,
  );
  const plans = (state.revenuePlans ??= []);
  const index = plans.findIndex(
    (item) => item.year === plan.year && item.currency === plan.currency,
  );
  if (index < 0) plans.push(plan);
  else plans[index] = plan;
  return {
    result: { year: plan.year, currency: plan.currency },
    projectId: null,
    text: `Saved ${plan.year} ${plan.currency} revenue plan`,
    audience: "finance" as const,
  };
}
