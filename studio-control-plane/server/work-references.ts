import { createHash, randomUUID } from "node:crypto";
import { domainId } from "./domain-ids.js";
import type { StudioState } from "../shared/types.js";
import {
  canonicalReference,
  clientCodeSuggestions,
  normalizeClientCode,
  validClientCode,
  type WorkKind,
} from "../shared/work-references.js";
export interface ReferenceRegistry {
  studioId: string;
  counters: Record<WorkKind, number>;
  entries: {
    kind: WorkKind;
    id: string;
    reference: string;
    tombstone: boolean;
  }[];
  clientCodes: { code: string; organizationId: string; retired: boolean }[];
  manifest: { kind: string; id: string; reference: string }[];
  recovery?: {
    requiresReferenceReconciliation: boolean;
    operationId: string;
    sourceBackup: string;
    restoredAt: string;
    cutoff: string;
    sourceRevision?: number;
    plannedEvidenceHash?: string;
    receipt?: { evidenceHash: string; operator: string; reconciledAt: string };
  };
}
const kinds = ["project", "deliverable", "task", "agreement"] as const;
const rows = (s: StudioState, kind: WorkKind) =>
  kind === "project"
    ? s.projects
    : kind === "deliverable"
      ? s.deliverables
      : kind === "task"
        ? s.assignments
        : (s.agreements ?? []);
export function assertAllocationAvailable(s: StudioState) {
  if (s.workReferenceRegistry?.recovery?.requiresReferenceReconciliation)
    throw new Error(
      "Reference recovery is incomplete. Reconcile the latest same-studio allocation evidence before creating work or reserving client codes.",
    );
}
export function initializeWorkReferences(s: StudioState) {
  if (s.workReferenceRegistry) {
    s.schemaVersion = Math.max(s.schemaVersion ?? 1, 10);
    return;
  }
  s.studio.id ??= domainId();
  s.workReferenceRegistry = {
    studioId: s.studio.id,
    counters: { project: 0, deliverable: 0, task: 0, agreement: 0 },
    entries: [],
    clientCodes: [],
    manifest: [],
  };
  synchronizeWorkReferences(s);
  for (const item of [...s.organizations].sort((a, b) =>
    a.id.localeCompare(b.id),
  )) {
    const code =
      item.code ??
      clientCodeSuggestions(
        item.name,
        s.workReferenceRegistry.clientCodes.map((c) => c.code),
      )[0];
    if (code) reserveClientCode(s, item.id, code);
  }
  s.schemaVersion = Math.max(s.schemaVersion ?? 1, 10);
}
export function reserveClientCode(
  s: StudioState,
  organizationId: string,
  value: string,
) {
  assertAllocationAvailable(s);
  const registry = s.workReferenceRegistry!;
  const code = normalizeClientCode(value);
  if (!validClientCode(code))
    throw new Error(
      "Use three or four ASCII letters. INT and SYS are reserved.",
    );
  const taken = registry.clientCodes.find((c) => c.code === code);
  if (taken && taken.organizationId !== organizationId)
    throw new Error("Code unavailable. Choose another code.");
  for (const c of registry.clientCodes)
    if (c.organizationId === organizationId) c.retired = c.code !== code;
  if (!taken)
    registry.clientCodes.push({ code, organizationId, retired: false });
  else taken.retired = false;
  const company = s.organizations.find((c) => c.id === organizationId);
  if (company) company.code = code;
  return code;
}
export function synchronizeWorkReferences(s: StudioState) {
  const registry = s.workReferenceRegistry;
  if (!registry) {
    initializeWorkReferences(s);
    return;
  }
  const existing = new Map(
    registry.entries.map((e) => [`${e.kind}:${e.id}`, e]),
  );
  for (const kind of kinds) {
    const live = rows(s, kind),
      ids = new Set(live.map((r) => r.id));
    for (const entry of registry.entries.filter((e) => e.kind === kind))
      entry.tombstone = !ids.has(entry.id);
    for (const record of [...live].sort((a, b) => a.id.localeCompare(b.id))) {
      let entry = existing.get(`${kind}:${record.id}`);
      if (!entry && registry.recovery?.requiresReferenceReconciliation)
        continue;
      if (!entry) {
        assertAllocationAvailable(s);
        if (!Number.isSafeInteger(registry.counters[kind] + 1))
          throw new Error("The reference sequence is exhausted");
        const reference = canonicalReference(kind, ++registry.counters[kind]);
        entry = { kind, id: record.id, reference, tombstone: false };
        registry.entries.push(entry);
        existing.set(`${kind}:${record.id}`, entry);
        registry.manifest.push({ kind, id: record.id, reference });
      }
      record.reference = entry.reference;
    }
  }
  s.schemaVersion = Math.max(s.schemaVersion ?? 1, 10);
}
export function validateWorkReferences(s: StudioState) {
  const r = s.workReferenceRegistry;
  if (!r) {
    if ((s.schemaVersion ?? 1) >= 10)
      throw new Error("Missing public reference registry");
    return;
  }
  if (r.studioId !== s.studio.id)
    throw new Error("Reference registry belongs to a different studio");
  const refs = new Set<string>(),
    ids = new Set<string>(),
    codes = new Set<string>(),
    entries = new Map(r.entries.map((e) => [`${e.kind}:${e.id}`, e]));
  for (const e of r.entries) {
    const key = `${e.kind}:${e.id}`;
    if (
      refs.has(e.reference) ||
      ids.has(key) ||
      !kinds.includes(e.kind) ||
      !new RegExp(`^${canonicalReference(e.kind, 1)[0]}-[0-9]{4,}$`).test(
        e.reference,
      ) ||
      !Number.isSafeInteger(Number(e.reference.slice(2))) ||
      Number(e.reference.slice(2)) < 1 ||
      r.counters[e.kind] < Number(e.reference.slice(2))
    )
      throw new Error("Invalid or duplicate reference reservation");
    refs.add(e.reference);
    ids.add(key);
  }
  for (const kind of kinds) {
    if (!Number.isSafeInteger(r.counters[kind]) || r.counters[kind] < 0)
      throw new Error("Invalid reference counter");
    for (const record of rows(s, kind)) {
      const entry = entries.get(`${kind}:${record.id}`);
      if (
        !(entry && entry.reference === record.reference && !entry.tombstone) &&
        !(
          r.recovery?.requiresReferenceReconciliation &&
          record.reference === undefined &&
          !entry
        )
      )
        throw new Error("Missing public reference reservation");
    }
  }
  for (const c of r.clientCodes) {
    if (!validClientCode(c.code) || codes.has(c.code))
      throw new Error("Invalid client code reservation");
    codes.add(c.code);
  }
  for (const c of s.organizations)
    if (
      c.code &&
      !r.clientCodes.some(
        (r) => r.code === c.code && r.organizationId === c.id && !r.retired,
      )
    )
      throw new Error("Missing client code reservation");
}
export interface RegistryEvidence {
  format: "helm-reference-evidence";
  studioId: string;
  exportedAt: string;
  revision: number;
  registry: ReferenceRegistry;
}
export function referenceEvidence(
  s: StudioState,
  now = new Date(),
): RegistryEvidence {
  initializeWorkReferences(s);
  if (s.workReferenceRegistry!.recovery?.requiresReferenceReconciliation)
    throw new Error(
      "A recovering database cannot supply the latest allocation history",
    );
  return {
    format: "helm-reference-evidence",
    studioId: s.studio.id!,
    exportedAt: now.toISOString(),
    revision: s.revision,
    registry: structuredClone(s.workReferenceRegistry!),
  };
}
export function reconcileReferences(
  s: StudioState,
  e: RegistryEvidence,
  operator: string,
  now = new Date(),
) {
  const r = s.workReferenceRegistry!,
    recovery = r.recovery;
  if (!recovery) throw new Error("No reference recovery is pending");
  const hash = createHash("sha256").update(JSON.stringify(e)).digest("hex");
  if (!recovery.requiresReferenceReconciliation) {
    if (recovery.receipt?.evidenceHash !== hash)
      throw new Error("This recovery already used different evidence");
    return recovery.receipt;
  }
  if (recovery.plannedEvidenceHash && recovery.plannedEvidenceHash !== hash)
    throw new Error(
      "Use the trusted allocation export recorded for this planned restore",
    );
  if (e.registry.recovery?.requiresReferenceReconciliation)
    throw new Error(
      "Evidence from an unreconciled restore is not complete allocation history",
    );
  if (
    e.format !== "helm-reference-evidence" ||
    e.studioId !== r.studioId ||
    e.registry.studioId !== r.studioId
  )
    throw new Error("Recovery requires allocation evidence from this studio");
  if (
    !Number.isFinite(Date.parse(e.exportedAt)) ||
    e.exportedAt < recovery.cutoff ||
    !Number.isSafeInteger(e.revision) ||
    e.revision < (recovery.sourceRevision ?? 1)
  )
    throw new Error("Allocation evidence does not cover the recovery cutoff");
  // The operator supplies a complete, trusted export, never an acknowledgement or a lone maximum.
  if (!e.registry.entries || !e.registry.clientCodes || !e.registry.counters)
    throw new Error("Allocation evidence is incomplete");
  const candidate = structuredClone(s),
    target = candidate.workReferenceRegistry!;
  for (const old of r.entries)
    if (
      !e.registry.entries.some(
        (x) =>
          x.kind === old.kind &&
          x.id === old.id &&
          x.reference === old.reference,
      )
    )
      throw new Error("Evidence is missing existing reference history");
  for (const old of r.clientCodes)
    if (
      !e.registry.clientCodes.some(
        (x) => x.code === old.code && x.organizationId === old.organizationId,
      )
    )
      throw new Error("Evidence is missing client code history");
  target.entries = structuredClone(e.registry.entries).map((x) => ({
    ...x,
    tombstone: !rows(s, x.kind).some((record) => record.id === x.id),
  }));
  target.manifest = [
    ...new Map(
      [...r.manifest, ...e.registry.manifest].map((item) => [
        `${item.kind}:${item.id}`,
        item,
      ]),
    ).values(),
  ];
  target.clientCodes = structuredClone(e.registry.clientCodes).map((c) => ({
    ...c,
    retired:
      s.organizations.find((o) => o.id === c.organizationId)?.code !== c.code,
  }));
  for (const kind of kinds)
    target.counters[kind] = Math.max(
      r.counters[kind],
      e.registry.counters[kind],
    );
  for (const kind of kinds)
    for (const record of rows(candidate, kind)) {
      const issued = target.entries.find(
        (e) => e.kind === kind && e.id === record.id,
      );
      if (!issued)
        throw new Error("Evidence is missing a restored record identity");
      record.reference = issued.reference;
    }
  validateWorkReferences(candidate);
  for (const kind of kinds)
    for (const record of rows(s, kind))
      record.reference = rows(candidate, kind).find(
        (row) => row.id === record.id,
      )!.reference;
  Object.assign(r, target);
  r.recovery!.requiresReferenceReconciliation = false;
  r.recovery!.receipt = {
    evidenceHash: hash,
    operator,
    reconciledAt: now.toISOString(),
  };
  return r.recovery!.receipt;
}
