import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Contact } from "../shared/crm.js";
import type { Organization, Person, StudioState } from "../shared/types.js";
import { canAccessFinance } from "../shared/permissions.js";
import { publicResearchUrl } from "../shared/crm-enrichment.js";
import {
  canonicalCrmId,
  crmAliasIds,
  emptyCrmRecords,
  parseCrmCsv,
  type CrmImportBatch,
  type CrmImportField,
  type CrmImportMapping,
  type CrmImportRow,
  type CrmMergePreview,
  type CrmRecordKind,
  type CrmUngroupPreview,
} from "../shared/crm-records.js";
import {
  crmRecordsSchemas,
  crmRecordsStateSchema,
} from "./crm-records-schemas.js";
import {
  crmAliasTransition,
  crmImportTransition,
} from "../shared/crm-state.js";

type Fail = (message: string, status?: number) => never;
type Payload = Record<string, unknown>;
const defaultFail: Fail = (message) => {
  throw new Error(message);
};
const normalized = (value: string) =>
  value
    .trim()
    .toLocaleLowerCase()
    .replace(/[\s\p{P}]+/gu, "");
const emailList = (value = "") => [
  ...new Set(
    value
      .split(/[;,]/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  ),
];
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && !Array.isArray(item) && typeof item === "object"
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
}
const hash = (value: unknown) =>
  createHash("sha256").update(stable(value)).digest("hex");
const recordRows = (
  state: StudioState,
  kind: CrmRecordKind,
): (Contact | Organization)[] =>
  kind === "contact" ? (state.contacts ?? []) : state.organizations;
const record = (
  state: StudioState,
  kind: CrmRecordKind,
  id: string,
  fail: Fail,
) =>
  recordRows(state, kind).find((row) => row.id === id) ??
  fail("CRM identity was not found", 404);

function mapCsv(
  csv: string,
  mapping: CrmImportMapping,
  kind: CrmRecordKind,
  fail: Fail,
): CrmImportRow["values"][] {
  let parsed: ReturnType<typeof parseCrmCsv>;
  try {
    parsed = parseCrmCsv(csv);
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : "The CSV could not be read",
    );
  }
  const allowed =
    kind === "contact"
      ? ["name", "email", "phoneNumber", "notes", "organizationId"]
      : ["name", "website", "industry", "notes"];
  for (const [field, header] of Object.entries(mapping))
    if (!allowed.includes(field) || !parsed.headers.includes(header))
      fail(`Choose an available ${kind} column for ${field}`);
  if (new Set(Object.values(mapping)).size !== Object.values(mapping).length)
    fail("Map each CSV column to one field");
  return parsed.rows.map((values) =>
    Object.fromEntries(
      Object.entries(mapping).map(([field, header]) => {
        const value = values[parsed.headers.indexOf(header)].trim();
        if (value.length > 12000)
          fail("CSV fields are limited to 12,000 characters");
        return [field, value];
      }),
    ),
  );
}
function rowIssues(
  state: StudioState,
  kind: CrmRecordKind,
  values: CrmImportRow["values"],
): string[] {
  const errors: string[] = [];
  if (!values.name || values.name.length > 200)
    errors.push("A name of 1–200 characters is required");
  if ((values.phoneNumber?.length ?? 0) > 100)
    errors.push("Phone numbers are limited to 100 characters");
  if ((values.industry?.length ?? 0) > 200)
    errors.push("Industry is limited to 200 characters");
  const emails = emailList(values.email);
  if (
    emails.length > 20 ||
    emails.some(
      (value) => !z.string().email().max(320).safeParse(value).success,
    )
  )
    errors.push("Use valid email addresses, separated by semicolons");
  if (values.website && !publicResearchUrl(values.website))
    errors.push("Use a public HTTPS company website");
  if (
    values.organizationId &&
    !state.organizations.some((row) => row.id === values.organizationId)
  )
    errors.push("The company ID was not found");
  if (
    kind === "organization" &&
    ["email", "phoneNumber", "organizationId"].some(
      (field) => values[field as CrmImportField],
    )
  )
    errors.push("Company imports accept name, website, industry and notes");
  return errors;
}
function matchingIds(
  state: StudioState,
  kind: CrmRecordKind,
  values: CrmImportRow["values"],
): string[] {
  const name = normalized(values.name ?? ""),
    addresses = new Set(emailList(values.email));
  let website = "";
  try {
    if (values.website)
      website = new URL(values.website).hostname
        .toLowerCase()
        .replace(/^www\./, "");
  } catch {
    /* Validation reports invalid URLs. */
  }
  return [
    ...new Set(
      recordRows(state, kind)
        .filter((row) => {
          if (name && normalized(row.name) === name) return true;
          if (kind === "contact") {
            const contact = row as Contact;
            return [
              ...contact.emails,
              ...contact.affiliations.flatMap((link) => link.emails),
            ].some((email) => addresses.has(email.toLowerCase()));
          }
          try {
            return (
              !!website &&
              !!(row as Organization).website &&
              new URL((row as Organization).website!).hostname
                .toLowerCase()
                .replace(/^www\./, "") === website
            );
          } catch {
            return false;
          }
        })
        .map((row) => canonicalCrmId(state, kind, row.id)),
    ),
  ]
    .sort()
    .slice(0, 1000);
}
export function previewCrmImport(
  state: StudioState,
  kind: CrmRecordKind,
  rows: CrmImportRow["values"][],
): CrmImportRow[] {
  return rows.map((values, index) => {
    const errors = rowIssues(state, kind, values),
      ownEmails = new Set(emailList(values.email));
    if (
      rows.some(
        (other, otherIndex) =>
          index !== otherIndex &&
          ((!!values.name &&
            normalized(other.name ?? "") === normalized(values.name)) ||
            emailList(other.email).some((email) => ownEmails.has(email)) ||
            (kind === "organization" &&
              !!values.website &&
              other.website?.trim().toLowerCase() ===
                values.website.trim().toLowerCase())),
      )
    )
      errors.push(
        "Another CSV row may be the same identity; review it separately",
      );
    return {
      row: index + 2,
      values,
      matchIds: matchingIds(state, kind, values),
      errors,
      recordId: null,
    };
  });
}
const importHash = (fingerprint: string, rows: CrmImportRow[]) =>
  hash({ fingerprint, rows: rows.map(({ recordId: _id, ...row }) => row) });

type GraphRecord = { collection: string; id: string; value: unknown };
function graphRecords(state: StudioState): GraphRecord[] {
  const output: GraphRecord[] = [];
  function scan(value: unknown, collection: string, depth: number) {
    if (depth > 4 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const row of value)
        if (row && typeof row === "object" && typeof row.id === "string")
          output.push({ collection, id: row.id, value: row });
      return;
    }
    for (const [key, item] of Object.entries(value))
      scan(item, `${collection}.${key}`, depth + 1);
  }
  for (const [key, value] of Object.entries(state))
    if (!["crmRecords", "activities"].includes(key)) scan(value, key, 0);
  return output;
}
function refersTo(value: unknown, ids: Set<string>): boolean {
  if (typeof value === "string") return ids.has(value);
  if (Array.isArray(value)) return value.some((item) => refersTo(item, ids));
  return (
    !!value &&
    typeof value === "object" &&
    Object.values(value).some((item) => refersTo(item, ids))
  );
}
function affectedRecords(
  state: StudioState,
  kind: CrmRecordKind,
  canonicalId: string,
  duplicateId: string,
) {
  const ids = new Set([
      ...crmAliasIds(state, kind, canonicalId),
      ...crmAliasIds(state, kind, duplicateId),
    ]),
    all = graphRecords(state),
    found = new Map<string, GraphRecord>();
  // Follow retained record links transitively so later delivery, commercial or source edits invalidate undo.
  for (let pass = 0; pass < 20; pass++) {
    let changed = false;
    for (const row of all)
      if (
        !found.has(`${row.collection}:${row.id}`) &&
        refersTo(row.value, ids)
      ) {
        found.set(`${row.collection}:${row.id}`, row);
        ids.add(row.id);
        changed = true;
      }
    if (!changed) break;
  }
  const records = [...found.values()].sort((a, b) =>
    `${a.collection}:${a.id}`.localeCompare(`${b.collection}:${b.id}`),
  );
  const affectedCounts: Record<string, number> = {};
  for (const row of records)
    affectedCounts[row.collection] = (affectedCounts[row.collection] ?? 0) + 1;
  return { records, affectedCounts, fingerprint: hash(records) };
}
export function previewCrmMerge(
  state: StudioState,
  kind: CrmRecordKind,
  canonicalId: string,
  duplicateId: string,
  fail: Fail = defaultFail,
): CrmMergePreview {
  if (canonicalId === duplicateId) fail("Choose two different identities");
  const canonical = record(state, kind, canonicalId, fail),
    duplicate = record(state, kind, duplicateId, fail);
  if (canonicalCrmId(state, kind, canonicalId) !== canonicalId)
    fail("Choose the canonical directory identity as the destination");
  if (canonicalCrmId(state, kind, duplicateId) !== duplicateId)
    fail("This duplicate is already grouped under a canonical identity");
  const affected = affectedRecords(state, kind, canonicalId, duplicateId);
  const fields = new Set([
    ...Object.keys(canonical),
    ...Object.keys(duplicate),
  ]);
  const conflicts = [...fields]
    .filter(
      (field) =>
        !["id", "revision"].includes(field) &&
        stable((canonical as unknown as Payload)[field]) !==
          stable((duplicate as unknown as Payload)[field]),
    )
    .map((field) => ({
      field,
      canonical: (canonical as unknown as Payload)[field] ?? null,
      duplicate: (duplicate as unknown as Payload)[field] ?? null,
    }));
  const base = {
    kind,
    canonicalId,
    duplicateId,
    canonicalName: canonical.name,
    duplicateName: duplicate.name,
    canonicalRevision: canonical.revision ?? 1,
    duplicateRevision: duplicate.revision ?? 1,
    conflicts,
    affectedCounts: affected.affectedCounts,
    preservedRecords: affected.records.length,
  };
  return {
    ...base,
    previewHash: hash({ ...base, affectedHash: affected.fingerprint }),
  };
}
export function previewCrmUngroup(
  state: StudioState,
  aliasId: string,
  fail: Fail = defaultFail,
): CrmUngroupPreview {
  const alias =
    state.crmRecords?.aliases.find((row) => row.id === aliasId) ??
    fail("Duplicate group not found", 404);
  if (alias.status !== "Active")
    fail("This duplicate grouping has already been undone", 409);
  const canonical = record(state, alias.kind, alias.canonicalId, fail),
    duplicate = record(state, alias.kind, alias.duplicateId, fail);
  const affected = affectedRecords(
    state,
    alias.kind,
    alias.canonicalId,
    alias.duplicateId,
  );
  const aliases = state.crmRecords?.aliases ?? [],
    position = aliases.findIndex((row) => row.id === alias.id);
  const groupIds = new Set([
    ...crmAliasIds(state, alias.kind, alias.canonicalId),
    ...crmAliasIds(state, alias.kind, alias.duplicateId),
  ]);
  // Undo later groupings first. Array order, not wall-clock equality, establishes the recorded sequence.
  const dependencies = aliases
    .slice(position + 1)
    .filter(
      (other) =>
        other.status === "Active" &&
        other.kind === alias.kind &&
        (groupIds.has(other.canonicalId) || groupIds.has(other.duplicateId)),
    )
    .map((row) => row.id);
  return {
    id: alias.id,
    kind: alias.kind,
    canonicalId: alias.canonicalId,
    duplicateId: alias.duplicateId,
    canonicalName: canonical.name,
    duplicateName: duplicate.name,
    aliasRevision: alias.revision,
    previewHash: affected.fingerprint,
    changedSinceMerge: affected.fingerprint !== alias.affectedHash,
    affectedCounts: affected.affectedCounts,
    preservedRecords: affected.records.length,
    dependencies,
  };
}

export function authorizeCrmRecordsAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: Payload,
  fail: Fail,
): boolean {
  if (!action.startsWith("crm.records.")) return false;
  if (!canAccessFinance(actor))
    fail(
      "An active internal Partner with finance access is required for CRM record operations",
      403,
    );
  const schema = crmRecordsSchemas[action as keyof typeof crmRecordsSchemas];
  if (!schema) fail("Unknown CRM records action", 400);
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    fail(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  const input = parsed.data as Payload;
  if (typeof input.canonicalId === "string") {
    record(state, input.kind as CrmRecordKind, input.canonicalId, fail);
    record(
      state,
      input.kind as CrmRecordKind,
      input.duplicateId as string,
      fail,
    );
  }
  if (
    input.id &&
    action.startsWith("crm.records.import.") &&
    !state.crmRecords?.imports.some((row) => row.id === input.id)
  )
    fail("Import preview not found", 404);
  if (
    input.id &&
    action.startsWith("crm.records.alias.undo") &&
    !state.crmRecords?.aliases.some((row) => row.id === input.id)
  )
    fail("Duplicate group not found", 404);
  return true;
}

export function validateCrmRecordsState(
  state: StudioState,
  fail: Fail = defaultFail,
): void {
  if (!state.crmRecords) return;
  const parsed = crmRecordsStateSchema.safeParse(state.crmRecords);
  if (!parsed.success)
    fail(
      `Invalid CRM record operations: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
    );
  const data = state.crmRecords;
  for (const rows of [data.imports, data.aliases]) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
      fail("Duplicate CRM record operation id");
    for (const row of rows)
      if (!state.people.some((person) => person.id === row.recordedBy))
        fail("CRM operation recording person was not found");
  }
  if (
    new Set(data.imports.map((batch) => batch.fingerprint)).size !==
    data.imports.length
  )
    fail("Duplicate CSV import fingerprint");
  const active = data.aliases.filter((alias) => alias.status === "Active");
  if (
    new Set(active.map((alias) => `${alias.kind}:${alias.duplicateId}`))
      .size !== active.length
  )
    fail("An identity cannot have two canonical destinations");
  for (const alias of data.aliases) {
    record(state, alias.kind, alias.canonicalId, fail);
    record(state, alias.kind, alias.duplicateId, fail);
    if (alias.canonicalId === alias.duplicateId)
      fail("An identity cannot alias itself");
    const visited = new Set<string>();
    let current = alias.duplicateId;
    while (true) {
      if (visited.has(current))
        fail("CRM duplicate grouping cannot contain a cycle");
      visited.add(current);
      const next = active.find(
        (row) => row.kind === alias.kind && row.duplicateId === current,
      );
      if (!next) break;
      current = next.canonicalId;
    }
    if (
      (alias.status === "Active" && (alias.undoneAt || alias.undoneBy)) ||
      (alias.status === "Undone" && (!alias.undoneAt || !alias.undoneBy))
    )
      fail("Duplicate grouping undo metadata must match its status");
    if (
      alias.undoneBy &&
      !state.people.some((person) => person.id === alias.undoneBy)
    )
      fail("Undo recording person was not found");
  }
  for (const batch of data.imports) {
    if (
      batch.fingerprint !==
      hash({
        kind: batch.kind,
        mapping: batch.mapping,
        values: batch.rows.map((row) => row.values),
      })
    )
      fail("CSV import content does not match its fingerprint");
    if (new Set(batch.rows.map((row) => row.row)).size !== batch.rows.length)
      fail("Duplicate CSV row numbers");
    if (batch.previewHash !== importHash(batch.fingerprint, batch.rows))
      fail("CSV preview content does not match its review hash");
    if (
      (batch.status === "Committed" && !batch.committedAt) ||
      (batch.status !== "Committed" && batch.committedAt)
    )
      fail("Import status must match its commit timestamp");
    if (
      new Set(batch.rows.flatMap((row) => (row.recordId ? [row.recordId] : [])))
        .size !== batch.rows.filter((row) => row.recordId).length
    )
      fail("CSV rows cannot create the same identity twice");
    for (const row of batch.rows) {
      if (row.recordId) {
        if (batch.status !== "Committed")
          fail("An uncommitted CSV row cannot own a CRM identity");
        record(state, batch.kind, row.recordId, fail);
      }
      for (const id of row.matchIds) record(state, batch.kind, id, fail);
    }
  }
}

function createImportedRecord(
  state: StudioState,
  batch: CrmImportBatch,
  row: CrmImportRow,
): string {
  const id = `crm-import-${hash([batch.fingerprint, row.row]).slice(0, 32)}`,
    v = row.values;
  if (recordRows(state, batch.kind).some((record) => record.id === id))
    throw new Error("Imported CRM identity already exists");
  if (batch.kind === "contact") {
    const contact: Contact = {
      id,
      name: v.name!,
      emails: emailList(v.email),
      phoneNumber: v.phoneNumber ?? "",
      notes: v.notes ?? "",
      revision: 1,
      affiliations: v.organizationId
        ? [
            {
              id: `affiliation-${hash([id, v.organizationId]).slice(0, 32)}`,
              organizationId: v.organizationId,
              title: "",
              emails: [],
              status: "Current",
              startedOn: null,
              endedOn: null,
            },
          ]
        : [],
    };
    state.contacts ??= [];
    state.contacts.push(contact);
  } else {
    const company: Organization = {
      id,
      name: v.name!,
      website: v.website || undefined,
      industry: v.industry ?? "",
      contactName: "",
      email: "",
      color: "#bccbab",
      notes: v.notes ?? "",
      revision: 1,
      primaryContactId: null,
    };
    state.organizations.push(company);
  }
  return id;
}

export function applyCrmRecordsAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  fail: Fail,
  at: Date | string,
): {
  result: Record<string, unknown>;
  projectId: null;
  text: string;
  audience: "finance";
} | null {
  if (!action.startsWith("crm.records.")) return null;
  authorizeCrmRecordsAction(state, actor, action, (raw ?? {}) as Payload, fail);
  const input = crmRecordsSchemas[
      action as keyof typeof crmRecordsSchemas
    ].parse(raw) as Payload,
    current = state.crmRecords ?? emptyCrmRecords();
  if (input.expectedRecordsRevision !== current.revision)
    fail(
      "CRM record review changed. Refresh and review the current preview.",
      409,
    );
  const timestamp = (typeof at === "string" ? new Date(at) : at).toISOString(),
    working: StudioState = {
      ...state,
      crmRecords: structuredClone(current),
      contacts: structuredClone(state.contacts ?? []),
      organizations: structuredClone(state.organizations),
    },
    data = working.crmRecords!;
  let result: Payload = {},
    changed = true;
  if (action === "crm.records.import.preview") {
    const kind = input.kind as CrmRecordKind,
      mapping = input.mapping as CrmImportMapping,
      values = mapCsv(input.csv as string, mapping, kind, fail);
    const fingerprint = hash({ kind, mapping, values }),
      existing = data.imports.find(
        (batch) => batch.fingerprint === fingerprint,
      );
    if (existing) {
      const rows = previewCrmImport(working, kind, values),
        nextHash = importHash(fingerprint, rows);
      if (existing.status === "Preview" && nextHash !== existing.previewHash) {
        existing.rows = rows;
        existing.previewHash = nextHash;
        existing.updatedAt = timestamp;
        existing.revision++;
        result = { id: existing.id, status: existing.status, refreshed: true };
      } else {
        result = { id: existing.id, status: existing.status, repeated: true };
        changed = false;
      }
    } else {
      if (data.imports.length >= 100)
        fail(
          "The workspace has reached its limit of 100 retained import previews",
        );
      const rows = previewCrmImport(working, kind, values),
        batch: CrmImportBatch = {
          id: randomUUID(),
          revision: 1,
          kind,
          label: input.label as string,
          fingerprint,
          previewHash: importHash(fingerprint, rows),
          status: "Preview",
          mapping,
          rows,
          createdAt: timestamp,
          updatedAt: timestamp,
          recordedBy: actor.id,
          committedAt: null,
        };
      data.imports.push(batch);
      result = {
        id: batch.id,
        cleanRows: rows.filter(
          (row) => !row.errors.length && !row.matchIds.length,
        ).length,
        reviewRows: rows.filter(
          (row) => row.errors.length || row.matchIds.length,
        ).length,
      };
    }
  } else if (action.startsWith("crm.records.import.")) {
    const batch = data.imports.find((row) => row.id === input.id)!;
    if (batch.revision !== input.expectedBatchRevision)
      fail("This import preview changed. Review it again.", 409);
    const nextStatus =
      crmImportTransition(
        batch.status,
        action.endsWith(".cancel") ? "cancel" : "commit",
      ) ?? fail("This import is already committed or cancelled", 409);
    if (action.endsWith(".cancel")) {
      batch.status = nextStatus;
      batch.updatedAt = timestamp;
      batch.revision++;
      result = { id: batch.id };
    } else {
      const reviewed = previewCrmImport(
        working,
        batch.kind,
        batch.rows.map((row) => row.values),
      );
      if (
        input.previewHash !== batch.previewHash ||
        importHash(batch.fingerprint, reviewed) !== batch.previewHash
      )
        fail(
          "The matching records changed. Create a new preview before importing.",
          409,
        );
      const selected = input.createRows as number[],
        rows = selected.map(
          (number) =>
            reviewed.find((row) => row.row === number) ??
            fail("A selected CSV row was not found"),
        );
      if (rows.some((row) => row.errors.length || row.matchIds.length))
        fail(
          "Only clean unmatched rows can be created; review matched identities separately",
        );
      for (const row of rows)
        batch.rows.find((item) => item.row === row.row)!.recordId =
          createImportedRecord(working, batch, row);
      batch.status = nextStatus;
      batch.committedAt = timestamp;
      batch.updatedAt = timestamp;
      batch.revision++;
      result = {
        id: batch.id,
        createdIds: batch.rows.flatMap((row) =>
          row.recordId ? [row.recordId] : [],
        ),
        created: rows.length,
      };
    }
  } else if (action === "crm.records.alias.preview") {
    result = {
      preview: previewCrmMerge(
        working,
        input.kind as CrmRecordKind,
        input.canonicalId as string,
        input.duplicateId as string,
        fail,
      ),
    };
    changed = false;
  } else if (action === "crm.records.alias.merge") {
    const kind = input.kind as CrmRecordKind,
      canonicalId = input.canonicalId as string,
      duplicateId = input.duplicateId as string,
      preview = previewCrmMerge(working, kind, canonicalId, duplicateId, fail);
    if (
      preview.previewHash !== input.previewHash ||
      preview.canonicalRevision !== input.canonicalRevision ||
      preview.duplicateRevision !== input.duplicateRevision
    )
      fail(
        "The identities or related history changed. Review a new duplicate preview.",
        409,
      );
    if (data.aliases.length >= 2000)
      fail(
        "The workspace has reached its limit of 2,000 retained duplicate group records",
      );
    const alias = {
      id: randomUUID(),
      revision: 1,
      kind,
      canonicalId,
      duplicateId,
      status: "Active" as const,
      reason: input.reason as string,
      affectedHash: affectedRecords(working, kind, canonicalId, duplicateId)
        .fingerprint,
      createdAt: timestamp,
      recordedBy: actor.id,
      undoneAt: null,
      undoneBy: null,
    };
    data.aliases.push(alias);
    result = {
      id: alias.id,
      canonicalId,
      duplicateId,
      preservedRecords: preview.preservedRecords,
    };
  } else if (action === "crm.records.alias.undo.preview") {
    const preview = previewCrmUngroup(working, input.id as string, fail);
    if (preview.aliasRevision !== input.expectedAliasRevision)
      fail("This duplicate grouping changed. Review it again.", 409);
    result = { preview };
    changed = false;
  } else if (action === "crm.records.alias.undo") {
    const alias = data.aliases.find((row) => row.id === input.id)!;
    if (alias.revision !== input.expectedAliasRevision)
      fail("This duplicate grouping changed. Review it again.", 409);
    const nextStatus =
      crmAliasTransition(alias.status, "undo") ??
      fail("This duplicate grouping changed. Review it again.", 409);
    const preview = previewCrmUngroup(working, alias.id, fail);
    if (input.previewHash !== preview.previewHash)
      fail(
        "A retained identity or related record changed. Review the current history before undoing.",
        409,
      );
    // Do not break a later group that now depends on this one.
    if (preview.dependencies.length)
      fail("A later duplicate group depends on this grouping", 409);
    alias.status = nextStatus;
    alias.undoneAt = timestamp;
    alias.undoneBy = actor.id;
    alias.revision++;
    result = {
      id: alias.id,
      canonicalId: alias.canonicalId,
      restoredDirectoryId: alias.duplicateId,
    };
  }
  if (changed) {
    data.revision++;
    validateCrmRecordsState(working, fail);
    state.crmRecords = data;
    state.contacts = working.contacts;
    state.organizations = working.organizations;
  }
  return {
    result: {
      ...result,
      recordsRevision: changed ? data.revision : current.revision,
    },
    projectId: null,
    text: action.endsWith(".preview")
      ? "Reviewed CRM records"
      : "Updated CRM records",
    audience: "finance",
  };
}
