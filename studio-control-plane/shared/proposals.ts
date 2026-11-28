import { canAccessFinance } from "./permissions.js";
import type { Person, StudioState } from "./types.js";
import { personCapacity, weekStart } from "./calculations.js";
import { rateOn, loadedRate, relationshipOf } from "./person-rates.js";

// A proposal is one shared scope offered as up to three packages, plus optional monthly retainers.
// Phases run in order; each package includes a subset of them and its own hours per person.
// Price follows cost: a hand-set price wins, otherwise price = cost ÷ (1 − target margin), rounded up.
export type ProposalArea = "scope" | "build" | "pricing";
export type ProposalKind = "employee" | "contractor" | "unassigned" | "vendor";
export const PROPOSAL_OPTION_LIMIT = 3;
export const PROPOSAL_RETAINER_LIMIT = 3;
export const PROPOSAL_WEEK_LIMIT = 104;
export const WEEKS_PER_MONTH = 52 / 12;
/** Derived prices round up to whole hundreds for packages and fifties for monthly retainers. */
export const PACKAGE_PRICE_STEP = 10000,
  RETAINER_PRICE_STEP = 5000;

export interface ProposalOption {
  id: string;
  name: string;
  summary: string;
  recommended: boolean;
  targetMarginPercent: number | null;
  priceCents: number | null;
}
/** hours holds one entry per package: 0 leaves the row out, null is an unknown estimate. */
export interface ProposalEffort {
  id: string;
  role: string;
  personId: string | null;
  costRateCents: number | null;
  rateSource?: "team" | "custom";
  hours: Record<string, number | null>;
}
/** offsetWeeks moves a phase relative to the end of the previous included phase: negative overlaps it, positive waits. */
export interface ProposalPhase {
  id: string;
  name: string;
  deliverables: string;
  revisions: number | null;
  weeks: number | null;
  offsetWeeks: number;
  optionIds: string[];
  effort: ProposalEffort[];
}
/** A vendor or other direct cost. A phase cost applies only to packages that include the phase. */
export interface ProposalExpense {
  id: string;
  name: string;
  supplier: string;
  phaseId: string | null;
  amounts: Record<string, number | null>;
}
export interface ProposalRetainerEffort {
  id: string;
  role: string;
  personId: string | null;
  costRateCents: number | null;
  rateSource?: "team" | "custom";
  hours: number | null;
}
export interface ProposalRetainerExpense {
  id: string;
  name: string;
  supplier: string;
  amountCents: number | null;
}
/** Retainer hours, costs and price are per month. */
export interface ProposalRetainer {
  id: string;
  name: string;
  summary: string;
  months: number | null;
  targetMarginPercent: number | null;
  priceCents: number | null;
  effort: ProposalRetainerEffort[];
  expenses: ProposalRetainerExpense[];
}
export interface ProposalPriceSnapshot {
  id: string;
  name: string;
  costCents: number;
  hours: number;
  priceCents: number | null;
  marginPercent: number | null;
  months?: number | null;
}
export interface ProposalWin {
  projectId: string;
  offerId: string;
  proposalRevision: number;
  selection: { kind: "package" | "retainer"; id: string; name: string };
  feeCents: number;
  monthlyFeeCents: number | null;
  months: number | null;
  scope: string;
  evidence: string;
  recordedAt: string;
  recordedBy: string;
}
export interface Proposal {
  legacyMigrationOriginal?: { version: 1; original: Record<string, unknown> };
  won?: ProposalWin;
  id: string;
  name: string;
  organizationId: string;
  opportunityId: string | null;
  ownerId: string | null;
  currency: string;
  brief: string;
  outcome: string;
  exclusions: string;
  responsibilities: string;
  assumptions: string;
  startDate: string | null;
  phases: ProposalPhase[];
  expenses: ProposalExpense[];
  options: ProposalOption[];
  retainers: ProposalRetainer[];
  contingencyPercent: number | null;
  costBasis: string;
  budgetCents: number | null;
  budgetSource: string;
  budgetCovers: string;
  questions: { id: string; text: string; resolved: boolean }[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  revision: number;
  planningSnapshot: {
    preparedAt: string;
    preparedBy: string;
    basis: string;
    options: ProposalPriceSnapshot[];
    retainers: ProposalPriceSnapshot[];
  } | null;
}
export const canReadProposals = (person: Person) => canAccessFinance(person);
export const canManageProposals = (person: Person) => canReadProposals(person);
/** Assigned rows follow current rate cards unless a proposal-specific cost was entered. Archived plans keep their saved costs. */
export function resolveProposalRates(
  proposal: Proposal,
  people: Person[],
  date?: string,
): Proposal {
  if (proposal.archived || proposal.won) return proposal;
  const resolve = <
    T extends {
      personId: string | null;
      costRateCents: number | null;
      rateSource?: "team" | "custom";
    },
  >(
    row: T,
  ): T => {
    if (!row.personId || row.rateSource === "custom") return row;
    const person = people.find((person) => person.id === row.personId);
    if (!person) return row;
    const costRateCents = rateOn(person, date).costRateCents;
    return costRateCents === row.costRateCents
      ? row
      : { ...row, costRateCents };
  };
  return {
    ...proposal,
    phases: proposal.phases.map((phase) => ({
      ...phase,
      effort: phase.effort.map(resolve),
    })),
    retainers: proposal.retainers.map((retainer) => ({
      ...retainer,
      effort: retainer.effort.map(resolve),
    })),
  };
}
const round = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;
export const proposalWeekDate = (date: string, week: number) => {
  const value = new Date(date + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + week * 7);
  return value.toISOString().slice(0, 10);
};
export const defaultOptionName = (index: number) => `Package ${index + 1}`;
export const phaseIncluded = (phase: ProposalPhase, optionId: string) =>
  phase.optionIds.includes(optionId);
/** The row belongs to a package when its hours there are unknown or positive. */
export const effortIncluded = (row: ProposalEffort, optionId: string) =>
  row.hours[optionId] !== 0 && row.hours[optionId] !== undefined;
export const expenseIncluded = (
  proposal: Proposal,
  expense: ProposalExpense,
  optionId: string,
) =>
  expense.amounts[optionId] !== 0 &&
  expense.amounts[optionId] !== undefined &&
  (!expense.phaseId ||
    proposal.phases.some(
      (phase) => phase.id === expense.phaseId && phaseIncluded(phase, optionId),
    ));

// ── Cost → margin → price ──
export const marginFor = (costCents: number, priceCents: number) =>
  priceCents > 0 ? round(((priceCents - costCents) / priceCents) * 100) : null;
/** Interpret the entered decimal exactly, including numbers expressed with an exponent. */
function decimalFraction(value: number) {
  const [coefficient, exponent = "0"] = String(value).split("e");
  const places = (coefficient.split(".")[1]?.length ?? 0) - Number(exponent);
  const digits = BigInt(coefficient.replace(".", ""));
  return places < 0
    ? { numerator: digits * 10n ** BigInt(-places), denominator: 1n }
    : { numerator: digits, denominator: 10n ** BigInt(places) };
}
export function priceForMargin(
  costCents: number,
  marginPercent: number,
  step = PACKAGE_PRICE_STEP,
) {
  if (costCents <= 0) return 0;
  const cost = decimalFraction(costCents),
    margin = decimalFraction(Math.min(marginPercent, 95));
  // Integer ceiling avoids a phantom increment at exact decimal boundaries (e.g. an 80% margin).
  const numerator = cost.numerator * 100n * margin.denominator;
  const denominator =
    cost.denominator *
    (100n * margin.denominator - margin.numerator) *
    BigInt(step);
  return Number(((numerator + denominator - 1n) / denominator) * BigInt(step));
}
export const marginHealth = (margin: number | null, target: number | null) =>
  margin == null
    ? ("unknown" as const)
    : margin < 0
      ? ("loss" as const)
      : target != null && margin < target - 5
        ? ("low" as const)
        : target != null && margin < target
          ? ("near" as const)
          : ("healthy" as const);

export interface ProposalCost {
  hours: number;
  missingHours: number;
  missingRates: number;
  missingExpenses: number;
  laborCents: number;
  externalCents: number;
  baseCents: number;
  contingencyCents: number | null;
  knownCostCents: number;
  costCents: number | null;
  complete: boolean;
  byKind: Record<ProposalKind, number>;
}
export interface ProposalPricing extends ProposalCost {
  targetMarginPercent: number | null;
  priceCents: number | null;
  priceSource: "manual" | "target" | null;
  marginPercent: number | null;
  profitCents: number | null;
  effectiveRateCents: number | null;
}
type CostRow = {
  hours: number | null;
  costRateCents: number | null;
  personId: string | null;
};
function kindOf(people: Person[], personId: string | null): ProposalKind {
  if (!personId) return "unassigned";
  const person = people.find((person) => person.id === personId);
  const relationship = person && relationshipOf(person);
  return relationship === "Vendor"
    ? "vendor"
    : relationship === "External contractor"
      ? "contractor"
      : "employee";
}
function costOf(
  rows: CostRow[],
  amounts: (number | null)[],
  contingencyPercent: number | null,
  people: Person[],
): ProposalCost {
  const byKind: Record<ProposalKind, number> = {
    employee: 0,
    contractor: 0,
    unassigned: 0,
    vendor: 0,
  };
  let laborCents = 0;
  for (const row of rows) {
    const cents = Math.round((row.hours ?? 0) * (row.costRateCents ?? 0));
    laborCents += cents;
    byKind[kindOf(people, row.personId)] += cents;
  }
  const hours = round(rows.reduce((sum, row) => sum + (row.hours ?? 0), 0));
  const missingHours = rows.filter((row) => row.hours == null).length;
  const missingRates = rows.filter(
    (row) => (row.hours ?? 0) > 0 && row.costRateCents == null,
  ).length;
  const missingExpenses = amounts.filter((amount) => amount == null).length;
  const externalCents = amounts.reduce<number>(
    (sum, amount) => sum + (amount ?? 0),
    0,
  );
  byKind.vendor += externalCents;
  const baseCents = laborCents + externalCents;
  const contingencyCents =
    contingencyPercent == null
      ? null
      : Math.round((baseCents * contingencyPercent) / 100);
  const complete =
    (hours > 0 || externalCents > 0) &&
    !missingHours &&
    !missingRates &&
    !missingExpenses &&
    contingencyCents != null;
  return {
    hours,
    missingHours,
    missingRates,
    missingExpenses,
    laborCents,
    externalCents,
    baseCents,
    contingencyCents,
    knownCostCents: baseCents + (contingencyCents ?? 0),
    costCents: complete ? baseCents + contingencyCents! : null,
    complete,
    byKind,
  };
}
function priced(
  cost: ProposalCost,
  targetMarginPercent: number | null,
  manualCents: number | null,
  step: number,
): ProposalPricing {
  const basis = cost.costCents ?? cost.knownCostCents;
  const priceCents =
    manualCents ??
    (targetMarginPercent == null || (basis <= 0 && !cost.complete)
      ? null
      : priceForMargin(basis, targetMarginPercent, step));
  const priceSource =
    manualCents != null
      ? ("manual" as const)
      : priceCents != null
        ? ("target" as const)
        : null;
  return {
    ...cost,
    targetMarginPercent,
    priceCents,
    priceSource,
    marginPercent: priceCents == null ? null : marginFor(basis, priceCents),
    profitCents: priceCents == null ? null : priceCents - basis,
    effectiveRateCents:
      priceCents == null || !cost.hours
        ? null
        : Math.round(priceCents / cost.hours),
  };
}
export function optionEffort(proposal: Proposal, optionId: string) {
  return proposal.phases
    .filter((phase) => phaseIncluded(phase, optionId))
    .flatMap((phase) =>
      phase.effort
        .filter((row) => effortIncluded(row, optionId))
        .map((row) => ({ phase, row, hours: row.hours[optionId] ?? null })),
    );
}
export function optionPricing(
  proposal: Proposal,
  optionId: string,
  people: Person[] = [],
): ProposalPricing {
  proposal = resolveProposalRates(proposal, people);
  const option = proposal.options.find((item) => item.id === optionId);
  const rows = optionEffort(proposal, optionId).map(({ row, hours }) => ({
    hours,
    costRateCents: row.costRateCents,
    personId: row.personId,
  }));
  const amounts = proposal.expenses
    .filter((expense) => expenseIncluded(proposal, expense, optionId))
    .map((expense) => expense.amounts[optionId] ?? null);
  return priced(
    costOf(rows, amounts, proposal.contingencyPercent, people),
    option?.targetMarginPercent ?? null,
    option?.priceCents ?? null,
    PACKAGE_PRICE_STEP,
  );
}
export function retainerPricing(
  proposal: Proposal,
  retainer: ProposalRetainer,
  people: Person[] = [],
): ProposalPricing {
  retainer = resolveProposalRates(
    { ...proposal, retainers: [retainer] },
    people,
  ).retainers[0];
  const rows = retainer.effort.map((row) => ({
    hours: row.hours,
    costRateCents: row.costRateCents,
    personId: row.personId,
  }));
  return priced(
    costOf(
      rows,
      retainer.expenses.map((expense) => expense.amountCents),
      proposal.contingencyPercent,
      people,
    ),
    retainer.targetMarginPercent,
    retainer.priceCents,
    RETAINER_PRICE_STEP,
  );
}
export function phaseCost(
  proposal: Proposal,
  phase: ProposalPhase,
  optionId: string,
) {
  const rows = phase.effort.filter((row) => effortIncluded(row, optionId));
  const hours = round(
    rows.reduce((sum, row) => sum + (row.hours[optionId] ?? 0), 0),
  );
  const labor = rows.reduce(
    (sum, row) =>
      sum + Math.round((row.hours[optionId] ?? 0) * (row.costRateCents ?? 0)),
    0,
  );
  const external = proposal.expenses
    .filter(
      (expense) =>
        expense.phaseId === phase.id && (expense.amounts[optionId] ?? 0) > 0,
    )
    .reduce((sum, expense) => sum + (expense.amounts[optionId] ?? 0), 0);
  return {
    hours,
    costCents: labor + external,
    unknown: rows.some(
      (row) =>
        row.hours[optionId] == null ||
        ((row.hours[optionId] ?? 0) > 0 && row.costRateCents == null),
    ),
  };
}

// ── Schedule and capacity ──
export interface ScheduledPhase {
  phase: ProposalPhase;
  startWeek: number;
  endWeek: number;
}
/** Included phases run in list order. A phase without a duration holds its place but adds no weeks. */
export function optionSchedule(
  proposal: Proposal,
  optionId: string,
): { phases: ScheduledPhase[]; weeks: number } {
  const phases: ScheduledPhase[] = [];
  let previous: ScheduledPhase | null = null;
  for (const phase of proposal.phases) {
    if (!phaseIncluded(phase, optionId)) continue;
    const startWeek: number = previous
      ? Math.max(previous.startWeek, previous.endWeek + phase.offsetWeeks)
      : Math.max(0, phase.offsetWeeks);
    const row: ScheduledPhase = {
      phase,
      startWeek,
      endWeek: startWeek + (phase.weeks ?? 0),
    };
    phases.push(row);
    previous = row;
  }
  return { phases, weeks: Math.max(0, ...phases.map((row) => row.endWeek)) };
}
export function optionCapacity(
  proposal: Proposal,
  state: StudioState,
  optionId: string,
) {
  const { phases, weeks: count } = optionSchedule(proposal, optionId);
  // Legacy drafts can need schedule repair. Do not calculate a misleading partial capacity preview.
  if (count > PROPOSAL_WEEK_LIMIT) return [];
  const ids = new Set(
    phases
      .flatMap((row) =>
        row.phase.effort
          .filter((effort) => effortIncluded(effort, optionId))
          .map((effort) => effort.personId),
      )
      .filter((id): id is string => !!id),
  );
  const start = weekStart(proposal.startDate ?? state.studio.today);
  return state.people
    .filter((person) => ids.has(person.id))
    .map((person) => ({
      person,
      weeks: Array.from({ length: count }, (_, index) => {
        const date = proposalWeekDate(start, index);
        const existing = personCapacity(state, person.id, date);
        const proposedHours = round(
          phases.reduce(
            (sum, row) =>
              row.phase.weeks && index >= row.startWeek && index < row.endWeek
                ? sum +
                  row.phase.effort
                    .filter(
                      (effort) =>
                        effort.personId === person.id &&
                        effortIncluded(effort, optionId),
                    )
                    .reduce(
                      (total, effort) =>
                        total +
                        (effort.hours[optionId] ?? 0) / row.phase.weeks!,
                      0,
                    )
                : sum,
            0,
          ),
        );
        const available =
          existing.capacity == null || existing.unknownAssignments > 0
            ? null
            : round(existing.capacity - existing.knownHours - proposedHours);
        return {
          date,
          proposedHours,
          existingHours: existing.knownHours,
          capacity: existing.capacity,
          unknownAssignments: existing.unknownAssignments,
          available,
          conflict: proposedHours > 0 && available != null && available < 0,
          unknown: proposedHours > 0 && available == null,
        };
      }),
    }));
}
/** Monthly retainer hours averaged into weeks against each person's weekly capacity. No dates are reserved. */
export function retainerLoad(retainer: ProposalRetainer, state: StudioState) {
  const totals = new Map<string, number>();
  for (const row of retainer.effort)
    if (row.personId && row.hours)
      totals.set(row.personId, (totals.get(row.personId) ?? 0) + row.hours);
  return [...totals].flatMap(([id, hours]) => {
    const person = state.people.find((item) => item.id === id);
    return person
      ? [
          {
            person,
            monthlyHours: round(hours),
            weeklyHours: round(hours / WEEKS_PER_MONTH),
            capacity: person.weeklyCapacity ?? null,
          },
        ]
      : [];
  });
}

// ── Review ──
export interface ProposalIssue {
  area: ProposalArea;
  text: string;
  optionId?: string;
  retainerId?: string;
  phaseId?: string;
  destination?: { view: "scope" | "build" | "compare"; selector: string };
}
export function proposalIssues(
  proposal: Proposal,
  state: StudioState,
): ProposalIssue[] {
  const result: ProposalIssue[] = [];
  const add = (
    area: ProposalArea,
    text: string,
    at: Partial<
      Pick<ProposalIssue, "optionId" | "retainerId" | "phaseId" | "destination">
    > = {},
  ) => result.push({ area, text, ...at });
  const dest = (
    selector: string,
    view: "scope" | "build" | "compare" = "build",
  ) => ({ destination: { view, selector } });
  const scope = (id: string) => dest(`#proposal-${id}`, "scope");
  const attr = (value: string) => JSON.stringify(value);
  const control = (text: string) => `[aria-label=${attr(text)}]`;
  const phaseTarget = (phase: ProposalPhase, selector: string) => ({
    phaseId: phase.id,
    optionId: phase.optionIds[0] ?? proposal.options[0]?.id,
    ...dest(`[data-phase-id=${attr(phase.id)}] ${selector}`),
  });
  const rowTarget = (id: string, selector: string) =>
    `[data-effort-id=${attr(id)}] ${selector}`;
  const many = proposal.options.length > 1;
  const active = (id: string | null) =>
    !!id &&
    state.people.some((person) => person.id === id && person.active !== false);
  if (!proposal.brief.trim() || !proposal.outcome.trim())
    add(
      "scope",
      "Describe the brief and intended outcome.",
      scope(!proposal.brief.trim() ? "brief" : "outcome"),
    );
  if (!active(proposal.ownerId))
    add(
      "scope",
      "Choose an active proposal owner.",
      dest("[data-proposal-owner] button", "scope"),
    );
  if (
    !proposal.exclusions.trim() ||
    !proposal.responsibilities.trim() ||
    !proposal.assumptions.trim()
  )
    add(
      "scope",
      "Record exclusions, client responsibilities, and assumptions.",
      scope(
        !proposal.exclusions.trim()
          ? "exclusions"
          : !proposal.responsibilities.trim()
            ? "responsibilities"
            : "assumptions",
      ),
    );
  for (const question of proposal.questions.filter(
    (question) => !question.resolved,
  ))
    add(
      "scope",
      question.text || "Resolve the open scope question.",
      scope(`question-${question.id}`),
    );
  if (!proposal.phases.length)
    add(
      "build",
      "Add at least one phase and its deliverables.",
      dest(".pb-add-phase"),
    );
  if (!proposal.startDate)
    add(
      "build",
      "Choose a proposed start date to check capacity.",
      scope("startDate"),
    );
  for (const phase of proposal.phases) {
    const name = phase.name.trim() || "A phase";
    if (
      !phase.name.trim() ||
      !phase.deliverables.trim() ||
      phase.revisions == null
    )
      add(
        "build",
        `${name} needs a name, deliverables, and feedback-round allowance.`,
        phaseTarget(
          phase,
          !phase.name.trim()
            ? control("Phase name")
            : !phase.deliverables.trim()
              ? "textarea"
              : control(`${phase.name || "Phase"} feedback rounds`),
        ),
      );
    if (phase.weeks == null)
      add(
        "build",
        `${name} needs a duration.`,
        phaseTarget(phase, control(`${phase.name || "phase"} weeks`)),
      );
    // Unassigned roles (a freelancer not in Team, say) can be priced once named; their hourly cost is checked with every other rate.
    if (phase.effort.some((row) => !row.personId && !row.role.trim()))
      add(
        "build",
        `Name each unassigned role in ${name}.`,
        phaseTarget(
          phase,
          rowTarget(
            phase.effort.find((row) => !row.personId && !row.role.trim())!.id,
            control("Role name"),
          ),
        ),
      );
  }
  for (const phase of proposal.phases)
    for (const row of phase.effort)
      if (row.personId && !active(row.personId))
        add(
          "build",
          "Replace inactive people in the proposed team.",
          phaseTarget(phase, rowTarget(row.id, "button.pb-remove")),
        );
  for (const retainer of proposal.retainers)
    for (const row of retainer.effort)
      if (row.personId && !active(row.personId))
        add("build", "Replace inactive people in the proposed team.", {
          retainerId: retainer.id,
          ...dest(rowTarget(row.id, "button.pb-remove")),
        });
  for (const expense of proposal.expenses)
    if (!expense.name.trim())
      add("build", "Name each vendor or direct cost.", {
        optionId: proposal.options.find(
          (option) => expense.amounts[option.id] !== 0,
        )?.id,
        ...dest(
          `[data-expense-id=${attr(expense.id)}] ${control("Cost name")}`,
        ),
      });
  for (const retainer of proposal.retainers)
    for (const expense of retainer.expenses)
      if (!expense.name.trim())
        add("build", "Name each vendor or direct cost.", {
          retainerId: retainer.id,
          ...dest(
            `[data-expense-id=${attr(expense.id)}] ${control("Monthly cost name")}`,
          ),
        });
  for (const option of proposal.options) {
    const label = many ? `${option.name}: ` : "",
      at = { optionId: option.id, ...dest(".pb-add-phase") },
      pricing = optionPricing(proposal, option.id, state.people);
    if (!proposal.phases.some((phase) => phaseIncluded(phase, option.id)))
      add("build", `${label}Include at least one phase.`, {
        ...at,
        ...dest(".pb-excluded-row button, .pb-add-phase"),
      });
    else if (!pricing.hours && !pricing.missingHours)
      add("build", `${label}Estimate the hours.`, {
        ...at,
        ...dest(".pb-phase-foot button"),
      });
    if (pricing.missingHours)
      add(
        "build",
        `${label}Estimate ${pricing.missingHours} unknown ${pricing.missingHours === 1 ? "hour entry" : "hour entries"}.`,
        {
          ...at,
          ...dest(
            '[data-effort-id] input[aria-label$=" hours"]:placeholder-shown',
          ),
        },
      );
    if (pricing.missingRates)
      add(
        "build",
        `${label}Add ${pricing.missingRates} missing hourly cost ${pricing.missingRates === 1 ? "rate" : "rates"}.`,
        {
          ...at,
          ...dest(
            '[data-effort-id] input[aria-label$=" hourly cost"]:placeholder-shown',
          ),
        },
      );
    if (pricing.missingExpenses)
      add(
        "build",
        `${label}Estimate ${pricing.missingExpenses} unknown vendor ${pricing.missingExpenses === 1 ? "cost" : "costs"}.`,
        {
          ...at,
          ...dest(
            '[data-expense-id] input[aria-label$=" amount"]:placeholder-shown',
          ),
        },
      );
    if (optionSchedule(proposal, option.id).weeks > PROPOSAL_WEEK_LIMIT)
      add(
        "build",
        `${label}Keep the schedule within ${PROPOSAL_WEEK_LIMIT} weeks.`,
        { ...at, ...dest('input[aria-label$=" weeks"]') },
      );
    for (const row of optionCapacity(proposal, state, option.id)) {
      const conflicts = row.weeks.filter((week) => week.conflict).length;
      if (conflicts)
        add(
          "build",
          `${label}${row.person.name} exceeds capacity in ${conflicts} ${conflicts === 1 ? "week" : "weeks"}.`,
          { ...at, ...dest(control(`${row.person.name} hours`)) },
        );
      if (row.weeks.some((week) => week.unknown))
        add(
          "build",
          `${label}Capacity is incomplete for ${row.person.name}. Resolve missing task hours, dates, or weekly capacity in Team.`,
          { ...at, ...dest(".pb-capacity-help") },
        );
    }
    if (option.priceCents == null && option.targetMarginPercent == null)
      add("pricing", `${label}Set a price or a target margin.`, {
        ...at,
        ...dest(control("Client price")),
      });
  }
  for (const retainer of proposal.retainers) {
    const at = { retainerId: retainer.id, ...dest(".pb-phase-foot button") },
      name = retainer.name.trim() || "A retainer",
      pricing = retainerPricing(proposal, retainer, state.people);
    if (retainer.months == null)
      add("pricing", `${name} needs a term in months.`, {
        ...at,
        ...dest(control("Term in months")),
      });
    if (
      !pricing.hours &&
      !pricing.missingHours &&
      pricing.externalCents <= 0 &&
      !pricing.missingExpenses
    )
      add("pricing", `${name} needs positive monthly hours or costs.`, at);
    if (retainer.effort.some((row) => !row.personId && !row.role.trim()))
      add("pricing", `Name each unassigned role in ${name}.`, {
        ...at,
        ...dest(
          rowTarget(
            retainer.effort.find((row) => !row.personId && !row.role.trim())!
              .id,
            control("Role name"),
          ),
        ),
      });
    if (pricing.missingHours || retainer.effort.some((row) => row.hours === 0))
      add(
        "pricing",
        `Estimate positive monthly hours for each person in ${name}.`,
        {
          ...at,
          ...dest(
            rowTarget(
              retainer.effort.find(
                (row) => row.hours == null || row.hours === 0,
              )!.id,
              'input[aria-label$=" monthly hours"]',
            ),
          ),
        },
      );
    if (pricing.missingRates)
      add(
        "pricing",
        `Add ${pricing.missingRates} missing hourly cost ${pricing.missingRates === 1 ? "rate" : "rates"} in ${name}.`,
        {
          ...at,
          ...dest(
            '[data-effort-id] input[aria-label$=" hourly cost"]:placeholder-shown',
          ),
        },
      );
    if (pricing.missingExpenses)
      add("pricing", `Estimate the unknown monthly costs in ${name}.`, {
        ...at,
        ...dest(
          '[data-expense-id] input[aria-label$=" monthly amount"]:placeholder-shown',
        ),
      });
    if (retainer.priceCents == null && retainer.targetMarginPercent == null)
      add("pricing", `${name} needs a monthly price or a target margin.`, {
        ...at,
        ...dest(control("Client price/mo")),
      });
  }
  if (proposal.contingencyPercent == null)
    add(
      "pricing",
      "Set a contingency allowance, including zero if none is needed.",
      dest(control("Contingency allowance"), "compare"),
    );
  if (!proposal.costBasis.trim())
    add("pricing", "Describe the internal cost basis.", scope("costBasis"));
  if (proposal.budgetCents != null && !proposal.budgetSource.trim())
    add(
      "pricing",
      "Record the source of the client budget.",
      dest("#proposal-budgetSource", "compare"),
    );
  if (proposal.currency !== state.studio.currency)
    add(
      "pricing",
      "Team cost rates use the studio currency. Record a consistent cost currency before pricing.",
      scope("currency"),
    );
  return result;
}
// Only the proposed work, its prices and the relevant capacity facts affect the snapshot.
// Personal details, account fields, and unrelated people cannot make it stale.
export function proposalBasis(proposal: Proposal, state: StudioState) {
  proposal = resolveProposalRates(proposal, state.people, state.studio.today);
  const {
    planningSnapshot: _,
    createdAt: __,
    updatedAt: ___,
    revision: ____,
    ...plan
  } = proposal;
  const referenced = new Set([
    proposal.ownerId,
    ...proposal.phases.flatMap((phase) =>
      phase.effort.map((row) => row.personId),
    ),
    ...proposal.retainers.flatMap((retainer) =>
      retainer.effort.map((row) => row.personId),
    ),
  ]);
  const people = [...referenced]
    .filter((id): id is string => !!id)
    .sort()
    .map((id) => ({
      id,
      active: state.people.some(
        (person) => person.id === id && person.active !== false,
      ),
    }));
  return JSON.stringify({
    plan,
    people,
    prices: proposal.options.map(
      (option) => optionPricing(proposal, option.id).priceCents,
    ),
    capacity: proposal.options.map((option) =>
      optionCapacity(proposal, state, option.id).map((row) => ({
        id: row.person.id,
        active: row.person.active !== false,
        weeks: row.weeks,
      })),
    ),
  });
}
export function proposalSnapshotPrices(proposal: Proposal, state: StudioState) {
  return {
    options: proposal.options.map((option) => {
      const pricing = optionPricing(proposal, option.id, state.people);
      return {
        id: option.id,
        name: option.name,
        costCents: pricing.costCents ?? pricing.knownCostCents,
        hours: pricing.hours,
        priceCents: pricing.priceCents,
        marginPercent: pricing.marginPercent,
      };
    }),
    retainers: proposal.retainers.map((retainer) => {
      const pricing = retainerPricing(proposal, retainer, state.people);
      return {
        id: retainer.id,
        name: retainer.name,
        costCents: pricing.costCents ?? pricing.knownCostCents,
        hours: pricing.hours,
        priceCents: pricing.priceCents,
        marginPercent: pricing.marginPercent,
        months: retainer.months,
      };
    }),
  };
}
/** The lowest and highest package price, for lists. */
export function proposalPriceRange(proposal: Proposal, people: Person[] = []) {
  const prices = proposal.options
    .map((option) => optionPricing(proposal, option.id, people).priceCents)
    .filter((price): price is number => price != null);
  return prices.length
    ? { min: Math.min(...prices), max: Math.max(...prices) }
    : null;
}
export function proposalPricingBrief(proposal: Proposal, state: StudioState) {
  proposal = resolveProposalRates(proposal, state.people, state.studio.today);
  const money = (value: number | null) =>
    value == null
      ? "Unknown"
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: proposal.currency,
        }).format(value / 100);
  const percent = (value: number | null) =>
    value == null ? "Unknown" : `${Math.round(value * 10) / 10}%`;
  const person = (id: string | null) =>
    state.people.find((item) => item.id === id)?.name ?? "Unassigned";
  const client =
    state.organizations.find((client) => client.id === proposal.organizationId)
      ?.name ?? "Client";
  const packages = proposal.options
    .map((option) => {
      const pricing = optionPricing(proposal, option.id, state.people),
        schedule = optionSchedule(proposal, option.id);
      const phases = schedule.phases
        .map(({ phase, startWeek, endWeek }) => {
          const rows = phase.effort
            .filter((row) => effortIncluded(row, option.id))
            .map(
              (row) =>
                `- ${person(row.personId)}${row.role ? ` (${row.role})` : ""}: ${row.hours[option.id] ?? "Unknown"}h at ${money(row.costRateCents)}/h`,
            );
          const costs = proposal.expenses
            .filter(
              (expense) =>
                expense.phaseId === phase.id &&
                expenseIncluded(proposal, expense, option.id),
            )
            .map(
              (expense) =>
                `- ${expense.name} (${expense.supplier || "Supplier undecided"}): ${money(expense.amounts[option.id] ?? null)}`,
            );
          return `#### ${phase.name} · weeks ${startWeek + 1}–${endWeek}\n${phase.deliverables}\n\n${phase.revisions ?? "Unknown"} feedback rounds.\n${[...rows, ...costs].join("\n")}`;
        })
        .join("\n\n");
      const shared = proposal.expenses
        .filter(
          (expense) =>
            !expense.phaseId && expenseIncluded(proposal, expense, option.id),
        )
        .map(
          (expense) =>
            `- ${expense.name} (${expense.supplier || "Supplier undecided"}): ${money(expense.amounts[option.id] ?? null)}`,
        )
        .join("\n");
      return `### ${option.name}${option.recommended ? " (recommended)" : ""}\n${option.summary}\n\n${schedule.weeks} weeks · ${pricing.hours}h\n\n${phases}${shared ? `\n\n#### Project-wide costs\n${shared}` : ""}\n\nLabor: ${money(pricing.laborCents)} · Vendors and direct costs: ${money(pricing.externalCents)} · Contingency: ${money(pricing.contingencyCents)}\n${pricing.complete ? "Delivery cost" : "Known cost subtotal; estimate incomplete"}: ${money(pricing.costCents ?? pricing.knownCostCents)}\nProposed price: ${money(pricing.priceCents)} (${pricing.priceSource === "manual" ? "set by hand" : pricing.priceSource === "target" ? `from a ${percent(option.targetMarginPercent)} target margin` : "not set"}) · Margin: ${percent(pricing.marginPercent)} · Profit: ${money(pricing.profitCents)}`;
    })
    .join("\n\n");
  const retainers = proposal.retainers
    .map((retainer) => {
      const pricing = retainerPricing(proposal, retainer, state.people);
      return `### ${retainer.name}\n${retainer.summary}\n\n${retainer.months ?? "Unknown"} months · ${pricing.hours}h a month\n${retainer.effort.map((row) => `- ${person(row.personId)}${row.role ? ` (${row.role})` : ""}: ${row.hours ?? "Unknown"}h a month at ${money(row.costRateCents)}/h`).join("\n")}${retainer.expenses.length ? "\n" + retainer.expenses.map((expense) => `- ${expense.name} (${expense.supplier || "Supplier undecided"}): ${money(expense.amountCents)} a month`).join("\n") : ""}\nMonthly cost: ${money(pricing.costCents ?? pricing.knownCostCents)} · Monthly price: ${money(pricing.priceCents)} · Margin: ${percent(pricing.marginPercent)}\nContract value: ${money(pricing.priceCents == null || retainer.months == null ? null : pricing.priceCents * retainer.months)}`;
    })
    .join("\n\n");
  return `# ${proposal.name}\n\nInternal proposal brief · ${client}\nOwner: ${person(proposal.ownerId)}\nCurrency: ${proposal.currency}\nProposed start: ${proposal.startDate ?? "Undecided"}\n\n## Brief\n${proposal.brief}\n\n## Intended outcome\n${proposal.outcome}\n\n## Boundaries\nExclusions: ${proposal.exclusions}\nClient responsibilities: ${proposal.responsibilities}\nAssumptions: ${proposal.assumptions}\n\n## Packages\n${packages}\n\n## Retainer options\n${retainers || "None offered."}\n\n## Cost assumptions\nContingency: ${proposal.contingencyPercent ?? "Unknown"}%\nCost basis: ${proposal.costBasis}\n\n## Budget context\nClient budget: ${money(proposal.budgetCents)}\nSource: ${proposal.budgetSource || "Unknown"}\nCovers: ${proposal.budgetCovers || "Unknown"}\n\n## Planning review\n${
    proposalIssues(proposal, state)
      .map((issue) => `- ${issue.text}`)
      .join("\n") || "Planning checks passed."
  }\n\n## Status\n${proposal.won ? `Won: ${proposal.won.selection.name}. Agreed contract fee: ${money(proposal.won.feeCents)}.\n${proposal.won.monthlyFeeCents === null ? "" : `Monthly fee: ${money(proposal.won.monthlyFeeCents)} for ${proposal.won.months} months.\n`}Project: ${proposal.won.projectId}\nApproved scope: ${proposal.won.scope}\nApproval details: ${proposal.won.evidence}` : "Internal prices only. Nothing has been sent to or accepted by the client. Assignments do not reserve capacity."}\n`;
}

export function proposalSelectionScope(
  proposal: Proposal,
  selection: { kind: "package" | "retainer"; id: string },
) {
  const selected = (
    selection.kind === "package" ? proposal.options : proposal.retainers
  ).find((item) => item.id === selection.id);
  if (!selected) return "";
  const phases =
    selection.kind === "package"
      ? proposal.phases
          .filter((phase) => phase.optionIds.includes(selection.id))
          .map((phase) =>
            [
              phase.name,
              phase.deliverables,
              phase.revisions == null
                ? ""
                : `${phase.revisions} feedback rounds`,
            ]
              .filter(Boolean)
              .join(" · "),
          )
      : [];
  return [
    proposal.brief,
    proposal.outcome && `Outcome: ${proposal.outcome}`,
    selected.summary,
    ...phases,
    proposal.exclusions && `Exclusions: ${proposal.exclusions}`,
    proposal.responsibilities &&
      `Client responsibilities: ${proposal.responsibilities}`,
    proposal.assumptions && `Assumptions: ${proposal.assumptions}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Delivery structure selected by the client, without internal staffing or costs. */
export function proposalDeliveryPhases(
  proposal: Proposal,
  selection: { kind: "package" | "retainer"; id: string },
) {
  if (selection.kind === "retainer") {
    const retainer = proposal.retainers.find((r) => r.id === selection.id);
    return retainer
      ? [
          {
            sourcePhaseId: null,
            name: retainer.name,
            deliverables: retainer.summary,
            weeks: null,
            offsetWeeks: 0,
            revisions: null,
          },
        ]
      : [];
  }
  return proposal.phases
    .filter((phase) => phase.optionIds.includes(selection.id))
    .map((phase) => ({
      sourcePhaseId: phase.id,
      name: phase.name,
      deliverables: phase.deliverables,
      weeks: phase.weeks,
      offsetWeeks: phase.offsetWeeks,
      revisions: phase.revisions,
    }));
}
