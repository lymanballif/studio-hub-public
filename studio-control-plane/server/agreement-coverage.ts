import { retainerUsage } from "../shared/retainer-usage.js";
import { validateCommercialReferences } from "./commercial-validation.js";
import { createHash, randomUUID } from "node:crypto";
import type { StudioState, Person } from "../shared/types.js";
import { canAccessFinance } from "../shared/permissions.js";
import { effectiveCoverage } from "../shared/agreement-coverage.js";
import { parseCommandInput } from "./commands.js";
import {
  initialCoverageStatus,
  coverageTransition,
  allocationTransition,
} from "../shared/coverage-state-machine.js";
type Fail = (message: string, status?: number) => never;
const uuid = () => randomUUID();
export interface EffortPreviewInput {
  periodId: string;
  groupKind: "project" | "deliverable";
  groupId: string;
  replace: boolean;
  taskIds?: string[];
}
export function effortPreview(s: StudioState, input: EffortPreviewInput) {
  const p = s.servicePeriods?.find((p) => p.id === input.periodId);
  if (!p || !p.planningOpen) throw new Error("Choose an open service period");
  const all = s.assignments.filter(
    (t) =>
      s.projects.find((p) => p.id === t.projectId)?.status === "Active" &&
      !t.abandoned &&
      t.status !== "Done" &&
      (input.groupKind === "project"
        ? t.projectId === input.groupId
        : t.deliverableId === input.groupId) &&
      effectiveCoverage(s, t.id).some(
        (c) => c.agreementId === p.agreementId && c.versionId === p.versionId,
      ),
  );
  const tasks = all.filter(
    (t) => !input.taskIds || input.taskIds.includes(t.id),
  );
  if (
    input.taskIds &&
    input.taskIds.some((id) => !tasks.some((t) => t.id === id))
  )
    throw new Error("Task membership or coverage changed. Refresh the preview");
  const rows = tasks.map((t) => {
    const existing = (s.effortAllocations ?? []).filter(
      (a) => a.taskId === t.id && a.status !== "superseded",
    );
    const allocated = existing.reduce((n, a) => n + a.hours, 0);
    if (
      t.remainingHours !== null &&
      allocated > t.remainingHours + 0.00001 &&
      !input.replace
    )
      throw new Error(
        "An existing split exceeds remaining effort. Review a replacement preview",
      );
    return {
      id: t.id,
      title: t.title,
      reference: t.reference,
      remainingHours: t.remainingHours,
      existing,
      proposedHours:
        t.remainingHours === null
          ? null
          : input.replace
            ? t.remainingHours
            : Math.max(0, t.remainingHours - allocated),
    };
  });
  const usage = retainerUsage(s, p.id);
  const capacityHours =
    usage.supported && p.allowanceHours !== null
      ? p.allowanceHours + (p.carryoverHours ?? 0) + p.authorizedExcessHours
      : null;
  const retainedHours = (s.effortAllocations ?? [])
    .filter(
      (a) =>
        a.periodId === p.id &&
        a.status !== "superseded" &&
        (!input.replace || !tasks.some((t) => t.id === a.taskId)),
    )
    .reduce((n, a) => n + a.hours, 0);
  const projectedHours =
    usage.actualHours +
    usage.pendingHours +
    retainedHours +
    rows.reduce((n, r) => n + (r.proposedHours ?? 0), 0);
  const overageHours =
    capacityHours === null
      ? 0
      : Math.max(
          0,
          Math.round((projectedHours - capacityHours) * 100000) / 100000,
        );
  const allocationBlocked =
    overageHours > 0
      ? `${overageHours}h over allowance. Authorize excess hours with evidence before allocating.`
      : usage.supported && capacityHours === null
        ? "Record the hours allowance before allocating."
        : null;
  const signature = JSON.stringify({
    period: p,
    actualHours: usage.actualHours,
    pendingHours: usage.pendingHours,
    revision: s.revision,
    input: {
      periodId: input.periodId,
      groupKind: input.groupKind,
      groupId: input.groupId,
      replace: input.replace,
      taskIds: tasks.map((t) => t.id),
    },
    membership: all.map((t) => [t.id, t.revision, t.remainingHours]),
    rows,
  });
  return {
    capacityHours,
    projectedHours,
    overageHours,
    allocationBlocked,
    periodId: p.id,
    groupKind: input.groupKind,
    groupId: input.groupId,
    replace: input.replace,
    revision: s.revision,
    taskIds: tasks.map((t) => t.id),
    rows,
    totalHours: rows.reduce((n, r) => n + (r.proposedHours ?? 0), 0),
    unknownTaskIds: rows
      .filter((r) => r.remainingHours === null)
      .map((r) => r.id),
    previewHash: createHash("sha256").update(signature).digest("hex"),
  };
}
export function applyCommercialAction(
  s: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (
    !/^(agreement\.|coverage\.|billing\.obligation\.|invoice\.coverage\.|retainer\.)/.test(
      action,
    )
  )
    return null;
  if (!canAccessFinance(actor))
    fail(
      "Only an internal financial Partner can manage commercial coverage",
      403,
    );
  const at = now.toISOString();
  let result: Record<string, unknown> = {},
    projectId: string | null = null;
  if (action === "agreement.create") {
    const p = parseCommandInput(action, raw, fail);
    if (!s.organizations.some((c) => c.id === p.clientId))
      fail("Client unavailable");
    if (
      p.version.sourceOfferId &&
      s.agreements?.some((a) =>
        a.versions.some((v) => v.sourceOfferId === p.version.sourceOfferId),
      )
    )
      fail(
        "This offer already has an agreement. Open it to record an amendment.",
        409,
      );
    const agreementId = uuid();
    (s.agreements ??= []).push({
      id: agreementId,
      clientId: p.clientId,
      title: p.title,
      type: p.type,
      versions: [
        {
          ...p.version,
          id: uuid(),
          version: 1,
          recordedBy: actor.id,
          recordedAt: at,
        },
      ],
    });
    for (const projectId of p.projectIds ?? [])
      (s.workCoverage ??= []).push({
        id: uuid(),
        agreementId,
        versionId: s.agreements!.at(-1)!.versions[0]!.id,
        projectId,
        deliverableId: null,
        taskId: null,
        status: initialCoverageStatus(p.version.status),
        originId: null,
        recordedBy: actor.id,
        recordedAt: at,
      });
    result = { id: agreementId };
  } else if (action === "agreement.version") {
    const p = parseCommandInput(action, raw, fail),
      a = s.agreements?.find((a) => a.id === p.id);
    if (!a) fail("Agreement unavailable", 404);
    if (p.version.predecessorId !== a.versions.at(-1)?.id)
      fail("Select the exact predecessor version", 409);
    const version = {
      ...p.version,
      ...(p.amendmentReason
        ? {
            amendment: {
              id: uuid(),
              sequence: a.versions.filter((v) => v.amendment).length + 1,
              reason: p.amendmentReason,
            },
          }
        : {}),
      id: uuid(),
      version: a.versions.length + 1,
      recordedBy: actor.id,
      recordedAt: at,
    };
    a.versions.push(version);
    result = { id: a.id, versionId: version.id };
  } else if (action === "coverage.create") {
    const p = parseCommandInput(action, raw, fail);
    const duplicates =
      s.workCoverage?.filter(
        (c) =>
          c.agreementId === p.agreementId &&
          c.projectId === p.projectId &&
          c.deliverableId === p.deliverableId &&
          c.taskId === p.taskId &&
          c.status === "confirmed",
      ) ?? [];
    if (
      p.status === "confirmed" &&
      duplicates.some((c) => c.versionId === p.versionId || c.id !== p.originId)
    )
      fail(
        "This work already has confirmed coverage. Apply an amendment to the existing coverage.",
        409,
      );
    const previous = p.originId
      ? s.workCoverage?.find((c) => c.id === p.originId)
      : undefined;
    if (
      p.originId &&
      (!previous ||
        previous.agreementId !== p.agreementId ||
        previous.projectId !== p.projectId ||
        previous.deliverableId !== p.deliverableId ||
        previous.taskId !== p.taskId)
    )
      fail("Choose the exact predecessor coverage.", 409);
    if (previous && p.status === "confirmed")
      previous.status = coverageTransition(previous.status, "supersede");
    const record = { ...p, id: uuid(), recordedBy: actor.id, recordedAt: at };
    (s.workCoverage ??= []).push(record);
    projectId = p.projectId;
    result = { id: record.id };
  } else if (action === "coverage.supersede") {
    const p = parseCommandInput(action, raw, fail),
      c = s.workCoverage?.find((c) => c.id === p.id);
    if (!c) fail("Coverage unavailable", 404);
    c.status = coverageTransition(c.status, "supersede");
    projectId = c.projectId;
    result = { id: c.id };
  } else if (action === "billing.obligation.create") {
    const p = parseCommandInput(action, raw, fail),
      record = { ...p, id: uuid() };
    (s.billingObligations ??= []).push(record);
    result = { id: record.id };
    projectId = p.projectId;
  } else if (action === "invoice.coverage.create") {
    const p = parseCommandInput(action, raw, fail);
    if (
      (s.invoiceCoverage ?? []).some(
        (c) =>
          c.invoiceId === p.invoiceId &&
          c.sourceLine === p.sourceLine &&
          c.obligationId === p.obligationId &&
          c.taskId === p.taskId,
      )
    )
      fail("This invoice coverage is already recorded", 409);
    const record = { ...p, id: uuid() };
    (s.invoiceCoverage ??= []).push(record);
    result = { id: record.id };
    projectId = p.projectId;
  } else if (action === "retainer.period.create") {
    const p = parseCommandInput(action, raw, fail),
      record = { ...p, id: uuid() };
    (s.servicePeriods ??= []).push(record);
    result = { id: record.id };
  } else if (action === "retainer.excess.authorize") {
    const p = parseCommandInput(action, raw, fail),
      period = s.servicePeriods?.find((x) => x.id === p.id);
    if (!period || !period.planningOpen)
      fail("Choose an open service period", 409);
    if (period.authorizedExcessHours !== p.expectedHours)
      fail("Excess authorization changed. Refresh before recording.", 409);
    if (period.authorizedExcessHours + p.hours > 10000)
      fail("Authorized excess exceeds the supported limit");
    const authorizationEvidence = [
      period.authorizationEvidence,
      `${at} · ${actor.name} · +${p.hours}h: ${p.evidence}`,
    ]
      .filter(Boolean)
      .join("\n");
    if (authorizationEvidence.length > 12000)
      fail("Authorization evidence is full; record a new agreement period.");
    period.authorizationEvidence = authorizationEvidence;
    period.authorizedExcessHours += p.hours;
    result = { id: period.id };
  } else if (action === "retainer.allocation.release") {
    const p = parseCommandInput(action, raw, fail),
      allocation = s.effortAllocations?.find((a) => a.id === p.id);
    if (!allocation) fail("Allocation unavailable", 404);
    allocation.status = allocationTransition(allocation.status, "release");
    result = { id: allocation.id };
  } else if (action === "retainer.allocate") {
    const p = parseCommandInput(action, raw, fail),
      preview = effortPreview(s, p);
    if (p.previewHash !== preview.previewHash)
      fail(
        "Work changed. Refresh and review the complete allocation preview",
        409,
      );
    if (preview.allocationBlocked) fail(preview.allocationBlocked, 409);
    s.effortAllocations ??= [];
    if (p.replace)
      for (const allocation of s.effortAllocations)
        if (preview.taskIds.includes(allocation.taskId))
          allocation.status = allocationTransition(
            allocation.status,
            "replace",
          );
    const ids: string[] = [];
    for (const row of preview.rows) {
      if (row.proposedHours === null || row.proposedHours === 0) continue;
      const allocation = {
        id: uuid(),
        taskId: row.id,
        periodId: p.periodId,
        hours: row.proposedHours,
        recordedBy: actor.id,
        recordedAt: at,
        remainingAtReview: row.remainingHours!,
      };
      s.effortAllocations.push(allocation);
      ids.push(allocation.id);
    }
    result = {
      allocationIds: ids,
      totalHours: preview.totalHours,
      unknownTaskIds: preview.unknownTaskIds,
    };
  } else fail("Unknown commercial action", 400);
  validateCommercialReferences(s);
  return {
    result,
    projectId,
    text: "Recorded explicit commercial coverage",
    audience: "finance" as const,
  };
}
