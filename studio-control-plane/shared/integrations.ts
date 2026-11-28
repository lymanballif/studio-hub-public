export type IntegrationProvider =
  | "quickbooks"
  | "mercury"
  | "toggl"
  | "granola";
/** Providers whose records are money: invoices, receipts, deposits. */
export const financeProviders = ["quickbooks", "mercury"] as const;
/** Providers whose records are time or meeting notes, imported through Helm's own commands. */
export const activityProviders = ["toggl", "granola"] as const;

/** Connected providers sync automatically at these Mountain Time wall-clock times. */
export const syncSchedule = {
  timezone: "America/Denver",
  times: ["08:00", "11:00", "15:00", "18:00"],
  label: "8 AM, 11 AM, 3 PM and 6 PM Mountain Time",
} as const;
export type ExternalEntity = "invoice" | "payment" | "transaction";

/** Provider data normalized for review. It is a cached copy, not a Helm business record. */
export interface ExternalRecord {
  provider: IntegrationProvider;
  entity: ExternalEntity;
  id: string;
  version: string;
  number: string;
  counterparty: string;
  date: string;
  dueDate: string | null;
  amountCents: number;
  balanceCents: number | null;
  currency: string;
  status: string;
  description: string;
  account: string;
  allocations: { externalInvoiceId: string; amountCents: number }[];
}

export interface ReviewedAllocation {
  externalInvoiceId: string;
  amountCents: number;
  invoiceId: string | null;
  imported: boolean;
}
export interface ReviewedRecord extends ExternalRecord {
  ignored: boolean;
  missing: boolean;
  review:
    | "New"
    | "Imported"
    | "Changed"
    | "Partly imported"
    | "Ignored"
    | "Missing"
    | "Unsupported";
  invoiceId: string | null;
  importedCents: number;
  allocationsReviewed: ReviewedAllocation[];
  notes: string[];
}

export interface BankAccountBalance {
  id: string;
  name: string;
  kind: string;
  currentBalanceCents: number;
  availableBalanceCents: number;
  currency: string;
  asOf: string;
}
export interface ConnectionStatus {
  credentialsSaved?: boolean;
  identityVerified?: boolean;
  sourceConfigured?: boolean;
  selectedSource?: string;
  syncState?: string;
  provider: IntegrationProvider;
  configured: boolean;
  connected: boolean;
  accountName: string;
  environment: string;
  connectedAt: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string;
  syncing: boolean;
  counts: Record<string, number>;
}
/** A Toggl time entry or Granola note, cached for review. Helm records are created only by an explicit import. */
export interface ActivityRecord {
  description?: string;
  start?: string;
  end?: string;
  billable?: boolean;
  tags?: string[];
  changed?: boolean;
  provider: "toggl" | "granola";
  kind: "time" | "note";
  id: string;
  version: string;
  date: string;
  title: string;
  /** Hours for time entries; zero for notes. */
  hours: number;
  /** Provider project or meeting owner, shown for context. */
  context: string;
  /** Plain text for imported notes, capped by the sync. */
  content: string;
  url: string;
  /** Helm person who connected the account. Only this person can import Toggl time. */
  ownerId: string;
  imported: boolean;
  ignored: boolean;
}

export interface IntegrationsResponse {
  mail?: {
    provider: string | null;
    configured: boolean;
    resendConfigured: boolean;
  };
  canConnect: boolean;
  canSync: boolean;
  connections: ConnectionStatus[];
  bankAccounts: BankAccountBalance[];
  redirectURI: string;
}
