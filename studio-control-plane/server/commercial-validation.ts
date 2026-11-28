import type { StudioState } from "../shared/types.js";
import {
  effectiveCoverage,
  invoiceAllocationSummary,
} from "../shared/agreement-coverage.js";
export function validateCommercialReferences(s: StudioState) {
  const seen = new Set<string>();
  for (const rows of [
    s.agreements ?? [],
    s.workCoverage ?? [],
    s.billingObligations ?? [],
    s.invoiceCoverage ?? [],
    s.servicePeriods ?? [],
    s.effortAllocations ?? [],
  ])
    for (const r of rows) {
      if (seen.has(r.id)) throw new Error("Duplicate commercial identity");
      seen.add(r.id);
    }
  const getVersion = (agreementId: string, versionId: string) => {
    const a = s.agreements?.find((a) => a.id === agreementId),
      v = a?.versions.find((v) => v.id === versionId);
    if (!a || !v) throw new Error("Missing agreement version");
    return { a, v };
  };
  for (const a of s.agreements ?? []) {
    if (!s.organizations.some((c) => c.id === a.clientId))
      throw new Error("Missing agreement client");
    const ids = new Set<string>(),
      versions = new Set<number>();
    for (const v of a.versions) {
      if (ids.has(v.id) || versions.has(v.version))
        throw new Error("Duplicate immutable agreement version");
      ids.add(v.id);
      versions.add(v.version);
      if ((a.type === "retainer") !== (v.retainer !== null))
        throw new Error("Agreement type and entitlement terms must match");
      if (
        v.status === "approved" &&
        (!v.scope.trim() || (!v.terms.trim() && !v.sourceOfferId))
      )
        throw new Error(
          "Record the approved scope and exact terms or source offer",
        );
      if (v.status === "approved" && !v.evidence.trim())
        throw new Error("Approved agreement needs evidence");
      if (
        v.sourceOfferId &&
        !s.offers.some(
          (o) =>
            o.id === v.sourceOfferId &&
            s.opportunities.find((p) => p.id === o.opportunityId)
              ?.organizationId === a.clientId &&
            (v.status !== "approved" || o.status === "Authorized"),
        )
      )
        throw new Error("Agreement source offer is unavailable or unapproved");
      if (v.effectiveFrom && v.effectiveTo && v.effectiveTo < v.effectiveFrom)
        throw new Error("Agreement effective dates are reversed");
    }
  }
  for (const c of s.workCoverage ?? []) {
    const { a, v } = getVersion(c.agreementId, c.versionId),
      p = s.projects.find((p) => p.id === c.projectId);
    if (!p || p.clientId !== a.clientId)
      throw new Error("Coverage must use the recorded client");
    if (c.status === "confirmed" && v.status !== "approved")
      throw new Error("Confirmed coverage requires an approved version");
    if (
      c.deliverableId &&
      !s.deliverables.some(
        (d) =>
          d.id === c.deliverableId &&
          (d.projectId === p.id ||
            s.workRelocations?.some(
              (m) => m.coverageIds.includes(c.id) && m.fromProjectId === p.id,
            )),
      )
    )
      throw new Error("Coverage deliverable does not match");
    if (
      c.taskId &&
      !s.assignments.some(
        (t) =>
          t.id === c.taskId &&
          (t.projectId === p.id ||
            s.workRelocations?.some(
              (m) => m.coverageIds.includes(c.id) && m.fromProjectId === p.id,
            )) &&
          (!c.deliverableId || t.deliverableId === c.deliverableId),
      )
    )
      throw new Error("Coverage task does not match");
    if (
      c.originId &&
      !(s.workCoverage ?? []).some((r) => r.id === c.originId && r.id !== c.id)
    )
      throw new Error("Missing original coverage");
  }
  for (const p of s.servicePeriods ?? []) {
    const { a, v } = getVersion(p.agreementId, p.versionId);
    if (
      a.type !== "retainer" ||
      !v.retainer ||
      v.status !== "approved" ||
      Date.parse(p.end) <= Date.parse(p.start)
    )
      throw new Error(
        "Service periods need approved retainer terms and a valid interval",
      );
    if (v.retainer.basis !== "hours" && p.allowanceHours !== null)
      throw new Error(
        "This entitlement basis does not define an hours allowance",
      );
    if (p.carryoverHours && (!p.carryoverEvidence || !v.retainer.rollover))
      throw new Error("Carryover needs explicit terms and evidence");
    if (p.authorizedExcessHours && !p.authorizationEvidence)
      throw new Error("Excess needs authorization evidence");
    if (
      (s.servicePeriods ?? []).some(
        (q) =>
          q.id !== p.id &&
          q.agreementId === p.agreementId &&
          Date.parse(q.start) < Date.parse(p.end) &&
          Date.parse(q.end) > Date.parse(p.start),
      )
    )
      throw new Error("Service periods cannot overlap");
  }
  for (const o of s.billingObligations ?? []) {
    const { a } = getVersion(o.agreementId, o.versionId);
    if (
      o.projectId &&
      !s.projects.some((p) => p.id === o.projectId && p.clientId === a.clientId)
    )
      throw new Error("Billing obligation project mismatch");
    if (
      o.servicePeriodId &&
      !s.servicePeriods?.some(
        (p) =>
          p.id === o.servicePeriodId &&
          p.agreementId === o.agreementId &&
          p.versionId === o.versionId,
      )
    )
      throw new Error("Billing obligation period mismatch");
  }
  for (const c of s.invoiceCoverage ?? []) {
    const { a } = getVersion(c.agreementId, c.versionId),
      i = s.invoices.find((i) => i.id === c.invoiceId),
      p = s.projects.find((p) => p.id === c.projectId);
    if (!i || !p || p.clientId !== a.clientId || i.projectId !== p.id)
      throw new Error(
        "Invoice coverage requires the same single-project billing client",
      );
    if (
      c.taskId &&
      !s.assignments.some(
        (t) =>
          t.id === c.taskId &&
          (t.projectId === p.id ||
            s.workRelocations?.some(
              (m) =>
                m.invoiceCoverageIds?.includes(c.id) &&
                m.fromProjectId === p.id,
            )),
      )
    )
      throw new Error("Invoice task mismatch");
    if (c.obligationId) {
      const o = s.billingObligations?.find((o) => o.id === c.obligationId);
      if (
        !o ||
        o.agreementId !== c.agreementId ||
        o.versionId !== c.versionId ||
        o.currency !== (i.currency ?? s.studio.currency)
      )
        throw new Error("Invoice obligation mismatch");
    }
    if (invoiceAllocationSummary(s, i.id).unallocatedCents! < 0)
      throw new Error("Invoice allocations exceed the recorded total");
  }
  for (const a of s.effortAllocations ?? []) {
    const t = s.assignments.find((t) => t.id === a.taskId),
      p = s.servicePeriods?.find((p) => p.id === a.periodId);
    if (
      !t ||
      !p ||
      (!(s.workCoverage ?? []).some(
        (c) =>
          (c.status === "confirmed" || c.status === "superseded") &&
          c.agreementId === p.agreementId &&
          c.versionId === p.versionId &&
          c.projectId === t.projectId,
      ) &&
        !s.workRelocations?.some(
          (m) =>
            m.taskIds.includes(t.id) &&
            m.coverageIds.some((id) =>
              s.workCoverage?.some(
                (c) =>
                  c.id === id &&
                  c.agreementId === p.agreementId &&
                  c.versionId === p.versionId,
              ),
            ),
        ))
    )
      throw new Error(
        "Remaining effort requires confirmed coverage for this period",
      );
  }
}
