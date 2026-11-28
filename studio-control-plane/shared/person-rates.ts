import type { Person } from "./types.js";
export const relationships = [
  "Internal contractor",
  "External contractor",
  "Vendor",
  "Employee",
] as const;
export type Relationship = (typeof relationships)[number];
export interface RateSettings {
  basis:
    | "Monthly salary"
    | "Day rate"
    | "Yearly salary"
    | "Hourly rate"
    | "Flat fee";
  amountCents: number | null;
  hoursPerWeek: number;
  weeksPerYear: number;
  hoursPerDay: number;
  feeHours: number | null;
  annualTeamCostCents: number;
}
export const relationshipOf = (person: Person): Relationship =>
  person.relationship ??
  (person.type === "Contractor" ? "External contractor" : "Employee");
export const isInternalRelationship = (relationship: Relationship) =>
  relationship === "Internal contractor" || relationship === "Employee";
export function loadedRate(
  relationship: Relationship,
  rate: RateSettings,
): number | null {
  if (rate.amountCents == null) return null;
  const annualHours = rate.hoursPerWeek * rate.weeksPerYear;
  if (!(annualHours > 0) || !(rate.hoursPerDay > 0)) return null;
  let base: number;
  switch (rate.basis) {
    case "Monthly salary":
      base = (rate.amountCents * 12) / annualHours;
      break;
    case "Yearly salary":
      base = rate.amountCents / annualHours;
      break;
    case "Day rate":
      base = rate.amountCents / rate.hoursPerDay;
      break;
    case "Hourly rate":
      base = rate.amountCents;
      break;
    case "Flat fee":
      if (!(rate.feeHours && rate.feeHours > 0)) return null;
      base = rate.amountCents / rate.feeHours;
      break;
  }
  const overhead = isInternalRelationship(relationship)
    ? rate.annualTeamCostCents / annualHours
    : 0;
  return Math.round(base + overhead);
}

export interface DatedRate {
  from: string;
  to: string | null;
  relationship: Relationship;
  settings: RateSettings;
  costRateCents: number | null;
  recordedBy: string;
  recordedAt: string;
}
export function rateOn(
  person: Person,
  date = person.rateAsOf ?? new Date().toISOString().slice(0, 10),
) {
  const entry = person.rateHistory
    ?.filter((r) => r.from <= date && (!r.to || date < r.to))
    .sort((a, b) => b.from.localeCompare(a.from))[0];
  return entry
    ? {
        costRateCents: entry.costRateCents,
        settings: entry.settings,
        relationship: entry.relationship,
      }
    : {
        costRateCents: person.rateSettings
          ? loadedRate(relationshipOf(person), person.rateSettings)
          : (person.costRateCents ?? null),
        settings: person.rateSettings,
        relationship: relationshipOf(person),
      };
}
