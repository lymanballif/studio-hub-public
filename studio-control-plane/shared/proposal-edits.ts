import type { Person } from "./types.js";
import {
  defaultOptionName,
  PROPOSAL_OPTION_LIMIT,
  PROPOSAL_RETAINER_LIMIT,
  type Proposal,
  type ProposalEffort,
  type ProposalExpense,
  type ProposalOption,
  type ProposalPhase,
  type ProposalRetainer,
} from "./proposals.js";

// Pure draft edits used by the proposal builder. Each returns a new proposal; nothing here saves.
export const DEFAULT_PHASE_HOURS = 8;
const newId = (): string => crypto.randomUUID();
const scaled = (value: number | null, scale: number) =>
  value == null ? null : Math.round(value * scale * 2) / 2;
const mapPhase = (
  p: Proposal,
  id: string,
  fn: (phase: ProposalPhase) => ProposalPhase,
): Proposal => ({
  ...p,
  phases: p.phases.map((phase) => (phase.id === id ? fn(phase) : phase)),
});
const mapRow = (
  p: Proposal,
  phaseId: string,
  rowId: string,
  fn: (row: ProposalEffort) => ProposalEffort,
) =>
  mapPhase(p, phaseId, (phase) => ({
    ...phase,
    effort: phase.effort.map((row) => (row.id === rowId ? fn(row) : row)),
  }));
const mapExpense = (
  p: Proposal,
  id: string,
  fn: (expense: ProposalExpense) => ProposalExpense,
): Proposal => ({
  ...p,
  expenses: p.expenses.map((expense) =>
    expense.id === id ? fn(expense) : expense,
  ),
});
const mapRetainer = (
  p: Proposal,
  id: string,
  fn: (retainer: ProposalRetainer) => ProposalRetainer,
): Proposal => ({
  ...p,
  retainers: p.retainers.map((retainer) =>
    retainer.id === id ? fn(retainer) : retainer,
  ),
});
const zeros = (p: Proposal) =>
  Object.fromEntries(p.options.map((option) => [option.id, 0]));

// ── Packages ──
export function setOption(
  p: Proposal,
  id: string,
  patch: Partial<Omit<ProposalOption, "id">>,
): Proposal {
  return {
    ...p,
    options: p.options.map((option) =>
      option.id === id
        ? { ...option, ...patch }
        : patch.recommended
          ? { ...option, recommended: false }
          : option,
    ),
  };
}
/** Copy one package's phases, hours and costs into another, scaling hours. Vendor costs copy unchanged. */
export function copyOption(
  p: Proposal,
  from: string,
  to: string,
  scale = 1,
): Proposal {
  return {
    ...p,
    phases: p.phases.map((phase) => ({
      ...phase,
      optionIds: phase.optionIds.includes(from)
        ? [...new Set([...phase.optionIds, to])]
        : phase.optionIds.filter((id) => id !== to),
      effort: phase.effort.map((row) => ({
        ...row,
        hours: {
          ...row.hours,
          [to]: scaled(
            row.hours[from] === undefined ? 0 : row.hours[from],
            scale,
          ),
        },
      })),
    })),
    expenses: p.expenses.map((expense) => ({
      ...expense,
      amounts: {
        ...expense.amounts,
        [to]: expense.amounts[from] === undefined ? 0 : expense.amounts[from],
      },
    })),
  };
}
export function addOption(
  p: Proposal,
  copyFrom?: string,
  scale = 1,
  id = newId(),
): { proposal: Proposal; id: string } {
  if (p.options.length >= PROPOSAL_OPTION_LIMIT)
    return { proposal: p, id: p.options[p.options.length - 1].id };
  const source = p.options.find((option) => option.id === copyFrom);
  let proposal: Proposal = {
    ...p,
    options: [
      ...p.options,
      {
        id,
        name: defaultOptionName(p.options.length),
        summary: "",
        recommended: false,
        targetMarginPercent: source?.targetMarginPercent ?? null,
        priceCents: null,
      },
    ],
    phases: p.phases.map((phase) => ({
      ...phase,
      effort: phase.effort.map((row) => ({
        ...row,
        hours: { ...row.hours, [id]: 0 },
      })),
    })),
    expenses: p.expenses.map((expense) => ({
      ...expense,
      amounts: { ...expense.amounts, [id]: 0 },
    })),
  };
  if (source) proposal = copyOption(proposal, source.id, id, scale);
  return { proposal, id };
}
export function removeOption(p: Proposal, id: string): Proposal {
  if (p.options.length <= 1) return p;
  const drop = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
  return {
    ...p,
    options: p.options.filter((option) => option.id !== id),
    phases: p.phases.map((phase) => ({
      ...phase,
      optionIds: phase.optionIds.filter((key) => key !== id),
      effort: phase.effort
        .map((row) => ({ ...row, hours: drop(row.hours) }))
        .filter((row) => Object.values(row.hours).some((value) => value !== 0)),
    })),
    expenses: p.expenses
      .map((expense) => ({ ...expense, amounts: drop(expense.amounts) }))
      .filter((expense) =>
        Object.values(expense.amounts).some((value) => value !== 0),
      ),
  };
}

// ── Phases ──
export function addPhase(
  p: Proposal,
  optionIds: string[],
  id = newId(),
): { proposal: Proposal; id: string } {
  return {
    id,
    proposal: {
      ...p,
      phases: [
        ...p.phases,
        {
          id,
          name: "",
          deliverables: "",
          revisions: null,
          weeks: null,
          offsetWeeks: 0,
          optionIds,
          effort: [],
        },
      ],
    },
  };
}
export const setPhase = (
  p: Proposal,
  id: string,
  patch: Partial<Omit<ProposalPhase, "id" | "effort">>,
) => mapPhase(p, id, (phase) => ({ ...phase, ...patch }));
export function togglePhase(
  p: Proposal,
  id: string,
  optionId: string,
): Proposal {
  return mapPhase(p, id, (phase) => ({
    ...phase,
    optionIds: phase.optionIds.includes(optionId)
      ? phase.optionIds.filter((key) => key !== optionId)
      : p.options
          .map((option) => option.id)
          .filter((key) => key === optionId || phase.optionIds.includes(key)),
  }));
}
export function movePhase(p: Proposal, id: string, delta: -1 | 1): Proposal {
  const index = p.phases.findIndex((phase) => phase.id === id),
    next = index + delta;
  if (index < 0 || next < 0 || next >= p.phases.length) return p;
  const phases = [...p.phases];
  [phases[index], phases[next]] = [phases[next], phases[index]];
  return { ...p, phases };
}
/** Deleting a phase also removes the vendor costs attached to it. */
export const removePhase = (p: Proposal, id: string): Proposal => ({
  ...p,
  phases: p.phases.filter((phase) => phase.id !== id),
  expenses: p.expenses.filter((expense) => expense.phaseId !== id),
});

// ── People and roles ──
/** Add someone to a phase for one package, or bring back their existing row. A team member brings their current hourly cost. */
export function staffPhase(
  p: Proposal,
  phaseId: string,
  optionId: string,
  person: Person | null,
  hours: number | null = DEFAULT_PHASE_HOURS,
): { proposal: Proposal; rowId: string } {
  const phase = p.phases.find((item) => item.id === phaseId);
  const existing =
    person && phase?.effort.find((row) => row.personId === person.id);
  if (existing)
    return {
      rowId: existing.id,
      proposal: mapRow(p, phaseId, existing.id, (row) => ({
        ...row,
        hours: { ...row.hours, [optionId]: row.hours[optionId] || hours },
      })),
    };
  const rowId = newId();
  const row: ProposalEffort = {
    id: rowId,
    role: person ? person.title : "",
    personId: person?.id ?? null,
    costRateCents: person?.costRateCents ?? null,
    hours: { ...zeros(p), [optionId]: hours },
  };
  return {
    rowId,
    proposal: mapPhase(p, phaseId, (item) => ({
      ...item,
      effort: [...item.effort, row],
    })),
  };
}
export const setEffort = (
  p: Proposal,
  phaseId: string,
  rowId: string,
  patch: Partial<Omit<ProposalEffort, "id" | "hours">>,
) =>
  mapRow(p, phaseId, rowId, (row) => ({
    ...row,
    ...("costRateCents" in patch ? { rateSource: "custom" as const } : {}),
    ...patch,
  }));
export const setEffortHours = (
  p: Proposal,
  phaseId: string,
  rowId: string,
  optionId: string,
  hours: number | null,
) =>
  mapRow(p, phaseId, rowId, (row) => ({
    ...row,
    hours: {
      ...row.hours,
      [optionId]: hours == null ? null : Math.max(0, hours),
    },
  }));
/** Assigning a person replaces the role's rate with theirs when Team knows it. */
export function assignEffort(
  p: Proposal,
  phaseId: string,
  rowId: string,
  person: Person | null,
) {
  return mapRow(p, phaseId, rowId, (row) => ({
    ...row,
    personId: person?.id ?? null,
    role: row.role || person?.title || "",
    rateSource: person ? "team" : "custom",
    costRateCents: person ? (person.costRateCents ?? null) : row.costRateCents,
  }));
}
/** Leave a row out of one package; it disappears once no package uses it. */
export function removeEffort(
  p: Proposal,
  phaseId: string,
  rowId: string,
  optionId: string,
): Proposal {
  return mapPhase(p, phaseId, (phase) => ({
    ...phase,
    effort: phase.effort
      .map((row) =>
        row.id === rowId
          ? { ...row, hours: { ...row.hours, [optionId]: 0 } }
          : row,
      )
      .filter((row) => Object.values(row.hours).some((value) => value !== 0)),
  }));
}
/** Copy current Team hourly costs into every assigned row. Unassigned roles keep their entered rate. */
export function refreshRates(p: Proposal, people: Person[]): Proposal {
  const rate = <
    T extends { personId: string | null; costRateCents: number | null },
  >(
    row: T,
  ): T => {
    const person = people.find((item) => item.id === row.personId);
    return person
      ? {
          ...row,
          costRateCents: person.costRateCents ?? null,
          rateSource: "team",
        }
      : row;
  };
  return {
    ...p,
    phases: p.phases.map((phase) => ({
      ...phase,
      effort: phase.effort.map(rate),
    })),
    retainers: p.retainers.map((retainer) => ({
      ...retainer,
      effort: retainer.effort.map(rate),
    })),
  };
}

// ── Vendors and direct costs ──
export function addExpense(
  p: Proposal,
  phaseId: string | null,
  optionId: string,
  provider?: Person,
): { proposal: Proposal; id: string } {
  const id = newId();
  return {
    id,
    proposal: {
      ...p,
      expenses: [
        ...p.expenses,
        {
          id,
          name: provider?.title || provider?.name || "",
          supplier: provider?.name ?? "",
          phaseId,
          amounts: {
            ...zeros(p),
            [optionId]:
              provider?.rateSettings?.basis === "Flat fee"
                ? provider.rateSettings.amountCents
                : null,
          },
        },
      ],
    },
  };
}
export const setExpense = (
  p: Proposal,
  id: string,
  patch: Partial<Pick<ProposalExpense, "name" | "supplier">>,
) => mapExpense(p, id, (expense) => ({ ...expense, ...patch }));
export const setExpenseAmount = (
  p: Proposal,
  id: string,
  optionId: string,
  amountCents: number | null,
) =>
  mapExpense(p, id, (expense) => ({
    ...expense,
    amounts: { ...expense.amounts, [optionId]: amountCents },
  }));
export function removeExpense(
  p: Proposal,
  id: string,
  optionId: string,
): Proposal {
  return {
    ...p,
    expenses: p.expenses
      .map((expense) =>
        expense.id === id
          ? { ...expense, amounts: { ...expense.amounts, [optionId]: 0 } }
          : expense,
      )
      .filter((expense) =>
        Object.values(expense.amounts).some((value) => value !== 0),
      ),
  };
}

// ── Retainers ──
export function addRetainer(
  p: Proposal,
  id = newId(),
): { proposal: Proposal; id: string } {
  if (p.retainers.length >= PROPOSAL_RETAINER_LIMIT)
    return { proposal: p, id: p.retainers[p.retainers.length - 1].id };
  const target =
    p.options.find((option) => option.recommended)?.targetMarginPercent ??
    p.options[0]?.targetMarginPercent ??
    null;
  return {
    id,
    proposal: {
      ...p,
      retainers: [
        ...p.retainers,
        {
          id,
          name: `Retainer ${p.retainers.length + 1}`,
          summary: "",
          months: null,
          targetMarginPercent: target,
          priceCents: null,
          effort: [],
          expenses: [],
        },
      ],
    },
  };
}
export const setRetainer = (
  p: Proposal,
  id: string,
  patch: Partial<Omit<ProposalRetainer, "id" | "effort" | "expenses">>,
) => mapRetainer(p, id, (retainer) => ({ ...retainer, ...patch }));
export const removeRetainer = (p: Proposal, id: string): Proposal => ({
  ...p,
  retainers: p.retainers.filter((retainer) => retainer.id !== id),
});
export function staffRetainer(
  p: Proposal,
  id: string,
  person: Person | null,
  hours: number | null = 4,
): Proposal {
  return mapRetainer(p, id, (retainer) => {
    const existing =
      person && retainer.effort.find((row) => row.personId === person.id);
    if (existing)
      return {
        ...retainer,
        effort: retainer.effort.map((row) =>
          row.id === existing.id
            ? { ...row, hours: (row.hours ?? 0) + (hours ?? 0) }
            : row,
        ),
      };
    return {
      ...retainer,
      effort: [
        ...retainer.effort,
        {
          id: newId(),
          role: person?.title ?? "",
          personId: person?.id ?? null,
          costRateCents: person?.costRateCents ?? null,
          hours,
        },
      ],
    };
  });
}
export const setRetainerEffort = (
  p: Proposal,
  id: string,
  rowId: string,
  patch: Partial<ProposalRetainer["effort"][number]>,
) =>
  mapRetainer(p, id, (retainer) => ({
    ...retainer,
    effort: retainer.effort.map((row) =>
      row.id === rowId
        ? {
            ...row,
            ...("costRateCents" in patch
              ? { rateSource: "custom" as const }
              : {}),
            ...patch,
          }
        : row,
    ),
  }));
export function assignRetainerEffort(
  p: Proposal,
  id: string,
  rowId: string,
  person: Person | null,
) {
  return mapRetainer(p, id, (retainer) => ({
    ...retainer,
    effort: retainer.effort.map((row) =>
      row.id === rowId
        ? {
            ...row,
            personId: person?.id ?? null,
            role: row.role || person?.title || "",
            rateSource: person ? "team" : "custom",
            costRateCents: person
              ? (person.costRateCents ?? null)
              : row.costRateCents,
          }
        : row,
    ),
  }));
}
export const removeRetainerEffort = (p: Proposal, id: string, rowId: string) =>
  mapRetainer(p, id, (retainer) => ({
    ...retainer,
    effort: retainer.effort.filter((row) => row.id !== rowId),
  }));
export const addRetainerExpense = (
  p: Proposal,
  id: string,
  provider?: Person,
) =>
  mapRetainer(p, id, (retainer) => ({
    ...retainer,
    expenses: [
      ...retainer.expenses,
      {
        id: newId(),
        name: provider?.title || provider?.name || "",
        supplier: provider?.name ?? "",
        amountCents:
          provider?.rateSettings?.basis === "Flat fee"
            ? provider.rateSettings.amountCents
            : null,
      },
    ],
  }));
export const setRetainerExpense = (
  p: Proposal,
  id: string,
  expenseId: string,
  patch: Partial<ProposalRetainer["expenses"][number]>,
) =>
  mapRetainer(p, id, (retainer) => ({
    ...retainer,
    expenses: retainer.expenses.map((expense) =>
      expense.id === expenseId ? { ...expense, ...patch } : expense,
    ),
  }));
export const removeRetainerExpense = (
  p: Proposal,
  id: string,
  expenseId: string,
) =>
  mapRetainer(p, id, (retainer) => ({
    ...retainer,
    expenses: retainer.expenses.filter((expense) => expense.id !== expenseId),
  }));
