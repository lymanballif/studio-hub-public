import type { Person, StudioState } from "./types.js";
import type { ProposalOfferSource } from "./proposal-offer.js";
import {
  effortIncluded,
  optionSchedule,
  type ScheduledPhase,
} from "./proposals.js";
import { weekStart } from "./calculations.js";

export type HandoffStaffStatus = "assign" | "needs-access" | "unfilled";
export interface HandoffStaffRow {
  personId: string | null;
  name: string;
  role: string;
  hours: number;
  status: HandoffStaffStatus;
}
export interface HandoffPhase {
  name: string;
  startWeek: number;
  endWeek: number;
  startDate: string | null;
  dueDate: string | null;
  staffing: HandoffStaffRow[];
}

const addDays = (date: string, days: number) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const round = (value: number) => Math.round(value * 100) / 100;

/** A phase runs from the Monday of its first week to the Friday of its last, counted from the proposal's start week. */
export function handoffPhaseDates(
  startDate: string | null,
  startWeek: number,
  endWeek: number,
) {
  if (!startDate || endWeek <= startWeek)
    return { startDate: null, dueDate: null };
  const base = weekStart(startDate);
  return {
    startDate: addDays(base, startWeek * 7),
    dueDate: addDays(base, endWeek * 7 - 3),
  };
}

/**
 * The team plan behind an authorized offer. Offers stay client-safe and carry no people, so the plan is read from the
 * proposal itself, and only while that proposal is still at the revision the offer was prepared from: a later edit could
 * change who works on what without changing the agreed terms.
 */
export function proposalHandoffStaffing(
  state: StudioState,
  source: ProposalOfferSource,
):
  | { available: true; phases: HandoffPhase[] }
  | { available: false; reason: string } {
  const proposal = state.proposals?.find(
    (item) => item.id === source.proposalId,
  );
  if (!proposal)
    return {
      available: false,
      reason:
        "The source proposal is no longer available, so its team plan cannot be imported.",
    };
  if (proposal.revision !== source.proposalRevision)
    return {
      available: false,
      reason:
        "The proposal changed after this offer was prepared, so its team plan may not match. Add the phases, then staff the project by hand.",
    };
  const schedule = optionSchedule(proposal, source.optionId).phases;
  if (schedule.length !== source.phases.length)
    return {
      available: false,
      reason:
        "The proposal phases no longer match this offer. Staff the project by hand.",
    };
  const phases = schedule.map((scheduled, index) => {
    const frozen = source.phases[index]!;
    return phaseHandoff(state.people, source.optionId, source.startDate, {
      ...scheduled,
      startWeek: frozen.startWeek,
      endWeek: frozen.endWeek,
    });
  });
  return { available: true, phases };
}

export function phaseHandoff(
  people: Person[],
  optionId: string,
  startDate: string | null,
  { phase, startWeek, endWeek }: ScheduledPhase,
): HandoffPhase {
  const rows = new Map<string, HandoffStaffRow>();
  for (const effort of phase.effort) {
    const hours = effort.hours[optionId] ?? 0;
    if (!effortIncluded(effort, optionId) || !(hours > 0)) continue;
    const person = effort.personId
      ? people.find((item) => item.id === effort.personId)
      : undefined;
    const status: HandoffStaffStatus =
      !person || person.active === false
        ? "unfilled"
        : person.type === "Employee"
          ? "assign"
          : "needs-access";
    const role =
      effort.role.trim() || person?.title?.trim() || "Unassigned role";
    const key = status === "unfilled" ? `role:${role}` : `person:${person!.id}`;
    const row = rows.get(key);
    if (row) {
      row.hours = round(row.hours + hours);
      if (!row.role.split(", ").includes(role))
        row.role = `${row.role}, ${role}`;
    } else
      rows.set(key, {
        personId: status === "unfilled" ? null : person!.id,
        name: status === "unfilled" ? "" : person!.name,
        role,
        hours: round(hours),
        status,
      });
  }
  return {
    name: phase.name,
    startWeek,
    endWeek,
    ...handoffPhaseDates(startDate, startWeek, endWeek),
    staffing: [...rows.values()],
  };
}
