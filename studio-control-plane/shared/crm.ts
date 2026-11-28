import {
  canonicalCrmId,
  crmAliasIds,
  crmContactDisplay,
  visibleCrmRecords,
} from "./crm-records.js";
import type { Organization, StudioState } from "./types.js";
import type { ClientPriority } from "./client-segmentation.js";

export const RELATIONSHIP_STATUSES = ["Potential", "Active", "Past"] as const;
export const COMPANY_STATUSES = RELATIONSHIP_STATUSES;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];
export const RELATIONSHIP_TYPES = [
  "Client / prospect",
  "Studio partner",
  "Referral partner",
  "Industry connection",
] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];
export interface RelationshipFields {
  relationshipTypes?: RelationshipType[];
  relationshipStatus?: CompanyStatus | null;
  relationshipOwnerId?: string | null;
  nextFollowUpOn?: string | null;
  nextFollowUp?: string;
  relationshipNotes?: string;
}
export function matchesRelationshipTypes(
  record: RelationshipFields,
  types: readonly RelationshipType[],
  unset = false,
): boolean {
  return unset
    ? !record.relationshipTypes?.length
    : !types.length ||
        types.some((type) => record.relationshipTypes?.includes(type));
}
export interface ContactAffiliation {
  id: string;
  organizationId: string;
  title: string;
  emails: string[];
  status: "Current" | "Past";
  startedOn: string | null;
  endedOn: string | null;
}
export interface Contact extends RelationshipFields {
  priority?: ClientPriority | null;
  id: string;
  name: string;
  emails: string[];
  phoneNumber: string;
  notes: string;
  affiliations: ContactAffiliation[];
  revision: number;
}
export const contactName = (contact: Contact) =>
  contact.name.trim() || "Unnamed contact";
export const contactEmail = (contact: Contact) =>
  contact.emails[0] ||
  contact.affiliations
    .filter((link) => link.status === "Current")
    .flatMap((link) => link.emails)[0] ||
  "";
export function companyContacts(
  state: StudioState,
  organizationId: string,
  includePast = false,
): Contact[] {
  const companyIds = new Set(
    crmAliasIds(state, "organization", organizationId),
  );
  return visibleCrmRecords(state, "contact")
    .map((contact) => crmContactDisplay(state, contact))
    .filter((contact) =>
      contact.affiliations.some(
        (link) =>
          companyIds.has(link.organizationId) &&
          (includePast || link.status === "Current"),
      ),
    );
}
export function primaryCompanyContact(
  state: StudioState,
  company: Organization,
): Contact | undefined {
  return companyContacts(state, company.id).find(
    (contact) =>
      contact.id ===
      canonicalCrmId(state, "contact", company.primaryContactId ?? ""),
  );
}

export const RELATIONSHIP_VIEWS = [
  "My relationships",
  "Needs follow-up",
  "High priority",
  "Studio partners",
  "Referral partners",
  "Industry connections",
  "Past relationships",
  "All",
] as const;
export function savedRelationshipView(
  value: string | null,
  company = false,
): string {
  if (value === "Past clients") return "Past relationships";
  return value &&
    (
      [
        ...RELATIONSHIP_VIEWS,
        ...(company ? ["Cold to revive", "Data cleanup"] : []),
      ] as readonly string[]
    ).includes(value)
    ? value
    : "All";
}
export function relationshipPresetType(
  view: string,
): RelationshipType | undefined {
  return view === "Studio partners"
    ? "Studio partner"
    : view === "Referral partners"
      ? "Referral partner"
      : view === "Industry connections"
        ? "Industry connection"
        : undefined;
}
