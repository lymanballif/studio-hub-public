import { z } from "zod";
import { createHash } from "node:crypto";
import { PROPOSAL_WON_SCHEMA_VERSION } from "./opportunity-win-schemas.js";
import type { StudioState } from "../shared/types.js";
import {
  proposalSelectionScope,
  proposalDeliveryPhases,
  optionSchedule,
  PROPOSAL_OPTION_LIMIT,
  PROPOSAL_RETAINER_LIMIT,
  PROPOSAL_WEEK_LIMIT,
  type Proposal,
} from "../shared/proposals.js";
/** Packages and retainers need studio storage version 13; older servers refuse it instead of dropping the new fields. */
export const PROPOSAL_PACKAGES_SCHEMA_VERSION = 13;
const id = z.string().trim().min(1).max(200);
const note = z.string().max(12000);
const amount = z.number().int().min(0).max(100000000000).nullable();
const rate = z.number().int().min(0).max(100000000).nullable();
const margin = z.number().min(0).max(95).nullable();
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date",
  );
const object = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
const byOption = <T extends z.ZodTypeAny>(value: T) =>
  z
    .record(id, value)
    .refine(
      (record) => Object.keys(record).length <= PROPOSAL_OPTION_LIMIT,
      "Keep one value per package",
    );
export const proposalOptionSchema = object({
  id,
  name: z.string().trim().min(1).max(120),
  summary: z.string().max(2000),
  recommended: z.boolean(),
  targetMarginPercent: margin,
  priceCents: amount,
});
export const proposalEffortSchema = object({
  id,
  role: z.string().trim().max(200),
  personId: id.nullable(),
  costRateCents: rate,
  rateSource: z.enum(["team", "custom"]).optional(),
  hours: byOption(z.number().min(0).max(10000).nullable()),
});
export const proposalPhaseSchema = object({
  id,
  name: z.string().trim().max(200),
  deliverables: note,
  revisions: z.number().int().min(0).max(100).nullable(),
  weeks: z.number().int().min(1).max(PROPOSAL_WEEK_LIMIT).nullable(),
  offsetWeeks: z
    .number()
    .int()
    .min(-PROPOSAL_WEEK_LIMIT)
    .max(PROPOSAL_WEEK_LIMIT),
  optionIds: z.array(id).max(PROPOSAL_OPTION_LIMIT),
  effort: z.array(proposalEffortSchema).max(32),
});
export const proposalExpenseSchema = object({
  id,
  name: z.string().trim().max(200),
  supplier: z.string().trim().max(200),
  phaseId: id.nullable(),
  amounts: byOption(amount),
});
export const proposalRetainerSchema = object({
  id,
  name: z.string().trim().min(1).max(120),
  summary: z.string().max(2000),
  months: z.number().int().min(1).max(120).nullable(),
  targetMarginPercent: margin,
  priceCents: amount,
  effort: z
    .array(
      object({
        id,
        role: z.string().trim().max(200),
        personId: id.nullable(),
        costRateCents: rate,
        rateSource: z.enum(["team", "custom"]).optional(),
        hours: z.number().min(0).max(744).nullable(),
      }),
    )
    .max(32),
  expenses: z
    .array(
      object({
        id,
        name: z.string().trim().max(200),
        supplier: z.string().trim().max(200),
        amountCents: amount,
      }),
    )
    .max(50),
});
export const proposalEditableShape = {
  name: id,
  organizationId: id,
  opportunityId: id.nullable(),
  ownerId: id.nullable(),
  brief: note,
  outcome: note,
  exclusions: note,
  responsibilities: note,
  assumptions: note,
  startDate: day.nullable(),
  phases: z.array(proposalPhaseSchema).max(32),
  expenses: z.array(proposalExpenseSchema).max(100),
  options: z.array(proposalOptionSchema).min(1).max(PROPOSAL_OPTION_LIMIT),
  retainers: z.array(proposalRetainerSchema).max(PROPOSAL_RETAINER_LIMIT),
  contingencyPercent: z.number().min(0).max(100).nullable(),
  costBasis: note,
  budgetCents: amount,
  budgetSource: note,
  budgetCovers: note,
  questions: z
    .array(
      object({
        id,
        text: z.string().trim().min(1).max(2000),
        resolved: z.boolean(),
      }),
    )
    .max(100),
};
export const proposalCreateSchema = object({
  name: id,
  organizationId: id,
  ownerId: id.nullable().optional(),
  opportunityId: id.nullable().optional(),
});
export const proposalUpdateSchema = object({
  id,
  expectedProposalRevision: z.number().int().positive().optional(),
  ...Object.fromEntries(
    Object.entries(proposalEditableShape).map(([key, value]) => [
      key,
      value.optional(),
    ]),
  ),
}).refine(
  (value) =>
    Object.keys(value).some(
      (key) => !["id", "expectedProposalRevision"].includes(key),
    ),
  "Provide a field to update",
);
const priceSnapshot = object({
  id,
  name: z.string().max(200),
  costCents: z.number().int().nonnegative(),
  hours: z.number().nonnegative(),
  priceCents: z.number().int().nonnegative().nullable(),
  marginPercent: z.number().min(-100000).max(100).nullable(),
  months: z.number().int().min(1).max(120).nullable().optional(),
});
export const proposalRecordSchema = object({
  legacyMigrationOriginal: z
    .object({
      version: z.literal(1),
      original: z.record(z.string(), z.unknown()),
    })
    .strict()
    .optional(),
  id,
  ...proposalEditableShape,
  currency: z.string().regex(/^[A-Z]{3}$/),
  archived: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  revision: z.number().int().positive(),
  won: object({
    projectId: id,
    offerId: id,
    proposalRevision: z.number().int().positive(),
    selection: object({
      kind: z.enum(["package", "retainer"]),
      id,
      name: z.string().max(200),
    }),
    feeCents: z.number().int().nonnegative().max(100000000000),
    monthlyFeeCents: amount,
    months: z.number().int().min(1).max(120).nullable(),
    scope: note,
    evidence: note,
    recordedAt: z.string().datetime(),
    recordedBy: id,
  }).optional(),
  planningSnapshot: object({
    preparedAt: z.string().datetime(),
    preparedBy: id,
    basis: z.string().max(2000000),
    options: z.array(priceSnapshot).max(PROPOSAL_OPTION_LIMIT),
    retainers: z.array(priceSnapshot).max(PROPOSAL_RETAINER_LIMIT),
  }).nullable(),
});
export const proposalIdSchema = object({ id });
export const proposalArchiveSchema = object({ id, archived: z.boolean() });

/** Edits replace whole collections. Keep per-package values aligned with the current packages: a missing package value means the row is left out. */
export function normalizeProposal(
  proposal: Proposal,
  previous: Proposal = proposal,
  fail: (message: string) => never = (message) => {
    throw new Error(message);
  },
): Proposal {
  const ids = proposal.options.map((option) => option.id),
    known = new Set(ids),
    phaseIds = new Set(proposal.phases.map((phase) => phase.id));
  const removed = new Set(
    previous.options
      .filter((option) => !known.has(option.id))
      .map((option) => option.id),
  );
  const packageKey = (key: string) => {
    if (!known.has(key) && !removed.has(key))
      fail(
        "Use a package from this proposal for every phase, hours entry, and cost",
      );
  };
  for (const phase of proposal.phases) {
    if (new Set(phase.optionIds).size !== phase.optionIds.length)
      fail("Include each phase only once in each package");
    phase.optionIds.forEach(packageKey);
    phase.effort.forEach((row) => Object.keys(row.hours).forEach(packageKey));
  }
  for (const expense of proposal.expenses) {
    Object.keys(expense.amounts).forEach(packageKey);
    if (expense.phaseId && !phaseIds.has(expense.phaseId))
      fail("Remove or reassign costs attached to a deleted or missing phase");
  }
  const align = <T>(record: Record<string, T>, fallback: T) =>
    Object.fromEntries(
      ids.map((key) => [
        key,
        Object.hasOwn(record, key) ? record[key] : fallback,
      ]),
    );
  return {
    ...proposal,
    phases: proposal.phases.map((phase) => ({
      ...phase,
      optionIds: phase.optionIds.filter((key) => known.has(key)),
      effort: phase.effort.map((row) => ({
        ...row,
        hours: align(row.hours, 0),
      })),
    })),
    expenses: proposal.expenses.map((expense) => ({
      ...expense,
      amounts: align(expense.amounts, 0),
    })),
  };
}

/** Keep old drafts repairable without allowing new or longer schedules beyond the planning limit. */
export function validateProposalScheduleEdit(
  proposal: Proposal,
  previous: Proposal,
  fail: (message: string) => never,
) {
  for (const option of proposal.options) {
    const weeks = optionSchedule(proposal, option.id).weeks;
    const priorWeeks = previous.options.some((prior) => prior.id === option.id)
      ? optionSchedule(previous, option.id).weeks
      : 0;
    if (weeks > PROPOSAL_WEEK_LIMIT && weeks > priorWeeks)
      fail(`Keep each package within ${PROPOSAL_WEEK_LIMIT} weeks`);
  }
}

type LegacyEffort = {
  id: string;
  role: string;
  hours: number | null;
  personId: string | null;
  costRateCents: number | null;
};
type LegacyPhase = {
  id: string;
  name: string;
  deliverables: string;
  revisions: number | null;
  startWeek: number | null;
  weeks: number | null;
  dependsOn: string | null;
  effort: LegacyEffort[];
};
type LegacyProposal = Omit<
  Proposal,
  "phases" | "expenses" | "options" | "retainers" | "planningSnapshot"
> & {
  phases: LegacyPhase[];
  expenses: {
    id: string;
    name: string;
    supplier: string;
    amountCents: number | null;
  }[];
  planningSnapshot: {
    preparedAt: string;
    preparedBy: string;
    basis: string;
    costCents: number;
    hours: number;
  } | null;
};
const isLegacy = (raw: unknown): raw is LegacyProposal =>
  !!raw &&
  typeof raw === "object" &&
  !Array.isArray((raw as { options?: unknown }).options);
/**
 * Storage version 13 replaced one plan with packages. An older proposal becomes one package with the same hours and costs.
 * Phases are ordered by their saved start week and keep their timing as offsets; the old snapshot becomes stale because its plan changed shape.
 */
export function upgradeLegacyProposal(raw: unknown): unknown {
  if (!isLegacy(raw)) return raw;
  const optionId = `${raw.id}:package-1`;
  const ordered = raw.phases
    .map((phase, index) => ({ phase, index }))
    .sort(
      (a, b) =>
        (a.phase.startWeek ?? Infinity) - (b.phase.startWeek ?? Infinity) ||
        a.index - b.index,
    )
    .map((row) => row.phase);
  let previous: { start: number; end: number } | null = null;
  const phases = ordered.map((phase) => {
    let offsetWeeks = 0;
    if (phase.startWeek != null) {
      offsetWeeks = previous ? phase.startWeek - previous.end : phase.startWeek;
      const start: number = previous
        ? Math.max(previous.start, previous.end + offsetWeeks)
        : Math.max(0, offsetWeeks);
      previous = { start, end: start + (phase.weeks ?? 0) };
    } else if (previous)
      previous = {
        start: previous.end,
        end: previous.end + (phase.weeks ?? 0),
      };
    return {
      id: phase.id,
      name: phase.name,
      deliverables: phase.deliverables,
      revisions: phase.revisions,
      weeks: phase.weeks,
      offsetWeeks,
      optionIds: [optionId],
      effort: phase.effort.map((row) => ({
        id: row.id,
        role: row.role,
        personId: row.personId,
        costRateCents: row.costRateCents,
        hours: { [optionId]: row.hours },
      })),
    };
  });
  const snapshot = raw.planningSnapshot;
  return {
    ...raw,
    phases,
    expenses: raw.expenses.map((expense) => ({
      id: expense.id,
      name: expense.name,
      supplier: expense.supplier,
      phaseId: null,
      amounts: { [optionId]: expense.amountCents },
    })),
    options: [
      {
        id: optionId,
        name: "Package 1",
        summary: "",
        recommended: false,
        targetMarginPercent: null,
        priceCents: null,
      },
    ],
    retainers: [],
    planningSnapshot: snapshot && {
      preparedAt: snapshot.preparedAt,
      preparedBy: snapshot.preparedBy,
      basis: "legacy:" + snapshot.basis.slice(0, 1999990),
      options: [
        {
          id: optionId,
          name: "Package 1",
          costCents: snapshot.costCents,
          hours: snapshot.hours,
          priceCents: null,
          marginPercent: null,
        },
      ],
      retainers: [],
    },
  };
}

export function validateProposalReferences(
  proposal: Proposal,
  state: StudioState,
  fail: (message: string, status?: number) => never,
) {
  if (
    !state.organizations.some((client) => client.id === proposal.organizationId)
  )
    fail("Choose an existing client");
  if (proposal.won) {
    const win = proposal.won,
      offer = state.offers.find((o) => o.id === win.offerId),
      project = state.projects.find((p) => p.id === win.projectId),
      opportunity = state.opportunities.find(
        (o) => o.id === proposal.opportunityId,
      );
    if ((state.schemaVersion ?? 1) < PROPOSAL_WON_SCHEMA_VERSION)
      fail("Won proposals require studio schema version 17");
    if (
      !offer ||
      offer.status !== "Authorized" ||
      offer.opportunityId !== proposal.opportunityId ||
      offer.feeCents !== win.feeCents ||
      offer.scope !== win.scope
    )
      fail("The won proposal must retain its exact authorized offer");
    if (
      !project ||
      project.offerId !== win.offerId ||
      project.clientId !== proposal.organizationId ||
      opportunity?.convertedProjectId !== project.id ||
      opportunity.lifecycle !== "Won"
    )
      fail(
        "The won proposal must retain its linked project and pipeline opportunity",
      );
    if (
      !(
        win.selection.kind === "package" ? proposal.options : proposal.retainers
      ).some((p) => p.id === win.selection.id && p.name === win.selection.name)
    )
      fail("The won proposal must retain its approved package or retainer");
    if (
      win.selection.kind === "retainer"
        ? win.monthlyFeeCents === null ||
          win.months === null ||
          win.monthlyFeeCents * win.months !== win.feeCents
        : win.monthlyFeeCents !== null || win.months !== null
    )
      fail("The approved fee and retainer term must match");
    const plan = project!.proposalPlan,
      phases = proposalDeliveryPhases(proposal, win.selection);
    if (
      !plan ||
      plan.proposalId !== proposal.id ||
      plan.proposalRevision !== win.proposalRevision ||
      plan.selection.kind !== win.selection.kind ||
      plan.selection.id !== win.selection.id ||
      plan.phases.length !== phases.length
    )
      fail("The project must retain its selected proposal delivery plan");
    const used = new Set<string>();
    for (let i = 0; i < phases.length; i++) {
      const source = phases[i],
        saved = plan!.phases[i];
      if (used.has(saved.deliverableId))
        fail("Proposal phases need distinct deliverables");
      used.add(saved.deliverableId);
      for (const key of [
        "sourcePhaseId",
        "name",
        "weeks",
        "offsetWeeks",
        "revisions",
      ] as const)
        if (saved[key] !== source[key])
          fail("The inherited proposal phase baseline must be retained");
      const d = state.deliverables.find((d) => d.id === saved.deliverableId);
      if (
        !d ||
        (d.projectId !== project!.id &&
          !state.workRelocations?.some(
            (m) =>
              m.kind === "deliverable" &&
              m.recordId === d.id &&
              m.fromProjectId === project!.id,
          ))
      )
        fail("An inherited proposal deliverable is missing");
    }
    if (
      plan!.scopeHash !==
      createHash("sha256")
        .update(proposalSelectionScope(proposal, win.selection))
        .digest("hex")
    )
      fail("The inherited scope must match the accepted proposal");
    const active = plan!.phases.find(
      (p) => p.deliverableId === project!.activePhaseId,
    );
    if (!active || active.name !== project!.phase)
      fail("Choose a current phase from the accepted proposal");
    if (!state.people.some((p) => p.id === win.recordedBy))
      fail("The win references a missing person");
  }
  if (
    proposal.ownerId &&
    !state.people.some((person) => person.id === proposal.ownerId)
  )
    fail("Choose an existing proposal owner");
  if (
    proposal.opportunityId &&
    !state.opportunities.some(
      (opportunity) =>
        opportunity.id === proposal.opportunityId &&
        opportunity.organizationId === proposal.organizationId,
    )
  )
    fail("Choose a pipeline opportunity for this client");
  if (
    proposal.planningSnapshot &&
    !state.people.some(
      (person) => person.id === proposal.planningSnapshot!.preparedBy,
    )
  )
    fail("The planning review references a missing person");
  const ids = new Set<string>();
  const record = (id: string) => {
    if (ids.has(id)) fail("Proposal rows must have distinct identities");
    ids.add(id);
  };
  const person = (id: string | null) => {
    if (id && !state.people.some((person) => person.id === id))
      fail("Choose an existing team member");
  };
  const optionIds = proposal.options.map((option) => option.id),
    known = new Set(optionIds);
  const aligned = (record: Record<string, unknown>) =>
    Object.keys(record).length === optionIds.length &&
    optionIds.every((key) => Object.hasOwn(record, key));
  optionIds.forEach(record);
  if (proposal.options.filter((option) => option.recommended).length > 1)
    fail("Recommend at most one package");
  for (const phase of proposal.phases) {
    record(phase.id);
    if (
      new Set(phase.optionIds).size !== phase.optionIds.length ||
      phase.optionIds.some((key) => !known.has(key))
    )
      fail("Include each phase only in this proposal’s packages");
    for (const row of phase.effort) {
      record(row.id);
      person(row.personId);
      if (!aligned(row.hours))
        fail("Give each role one hours value per package");
    }
  }
  for (const expense of proposal.expenses) {
    record(expense.id);
    if (
      expense.phaseId &&
      !proposal.phases.some((phase) => phase.id === expense.phaseId)
    )
      fail("Choose a phase from this proposal");
    if (!aligned(expense.amounts))
      fail("Give each cost one amount per package");
  }
  for (const retainer of proposal.retainers) {
    record(retainer.id);
    for (const row of retainer.effort) {
      record(row.id);
      person(row.personId);
    }
    retainer.expenses.forEach((expense) => record(expense.id));
  }
  proposal.questions.forEach((question) => record(question.id));
  // Duration limits are a review rule and an edit guard, not a reason to refuse an otherwise valid legacy studio.
}
