import { crmAliasIds } from "./crm-records.js";
import { relationshipFreshness } from "./crm-state.js";
import type {
  Audience,
  Opportunity,
  Organization,
  StudioState,
} from "./types.js";
import type { Contact } from "./crm.js";
import { companyContacts } from "./crm.js";

export const INTERACTION_KINDS = [
  "Call",
  "Meeting",
  "Email",
  "Note",
  "Event",
] as const;
export const OPPORTUNITY_STAGES = [
  "Unknown",
  "Discovery",
  "Scoping",
  "Proposal out",
  "Agreement",
] as const;
export const OPPORTUNITY_LIFECYCLES = [
  "Active",
  "Paused",
  "Won",
  "Abandoned",
  "Lost",
  "Declined",
  "Historical",
] as const;
export const isClosedOpportunityLifecycle = (value: string) =>
  ["Abandoned", "Lost", "Declined"].includes(value);
export const LOSS_REASONS = [
  "Budget",
  "Timing",
  "Went elsewhere",
  "No response",
  "Not a fit",
  "Other",
] as const;
export interface Interaction {
  id: string;
  kind: (typeof INTERACTION_KINDS)[number];
  occurredOn: string;
  organizationId: string | null;
  contactIds: string[];
  opportunityId: string | null;
  projectId: string | null;
  summary: string;
  authorId: string;
  audience: Audience;
  revision: number;
}
export interface RelationshipSettings {
  revision: number;
  highDays: number;
  mediumDays: number;
  coldDays: number;
}
export const DEFAULT_RELATIONSHIP_SETTINGS: RelationshipSettings = {
  revision: 1,
  highDays: 14,
  mediumDays: 45,
  coldDays: 120,
};
export function relationshipDate(value: string, zone: string): string {
  return value.length === 10
    ? value
    : new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(value));
}
export const openOpportunities = (state: StudioState, companyId: string) =>
  state.opportunities.filter(
    (o) =>
      crmAliasIds(state, "organization", companyId).includes(
        o.organizationId,
      ) && ["Active", "Paused"].includes(o.lifecycle),
  );
/** Only explicitly recorded conversations affect relationship staleness. Notes and commerce do not. */
export function lastTouchedOn(
  state: StudioState,
  companyId: string,
): string | null {
  return (
    (state.interactions ?? [])
      .filter(
        (i) =>
          !!i.organizationId &&
          crmAliasIds(state, "organization", companyId).includes(
            i.organizationId,
          ) &&
          i.kind !== "Note" &&
          i.occurredOn <= state.studio.today,
      )
      .map((i) => i.occurredOn)
      .sort()
      .at(-1) ?? null
  );
}
export function lastCommercialActivityOn(
  state: StudioState,
  companyId: string,
): string | null {
  const projects = new Set(
    state.projects
      .filter((p) =>
        crmAliasIds(state, "organization", companyId).includes(p.clientId),
      )
      .map((p) => p.id),
  );
  const opportunities = new Set(
    state.opportunities
      .filter((o) =>
        crmAliasIds(state, "organization", companyId).includes(
          o.organizationId,
        ),
      )
      .map((o) => o.id),
  );
  return (
    [
      ...state.offers
        .filter((o) => opportunities.has(o.opportunityId))
        .flatMap((o) =>
          [o.issuedAt, o.authorizedAt]
            .filter((d): d is string => !!d)
            .map((d) => relationshipDate(d, state.studio.timezone)),
        ),
      ...state.invoices
        .filter(
          (i) =>
            projects.has(i.projectId) && ["Issued", "Paid"].includes(i.status),
        )
        .map((i) => i.issueDate),
    ]
      .filter((d) => d <= state.studio.today)
      .sort()
      .at(-1) ?? null
  );
}
export function effectiveFollowUp(state: StudioState, company: Organization) {
  const companyIds = crmAliasIds(state, "organization", company.id);
  const own = state.organizations
    .filter((row) => companyIds.includes(row.id) && row.nextFollowUpOn)
    .map((row) => ({
      date: row.nextFollowUpOn!,
      text: row.nextFollowUp || "Relationship follow-up",
      opportunityId: null as string | null,
      ownerId: row.relationshipOwnerId ?? null,
    }));
  return (
    [
      ...own,
      ...state.opportunities
        .filter(
          (o) =>
            crmAliasIds(state, "organization", company.id).includes(
              o.organizationId,
            ) &&
            o.lifecycle === "Active" &&
            o.nextActionDate,
        )
        .map((o) => ({
          date: o.nextActionDate!,
          text: o.nextAction || o.name,
          opportunityId: o.id,
          ownerId: o.ownerId,
        })),
    ].sort((a, b) => a.date.localeCompare(b.date))[0] ?? null
  );
}
export function daysSince(day: string, today: string): number {
  return Math.max(
    0,
    Math.floor((Date.parse(today) - Date.parse(day)) / 86400000),
  );
}
export function relationshipAttention(
  state: StudioState,
  company: Organization,
): string[] {
  const reasons: string[] = [],
    follow = effectiveFollowUp(state, company);
  if (follow && follow.date < state.studio.today)
    reasons.push("Overdue follow-up");
  if (
    state.opportunities.some(
      (o) =>
        crmAliasIds(state, "organization", company.id).includes(
          o.organizationId,
        ) &&
        o.lifecycle === "Active" &&
        !o.nextActionDate,
    )
  )
    reasons.push("Opportunity needs a date");
  if (company.relationshipStatus !== "Past" || company.nextFollowUpOn) {
    const touched = lastTouchedOn(state, company.id),
      settings = state.relationshipSettings ?? DEFAULT_RELATIONSHIP_SETTINGS;
    const threshold =
      company.priority === "High"
        ? settings.highDays
        : company.priority === "Low / Cold"
          ? settings.coldDays
          : settings.mediumDays;
    const freshness = relationshipFreshness(
      touched,
      state.studio.today,
      threshold,
    );
    if (freshness === "unknown") reasons.push("No conversation recorded");
    else if (freshness === "stale") reasons.push("Relationship is stale");
  }
  if (
    company.relationshipStatus === "Active" &&
    !companyContacts(state, company.id).length
  )
    reasons.push("No current contact");
  return reasons;
}
export function cleanupReasons(
  state: StudioState,
  company: Organization,
): string[] {
  return [
    !company.category && "Category not set",
    !company.primaryContactId && "Primary contact not set",
    !company.industry.trim() && "Industry not set",
    /tag review/i.test(company.notes ?? "") && "Tag review",
  ].filter((s): s is string => !!s);
}
const normalizedName = (value: string) =>
  value
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
const genericDomains = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "outlook.com",
  "yahoo.com",
  "icloud.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "live.com",
]);
export function emailDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().split("@")[1];
  return domain && !genericDomains.has(domain) ? domain : null;
}
export function matchingCompanies(
  state: StudioState,
  name: string,
  email: string,
  code = "",
): Organization[] {
  const domain = emailDomain(email);
  return state.organizations.filter(
    (o) =>
      (!!name.trim() && normalizedName(o.name) === normalizedName(name)) ||
      (!!code && o.code?.toUpperCase() === code.toUpperCase()) ||
      (!!domain &&
        [
          o.email,
          ...companyContacts(state, o.id).flatMap((c) =>
            c.affiliations
              .filter(
                (a) => a.organizationId === o.id && a.status === "Current",
              )
              .flatMap((a) => a.emails),
          ),
        ].some((e) => emailDomain(e) === domain)),
  );
}
export const stageAge = (opportunity: Opportunity, today: string) =>
  opportunity.stageEnteredOn
    ? daysSince(opportunity.stageEnteredOn, today)
    : null;

/** Strategic fields require a newer reader; legacy records stay unclassified. */
export function hasStrategicRelationships(state: StudioState): boolean {
  return (
    state.organizations.some((o) => o.relationshipTypes !== undefined) ||
    (state.contacts ?? []).some((c) =>
      [
        "relationshipTypes",
        "relationshipStatus",
        "priority",
        "relationshipOwnerId",
        "nextFollowUpOn",
        "nextFollowUp",
      ].some((key) => Object.hasOwn(c, key)),
    ) ||
    (state.interactions ?? []).some((i) => i.organizationId === null)
  );
}
export function contactLastTouchedOn(
  state: StudioState,
  contactId: string,
): string | null {
  return (
    (state.interactions ?? [])
      .filter(
        (i) =>
          i.contactIds.some((id) =>
            crmAliasIds(state, "contact", contactId).includes(id),
          ) &&
          i.kind !== "Note" &&
          i.occurredOn <= state.studio.today,
      )
      .map((i) => i.occurredOn)
      .sort()
      .at(-1) ?? null
  );
}
/** Read grouped commitments together while keeping the original editable target and owner explicit. */
export function effectiveContactFollowUp(
  state: StudioState,
  contact: Contact,
): {
  targetId: string;
  date: string | null;
  text: string;
  ownerId: string | null;
} | null {
  const ids = new Set(crmAliasIds(state, "contact", contact.id));
  return (
    (state.contacts ?? [])
      .filter(
        (row) =>
          ids.has(row.id) && (row.nextFollowUpOn || row.nextFollowUp?.trim()),
      )
      .map((row) => ({
        targetId: row.id,
        date: row.nextFollowUpOn ?? null,
        text: row.nextFollowUp || "Contact follow-up",
        ownerId: row.relationshipOwnerId ?? null,
      }))
      .sort(
        (a, b) =>
          (a.date ?? "9999").localeCompare(b.date ?? "9999") ||
          a.targetId.localeCompare(b.targetId),
      )[0] ?? null
  );
}
export function contactAttention(
  state: StudioState,
  contact: Contact,
): string[] {
  const reasons: string[] = [],
    ids = new Set(crmAliasIds(state, "contact", contact.id));
  const grouped = (state.contacts ?? []).filter((row) => ids.has(row.id)),
    followUp = effectiveContactFollowUp(state, contact);
  if (followUp?.date && followUp.date < state.studio.today)
    reasons.push("Overdue follow-up");
  if (
    grouped.some(
      (row) => row.relationshipStatus !== "Past" || row.nextFollowUpOn,
    )
  ) {
    const last = contactLastTouchedOn(state, contact.id),
      settings = state.relationshipSettings ?? DEFAULT_RELATIONSHIP_SETTINGS;
    const threshold =
      contact.priority === "High"
        ? settings.highDays
        : contact.priority === "Low / Cold"
          ? settings.coldDays
          : settings.mediumDays;
    const freshness = relationshipFreshness(
      last,
      state.studio.today,
      threshold,
    );
    if (freshness === "unknown") reasons.push("No conversation recorded");
    else if (freshness === "stale") reasons.push("Relationship is stale");
  }
  return reasons;
}
