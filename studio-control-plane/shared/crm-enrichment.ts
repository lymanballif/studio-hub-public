export const CRM_ENRICHMENT_FIELDS = [
  "website",
  "industry",
  "email",
  "phoneNumber",
  "title",
] as const;
export type CrmEnrichmentField = (typeof CRM_ENRICHMENT_FIELDS)[number];
export type CrmEnrichmentKind = "company" | "contact";
export interface CrmEnrichmentInput {
  kind: CrmEnrichmentKind;
  name: string;
  companyName?: string;
  website?: string;
  email?: string;
  recordId?: string;
  expectedRevision?: number;
  fields: CrmEnrichmentField[];
}
export interface CrmEnrichmentSource {
  id: string;
  url: string;
  title: string;
  text: string;
}
export interface CrmEnrichmentSuggestion {
  field: CrmEnrichmentField;
  value: string;
  sourceId: string;
  quote: string;
}
export interface CrmEnrichmentResult {
  provider: "Treg + OpenRouter" | "OpenRouter web search";
  checkedAt: string;
  match: "matched" | "ambiguous" | "not-found";
  suggestions: CrmEnrichmentSuggestion[];
  sources: Omit<CrmEnrichmentSource, "text">[];
  messages: string[];
}
export interface CrmEnrichmentStatus {
  enabled: boolean;
  canEnrich: boolean;
  canManage: boolean;
  tregConfigured: boolean;
  tregSource: "stored" | "environment" | "none";
  model: string;
}
export const CRM_ENRICHMENT_LABELS: Record<CrmEnrichmentField, string> = {
  website: "Company website",
  industry: "Industry",
  email: "Email address",
  phoneNumber: "Phone number",
  title: "Title at company",
};

/** Only public HTTPS pages can become research targets or clickable citations. */
export function publicResearchUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !host.includes(".") ||
      host.includes(":") ||
      /^\d[\d.]*$/.test(host) ||
      /(^|\.)(localhost|local|internal|test|example|invalid|onion)$/.test(host)
    )
      return null;
    if (
      [...url.searchParams.keys()].some((key) =>
        /token|secret|password|api.?key|signature|credential/i.test(key),
      )
    )
      return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}
