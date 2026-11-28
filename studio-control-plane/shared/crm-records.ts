import type { Contact } from "./crm.js";
import type { Organization, Person, StudioState } from "./types.js";
import { canAccessFinance } from "./permissions.js";

export type CrmRecordKind = "contact" | "organization";
export const CRM_IMPORT_FIELDS = [
  "name",
  "email",
  "phoneNumber",
  "website",
  "industry",
  "notes",
  "organizationId",
] as const;
export type CrmImportField = (typeof CRM_IMPORT_FIELDS)[number];
export type CrmImportMapping = Partial<Record<CrmImportField, string>>;
export interface CrmImportRow {
  row: number;
  values: Partial<Record<CrmImportField, string>>;
  matchIds: string[];
  errors: string[];
  recordId: string | null;
}
export interface CrmImportBatch {
  id: string;
  revision: number;
  kind: CrmRecordKind;
  label: string;
  fingerprint: string;
  previewHash: string;
  status: "Preview" | "Committed" | "Cancelled";
  mapping: CrmImportMapping;
  rows: CrmImportRow[];
  createdAt: string;
  updatedAt: string;
  recordedBy: string;
  committedAt: string | null;
}
export interface CrmAlias {
  id: string;
  revision: number;
  kind: CrmRecordKind;
  canonicalId: string;
  duplicateId: string;
  status: "Active" | "Undone";
  reason: string;
  affectedHash: string;
  createdAt: string;
  recordedBy: string;
  undoneAt: string | null;
  undoneBy: string | null;
}
export interface CrmRecordsState {
  version: 1;
  revision: number;
  imports: CrmImportBatch[];
  aliases: CrmAlias[];
}
export interface CrmMergePreview {
  kind: CrmRecordKind;
  canonicalId: string;
  duplicateId: string;
  canonicalName: string;
  duplicateName: string;
  canonicalRevision: number;
  duplicateRevision: number;
  previewHash: string;
  conflicts: { field: string; canonical: unknown; duplicate: unknown }[];
  affectedCounts: Record<string, number>;
  preservedRecords: number;
}
export interface CrmUngroupPreview {
  id: string;
  kind: CrmRecordKind;
  canonicalId: string;
  duplicateId: string;
  canonicalName: string;
  duplicateName: string;
  aliasRevision: number;
  previewHash: string;
  changedSinceMerge: boolean;
  affectedCounts: Record<string, number>;
  preservedRecords: number;
  dependencies: string[];
}
export const emptyCrmRecords = (): CrmRecordsState => ({
  version: 1,
  revision: 0,
  imports: [],
  aliases: [],
});

export function canonicalCrmId(
  state: StudioState,
  kind: CrmRecordKind,
  id: string,
): string {
  const visited = new Set<string>();
  let current = id;
  while (!visited.has(current)) {
    visited.add(current);
    const alias = state.crmRecords?.aliases.find(
      (row) =>
        row.kind === kind &&
        row.status === "Active" &&
        row.duplicateId === current,
    );
    const directoryAlias = state.crmDirectoryAliases?.find(
      (row) => row.kind === kind && row.duplicateId === current,
    );
    if (!alias && !directoryAlias) return current;
    current = (alias ?? directoryAlias)!.canonicalId;
  }
  // Recovery validation rejects cycles. Read helpers never hang on unvalidated input.
  return id;
}
/** Read-only display values; writes must use the retained original contact and revision. */
export function crmContactDisplay(
  state: StudioState,
  contact: Contact,
): Contact {
  const ids = new Set(crmAliasIds(state, "contact", contact.id));
  const retained = [
    contact,
    ...(state.contacts ?? []).filter(
      (row) => row.id !== contact.id && ids.has(row.id),
    ),
  ];
  return {
    ...contact,
    emails: [...new Set(retained.flatMap((row) => row.emails))],
    phoneNumber: retained.find((row) => row.phoneNumber)?.phoneNumber ?? "",
    affiliations: retained.flatMap((row) => row.affiliations),
  };
}
/** Only IDs already present in this account's projection are disclosed. Merge notes/imports stay private. */
export function projectCrmDirectoryAliases(
  raw: StudioState,
  projected: StudioState,
): NonNullable<StudioState["crmDirectoryAliases"]> {
  const output: NonNullable<StudioState["crmDirectoryAliases"]> = [];
  for (const kind of ["contact", "organization"] as const) {
    const rows =
      kind === "contact" ? (projected.contacts ?? []) : projected.organizations;
    const ids = new Set(rows.map((row) => row.id));
    for (const row of rows) {
      const canonicalId = canonicalCrmId(raw, kind, row.id);
      if (canonicalId !== row.id && ids.has(canonicalId))
        output.push({ kind, canonicalId, duplicateId: row.id });
    }
  }
  return output;
}
export function crmAliasIds(
  state: StudioState,
  kind: CrmRecordKind,
  id: string,
): string[] {
  const canonical = canonicalCrmId(state, kind, id),
    rows = kind === "contact" ? (state.contacts ?? []) : state.organizations;
  return rows
    .filter((row) => canonicalCrmId(state, kind, row.id) === canonical)
    .map((row) => row.id);
}
export function visibleCrmRecords(
  state: StudioState,
  kind: "contact",
): Contact[];
export function visibleCrmRecords(
  state: StudioState,
  kind: "organization",
): Organization[];
export function visibleCrmRecords(
  state: StudioState,
  kind: CrmRecordKind,
): (Contact | Organization)[];
export function visibleCrmRecords(
  state: StudioState,
  kind: CrmRecordKind,
): (Contact | Organization)[] {
  return (
    kind === "contact" ? (state.contacts ?? []) : state.organizations
  ).filter((row) => canonicalCrmId(state, kind, row.id) === row.id);
}
/** Match either retained identity; displayed canonical records still retain their original field values. */
export function crmRecordMatches(
  state: StudioState,
  kind: CrmRecordKind,
  id: string,
  query: string,
): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  const ids = new Set(crmAliasIds(state, kind, id));
  return (
    kind === "contact" ? (state.contacts ?? []) : state.organizations
  ).some(
    (row) =>
      ids.has(row.id) && JSON.stringify(row).toLocaleLowerCase().includes(q),
  );
}
export function crmCompanyRecords(state: StudioState, id: string) {
  const ids = new Set(crmAliasIds(state, "organization", id));
  return {
    organizationIds: [...ids],
    contacts: visibleCrmRecords(state, "contact").filter((contact) =>
      crmAliasIds(state, "contact", contact.id).some((contactId) =>
        state.contacts
          ?.find((row) => row.id === contactId)
          ?.affiliations.some((link) => ids.has(link.organizationId)),
      ),
    ),
    opportunities: state.opportunities.filter((row) =>
      ids.has(row.organizationId),
    ),
    projects: state.projects.filter((row) => ids.has(row.clientId)),
    interactions: (state.interactions ?? []).filter(
      (row) => !!row.organizationId && ids.has(row.organizationId),
    ),
  };
}
export function projectCrmRecords(
  state: StudioState,
  actor: Person,
): CrmRecordsState | undefined {
  return canAccessFinance(actor) && state.crmRecords
    ? structuredClone(state.crmRecords)
    : undefined;
}

/** RFC-style quoted CSV with bounded input. Formula-looking values are preserved on import as literal text. */
export function parseCrmCsv(csv: string): {
  headers: string[];
  rows: string[][];
} {
  if (csv.length > 512_000) throw new Error("CSV files are limited to 512 KB");
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    afterQuote = false;
  const value = csv.replace(/^\uFEFF/, "");
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quoted) {
      if (char === '"') {
        if (value[index + 1] === '"') {
          cell += '"';
          index++;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else cell += char;
      continue;
    }
    if (char === '"') {
      if (cell || afterQuote) throw new Error("A CSV quote must start a field");
      quoted = true;
      continue;
    }
    if (char === "," || char === "\r" || char === "\n") {
      row.push(cell);
      cell = "";
      afterQuote = false;
      if (char !== ",") {
        if (char === "\r" && value[index + 1] === "\n") index++;
        if (row.some((item) => item.trim())) rows.push(row);
        row = [];
        if (rows.length > 501)
          throw new Error("Import at most 500 rows at a time");
      }
      continue;
    }
    if (afterQuote) {
      if (char === " " || char === "\t") continue;
      throw new Error("Unexpected text after a quoted CSV field");
    }
    cell += char;
  }
  if (quoted) throw new Error("A quoted CSV field was not closed");
  row.push(cell);
  if (row.some((item) => item.trim())) rows.push(row);
  if (!rows.length) throw new Error("Choose a CSV with a header row");
  const headers = rows.shift()!.map((header) => header.trim());
  if (
    headers.length > 30 ||
    headers.some((header) => !header || header.length > 200) ||
    new Set(headers).size !== headers.length
  )
    throw new Error("Use at most 30 unique, non-empty CSV headers");
  if (rows.length > 500) throw new Error("Import at most 500 rows at a time");
  if (rows.some((values) => values.length !== headers.length))
    throw new Error(
      "Each CSV row must have the same number of fields as its header",
    );
  return { headers, rows };
}
export function csvSafeCell(value: unknown): string {
  const text = value == null ? "" : String(value),
    safe = /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}
/** The export contains only currently visible canonical directory entries, with alias IDs for traceability. */
export function crmRecordsCsv(
  state: StudioState,
  kind: CrmRecordKind,
  options: { query?: string; ids?: string[] } = {},
): string {
  const selected = options.ids
    ? new Set(options.ids.map((id) => canonicalCrmId(state, kind, id)))
    : null;
  const rows = visibleCrmRecords(state, kind).filter(
    (row) =>
      (!selected || selected.has(row.id)) &&
      crmRecordMatches(state, kind, row.id, options.query ?? ""),
  );
  const headers =
    kind === "contact"
      ? [
          "id",
          "name",
          "email",
          "phoneNumber",
          "organizationIds",
          "notes",
          "retainedAliasIds",
        ]
      : ["id", "name", "website", "industry", "notes", "retainedAliasIds"];
  return [
    headers,
    ...rows.map((record) =>
      kind === "contact"
        ? [
            (record as Contact).id,
            record.name,
            (record as Contact).emails.join("; "),
            (record as Contact).phoneNumber,
            (record as Contact).affiliations
              .map((link) => link.organizationId)
              .join("; "),
            record.notes ?? "",
            crmAliasIds(state, kind, record.id)
              .filter((id) => id !== record.id)
              .join("; "),
          ]
        : [
            record.id,
            record.name,
            (record as Organization).website ?? "",
            (record as Organization).industry,
            record.notes ?? "",
            crmAliasIds(state, kind, record.id)
              .filter((id) => id !== record.id)
              .join("; "),
          ],
    ),
  ]
    .map((values) => values.map(csvSafeCell).join(","))
    .join("\r\n");
}
