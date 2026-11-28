import { rateOn } from "./person-rates.js";
import type { StudioState } from "./types.js";
export interface BillingRate {
  cents: number;
  currency: string;
}
export interface TimeSettings {
  defaultRate?: BillingRate | null;
  clientRates?: Record<string, BillingRate>;
  projectRates?: Record<string, BillingRate>;
  personProjectRates?: Record<string, BillingRate>;
  costRates?: { personId: string; from: string; cents: number | null }[];
}
export function timeRates(
  s: StudioState,
  personId: string,
  projectId: string | null,
  date: string,
) {
  const settings = s.timeSettings,
    person = s.people.find((p) => p.id === personId);
  const history = settings?.costRates
    ?.filter((r) => r.personId === personId && r.from <= date)
    .sort((a, b) => b.from.localeCompare(a.from));
  const project = s.projects.find((p) => p.id === projectId);
  const bill = projectId
    ? (settings?.personProjectRates?.[`${personId}:${projectId}`] ??
      settings?.projectRates?.[projectId] ??
      (project?.clientId ? settings?.clientRates?.[project.clientId] : null) ??
      settings?.defaultRate)
    : null;
  return {
    costRateCents: history?.length
      ? history[0].cents
      : person
        ? rateOn(person, date).costRateCents
        : undefined,
    costRateFallback: !history?.length,
    billRateCents: bill?.cents ?? null,
    billCurrency: bill?.currency ?? null,
  };
}
export const defaultBillable = (
  s: StudioState,
  projectId: string | null | undefined,
) =>
  Boolean(projectId) &&
  (s.projects.find((p) => p.id === projectId)?.billableByDefault ?? true);
