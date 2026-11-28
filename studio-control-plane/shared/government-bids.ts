import { canAccessFinance } from "./permissions.js";
import type { Person } from "./types.js";

export const bidStages = [
  "Go / no-go",
  "Drafting",
  "In review",
  "Submitted",
  "Awarded",
] as const;
export type BidStage = (typeof bidStages)[number];
export const bidLifecycles = ["Open", "No-go", "Lost", "Withdrawn"] as const;
export interface GovernmentBid {
  id: string;
  name: string;
  agency: string;
  solicitation: string;
  solicitationUrl: string;
  stage: BidStage;
  lifecycle: (typeof bidLifecycles)[number];
  ownerId: string | null;
  contributorIds: string[];
  valueCents: number | null;
  currency: string;
  decisionDate: string | null;
  dueDate: string | null;
  openingDate: string | null;
  startDate: string | null;
  submittedDate: string | null;
  submissionEvidence: string;
  awardDate: string | null;
  awardEvidence: string;
  nextAction: string;
  blocker: string;
  notes: string;
  handoffNotes: string;
  checklist: { id: string; label: string; done: boolean }[];
  createdAt: string;
  updatedAt: string;
  revision: number;
}
export const canReadGovernmentBids = (person: Person) =>
  canAccessFinance(person);
export const canManageGovernmentBids = (person: Person) =>
  canReadGovernmentBids(person) &&
  ["Partner", "Operations"].includes(person.role);
export const bidReadiness = (bid: GovernmentBid) =>
  bid.checklist.length
    ? Math.round(
        (bid.checklist.filter((item) => item.done).length /
          bid.checklist.length) *
          100,
      )
    : null;
export const isActiveBid = (bid: GovernmentBid) =>
  bid.lifecycle === "Open" && bid.stage !== "Awarded";
export const bidDate = (bid: GovernmentBid) =>
  bid.stage === "Awarded"
    ? bid.startDate
    : bid.stage === "Submitted"
      ? bid.openingDate
      : bid.stage === "Go / no-go"
        ? (bid.decisionDate ?? bid.dueDate)
        : bid.dueDate;
export function bidAttention(bid: GovernmentBid, today: string) {
  if (!isActiveBid(bid)) return false;
  const date = bidDate(bid);
  return Boolean(bid.blocker.trim() || (date && date <= today));
}
/** Every group retains its currency and unknown count; government values never enter commercial calculations. */
export function bidValueGroups(bids: GovernmentBid[]) {
  return [...new Set(bids.map((bid) => bid.currency))]
    .sort()
    .map((currency) => {
      const rows = bids.filter((bid) => bid.currency === currency);
      return {
        currency,
        knownCents: rows.reduce((sum, bid) => sum + (bid.valueCents ?? 0), 0),
        unknown: rows.filter((bid) => bid.valueCents == null).length,
        known: rows.filter((bid) => bid.valueCents != null).length,
      };
    });
}
