import { z } from "zod";
import {
  PAYMENT_TERMS_SCHEMA_VERSION,
  paymentTermsSchema,
} from "./payment-terms.js";
import { randomUUID } from "node:crypto";
import { canAccessFinance } from "../shared/permissions.js";
import type { Person, StudioState } from "../shared/types.js";
import { saveRevenuePlan } from "./revenue-plan.js";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date",
  );
const base = {
  id: z.string().trim().min(1).max(200),
  expectedProjectRevision: z.number().int().positive(),
  feeCents: z.number().int().min(0).max(100_000_000_000).optional(),
  evidence: z.string().max(12000).optional(),
};
export const projectFinancialInputSchema = z.union([
  z
    .object({
      ...base,
      year: z.number().int().min(2000).max(2100),
      billingDate: day.nullable(),
    })
    .strict(),
  z.object({ ...base, paymentTerms: paymentTermsSchema.nullable() }).strict(),
]);
type Input = z.infer<typeof projectFinancialInputSchema>;
type Fail = (message: string, status?: number) => never;

/** Add missing facts to existing work without changing an established agreement. */
export function saveProjectFinancials(
  state: StudioState,
  actor: Person,
  input: Input,
  now: Date,
  fail: Fail,
) {
  if (!canAccessFinance(actor))
    fail(
      "Client finances require an active internal Partner with financial access.",
      403,
    );
  const project =
    state.projects.find((row) => row.id === input.id) ??
    fail("Project not found.", 404);
  if (project.revision !== input.expectedProjectRevision)
    fail(
      "This project changed. Reopen its financial details and review the current values.",
      409,
    );
  if ("billingDate" in input) {
    if (project.paymentTerms)
      fail(
        "Edit this project’s payment terms instead of replacing them with a single billing date.",
        409,
      );
    if (
      input.billingDate &&
      input.billingDate.slice(0, 4) !== String(input.year)
    )
      fail("Billing date must be within the selected year.");
  } else {
    if (!input.evidence?.trim())
      fail("Include the agreement reference supporting these payment terms.");
    const fee = input.feeCents ?? project.feeCents;
    if (
      input.paymentTerms?.kind === "Installments" &&
      fee != null &&
      input.paymentTerms.installments.reduce(
        (sum, row) => sum + row.amountCents,
        0,
      ) > fee
    )
      fail("The installment total cannot exceed the agreed project fee.");
  }
  if (input.feeCents !== undefined) {
    if (
      project.offerId ||
      project.feeCents != null ||
      project.baselineFeeCents != null ||
      state.changes.some(
        (row) =>
          row.projectId === project.id &&
          row.status === "Approved" &&
          row.feeCents,
      )
    )
      fail(
        "The agreed fee is already established. Record an authorized scope change instead.",
        409,
      );
    if (!input.evidence?.trim())
      fail("Include the agreement reference supporting this fee.");
  }
  if ("year" in input) {
    const plan = state.revenuePlans?.find(
      (row) => row.year === input.year && row.currency === project.currency,
    );
    const projectBilling = (plan?.projectBilling ?? []).filter(
      (row) => row.projectId !== project.id,
    );
    if (input.billingDate)
      projectBilling.push({ projectId: project.id, date: input.billingDate });
    // Validate and save before touching the fee, including the plan-size limit.
    saveRevenuePlan(
      state,
      actor,
      {
        year: input.year,
        currency: project.currency,
        goalCents: plan?.goalCents ?? null,
        projectBilling,
        opportunityBilling: plan?.opportunityBilling ?? [],
      },
      now,
      fail,
    );
  } else {
    if (input.paymentTerms)
      project.paymentTerms = structuredClone(input.paymentTerms);
    else delete project.paymentTerms;
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      PAYMENT_TERMS_SCHEMA_VERSION,
    );
    // A project has one authoritative schedule. Preserve other projects and goals.
    for (const plan of state.revenuePlans ?? [])
      if (plan.projectBilling.some((row) => row.projectId === project.id)) {
        plan.projectBilling = plan.projectBilling.filter(
          (row) => row.projectId !== project.id,
        );
        plan.updatedAt = now.toISOString();
        plan.updatedBy = actor.id;
      }
    const sourceId = randomUUID();
    state.sources.push({
      id: sourceId,
      projectId: project.id,
      title: "Recorded payment terms",
      kind: "Note",
      provider: "Manual",
      externalId: sourceId,
      content: input.evidence!.trim(),
      url: "",
      author: actor.name,
      occurredAt: now.toISOString(),
      capturedAt: now.toISOString(),
      audience: "finance",
      version: 1,
      availability: "Readable",
    });
  }
  if (input.feeCents !== undefined) {
    project.feeCents = input.feeCents;
    project.baselineFeeCents = input.feeCents;
    const sourceId = randomUUID();
    state.sources.push({
      id: sourceId,
      projectId: project.id,
      title: "Recorded agreed fee",
      kind: "Note",
      provider: "Manual",
      externalId: sourceId,
      content: input.evidence!.trim(),
      url: "",
      author: actor.name,
      occurredAt: now.toISOString(),
      capturedAt: now.toISOString(),
      audience: "finance",
      version: 1,
      availability: "Readable",
    });
  }
  project.revision++;
  return {
    result: {
      id: project.id,
      ...("year" in input ? { year: input.year } : {}),
      currency: project.currency,
    },
    projectId: project.id,
    text: "Recorded project financial details",
    audience: "finance" as const,
  };
}
