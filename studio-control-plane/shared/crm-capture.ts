import { canonicalCrmId } from "./crm-records.js";
import type { StudioState } from "./types.js";
export type CrmCaptureProvider =
  | "gmail"
  | "google-calendar"
  | "website"
  | "calcom";
export type CrmCaptureVisibility = "metadata" | "body";
export interface CrmCaptureRecord {
  id: string;
  revision: number;
  provider: CrmCaptureProvider;
  externalId: string;
  sourceEventId: string;
  kind: "email" | "meeting" | "inquiry";
  subject: string;
  content: string;
  email: string;
  name: string;
  company: string;
  participants: string[];
  occurredAt: string;
  receivedAt: string;
  direction: "inbound" | "outbound" | "unknown";
  meetingStatus: "scheduled" | "cancelled" | "completed" | null;
  meetingStartsAt: string | null;
  meetingEndsAt: string | null;
  sourceUrl: string;
  referrer: string;
  campaign: Record<string, string>;
  ownerId: string | null;
  responseDueAt: string | null;
  visibility: CrmCaptureVisibility;
  suppressed: boolean;
  suppressionReason: string;
  imported?: boolean;
  match?: {
    contactIds: string[];
    organizationIds: string[];
    ambiguous: boolean;
  };
}
export type CrmCaptureLookup = (id: string) => CrmCaptureRecord | undefined;
export interface CrmCaptureSelection {
  autoSync?: boolean;
  mailbox: string;
  labelIds: string[];
  calendarId: string;
  includeCalendar: boolean;
  visibility: CrmCaptureVisibility;
  internalDomains: string[];
  excludedEmails: string[];
  historyDays: number;
}
export interface CrmCaptureStatus {
  configured: boolean;
  connected: boolean;
  connecting: boolean;
  syncing: boolean;
  accountEmail: string;
  selection: CrmCaptureSelection;
  lastSuccessAt: string | null;
  lastError: string;
  nextRetryAt: string | null;
  nextSyncAt: string | null;
  autoSyncState: "off" | "scheduled" | "owner-unavailable" | "server-disabled";
  hasMore: boolean;
  canManage: boolean;
  redirectURI: string;
  labels: { id: string; name: string }[];
  calendars: { id: string; name: string }[];
  intake: {
    website: boolean;
    calcom: boolean;
    lastReceivedAt: string | null;
    lastError: string;
  };
}
export const DEFAULT_CAPTURE_SELECTION: CrmCaptureSelection = {
  autoSync: false,
  mailbox: "",
  labelIds: [],
  calendarId: "primary",
  includeCalendar: false,
  visibility: "metadata",
  internalDomains: [],
  excludedEmails: [],
  historyDays: 30,
};
export function captureMatches(
  state: StudioState,
  record: Pick<CrmCaptureRecord, "email" | "participants">,
) {
  const emails = new Set(
    [record.email, ...record.participants]
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
  const contacts = (state.contacts ?? []).filter((contact) =>
    [
      ...contact.emails,
      ...contact.affiliations.flatMap((link) => link.emails),
    ].some((email) => emails.has(email.toLowerCase())),
  );
  const organizationIds = [
    ...new Set(
      contacts.flatMap((contact) =>
        contact.affiliations
          .filter((link) => link.status === "Current")
          .map((link) =>
            canonicalCrmId(state, "organization", link.organizationId),
          ),
      ),
    ),
  ];
  const contactIds = [
    ...new Set(
      contacts.map((contact) => canonicalCrmId(state, "contact", contact.id)),
    ),
  ];
  return {
    contactIds,
    organizationIds,
    ambiguous: contactIds.length > 1 || organizationIds.length > 1,
  };
}
