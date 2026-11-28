import type { Proposal } from "./proposals.js";
export const recoveryFields = [
  "name",
  "organizationId",
  "opportunityId",
  "ownerId",
  "brief",
  "outcome",
  "exclusions",
  "responsibilities",
  "assumptions",
  "questions",
  "startDate",
  "contingencyPercent",
  "costBasis",
  "budgetCents",
  "budgetSource",
  "budgetCovers",
  "options",
  "phases",
  "expenses",
  "retainers",
] as const;
export type RecoveryField = (typeof recoveryFields)[number];
export interface ProposalRecovery {
  base: Proposal;
  draft: Proposal;
  savedAt: string;
}
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export function proposalRecoveryChanges(
  recovery: ProposalRecovery,
  current: Proposal,
) {
  return recoveryFields
    .filter((field) => !equal(recovery.base[field], recovery.draft[field]))
    .map((field) => ({
      field,
      conflict:
        !equal(recovery.base[field], current[field]) &&
        !equal(recovery.draft[field], current[field]),
      before: recovery.base[field],
      local: recovery.draft[field],
      current: current[field],
    }));
}
/** Explicitly selected fields only. Preserve newest revision, snapshots and every unselected field. */
export function reapplyProposalRecovery(
  recovery: ProposalRecovery,
  current: Proposal,
  selected: RecoveryField[],
): Proposal {
  const result = structuredClone(current);
  for (const field of recoveryFields)
    if (selected.includes(field))
      Object.assign(result, {
        [field]: structuredClone(recovery.draft[field]),
      });
  return result;
}
