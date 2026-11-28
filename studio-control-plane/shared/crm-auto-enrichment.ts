export type CrmAutoEnrichmentProfileStatus =
  | "queued"
  | "running"
  | "matched"
  | "needs-identity"
  | "ambiguous"
  | "not-found"
  | "budget-limited"
  | "error"
  | "pending-cost";

export interface CrmAutoEnrichmentSettings {
  enabled: boolean;
  ownerId: string | null;
  dailyBudgetUsd: number;
  rolling30DayBudgetUsd: number;
}

export interface CrmAutoEnrichmentStatus extends CrmAutoEnrichmentSettings {
  connected: boolean;
  dailyUsedUsd: number;
  rolling30DayUsedUsd: number;
  pausedUntil: string | null;
  pauseReason: string | null;
  pending: number;
  running: number;
  failed: number;
}

export interface CrmAutoEnrichmentProfile {
  contactId: string;
  status: CrmAutoEnrichmentProfileStatus;
  checkedAt: string | null;
  provider: "Treg" | null;
  servedBy: string | null;
  callId: string | null;
  fullName: string | null;
  title: string | null;
  company: string | null;
  companyDomain: string | null;
  linkedinUrl: string | null;
  location: string | null;
  appliedFields: string[];
  reason: string | null;
  retryAvailable: boolean;
}
