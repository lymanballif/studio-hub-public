import type { StudioState } from "./types.js";
export interface RetainerTerms {
  basis: "hours" | "capacity" | "outputs" | "combination";
  timezone: string;
  allowanceHours: number | null;
  qualifyingWork: string;
  rollover: string;
  expiry: string;
  overage: string;
  renewal: string;
  termination: string;
  feeCents: number | null;
  currency: string;
}
export interface AgreementVersion {
  feeCents?: number | null;
  currency?: string;
  amendment?: { id: string; sequence: number; reason: string };
  id: string;
  version: number;
  status: "draft" | "approved";
  scope: string;
  terms: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  evidence: string;
  sourceOfferId: string | null;
  predecessorId: string | null;
  recordedBy: string;
  recordedAt: string;
  retainer: RetainerTerms | null;
}
export interface Agreement {
  id: string;
  reference?: string;
  clientId: string;
  title: string;
  type: "project" | "retainer";
  versions: AgreementVersion[];
}
export interface WorkCoverage {
  id: string;
  agreementId: string;
  versionId: string;
  projectId: string;
  deliverableId: string | null;
  taskId: string | null;
  status: "pending" | "confirmed" | "superseded" | "unresolved";
  originId: string | null;
  recordedBy: string;
  recordedAt: string;
}
export interface BillingObligation {
  id: string;
  agreementId: string;
  versionId: string;
  projectId: string | null;
  servicePeriodId: string | null;
  title: string;
  amountCents: number | null;
  currency: string;
  dueDate: string | null;
}
export interface InvoiceCoverage {
  id: string;
  invoiceId: string;
  obligationId: string | null;
  agreementId: string;
  versionId: string;
  projectId: string;
  taskId: string | null;
  amountCents: number | null;
  sourceLine: string;
  evidence: string;
}
export interface ServicePeriod {
  id: string;
  agreementId: string;
  versionId: string;
  label: string;
  start: string;
  end: string;
  planningOpen: boolean;
  allowanceHours: number | null;
  carryoverHours: number | null;
  carryoverEvidence: string;
  authorizedExcessHours: number;
  authorizationEvidence: string;
}
export interface EffortAllocation {
  status?: "active" | "superseded";
  needsReview?: boolean;
  id: string;
  taskId: string;
  periodId: string;
  hours: number;
  recordedBy: string;
  recordedAt: string;
  remainingAtReview: number;
}
export function effectiveCoverage(
  state: StudioState,
  taskId: string,
  date = state.studio.today,
): WorkCoverage[] {
  const t = state.assignments.find((t) => t.id === taskId);
  if (!t) return [];
  const links = (state.workCoverage ?? [])
    .filter((c) => {
      const v = state.agreements
        ?.find((a) => a.id === c.agreementId)
        ?.versions.find((v) => v.id === c.versionId);
      return Boolean(
        v &&
          (!v.effectiveFrom || v.effectiveFrom <= date) &&
          (!v.effectiveTo || v.effectiveTo >= date),
      );
    })
    .filter(
      (c) =>
        c.status === "confirmed" &&
        c.projectId === t.projectId &&
        (c.taskId
          ? c.taskId === t.id
          : c.deliverableId
            ? c.deliverableId === t.deliverableId
            : true),
    );
  const specific = links.filter((c) => c.taskId === t.id),
    deliverable = links.filter((c) => c.deliverableId === t.deliverableId),
    current = specific.length
      ? specific
      : deliverable.length
        ? deliverable
        : links;
  return current.filter((c) => !current.some((next) => next.originId === c.id));
}
export function taskBillingRelationships(state: StudioState, taskId: string) {
  const task = state.assignments.find((t) => t.id === taskId);
  if (!task) return [];
  const coverage = effectiveCoverage(state, taskId);
  return (state.invoiceCoverage ?? [])
    .filter(
      (link) =>
        link.taskId === taskId ||
        (!link.taskId &&
          (link.projectId === task.projectId ||
            coverage.some(
              (c) =>
                c.agreementId === link.agreementId &&
                c.versionId === link.versionId,
            ))),
    )
    .map((link) => ({
      link,
      invoice: state.invoices.find((i) => i.id === link.invoiceId),
      label: link.taskId
        ? "Direct task billing"
        : "Project or agreement billing",
    }));
}
export function invoiceAllocationSummary(
  state: StudioState,
  invoiceId: string,
) {
  const invoice = state.invoices.find((i) => i.id === invoiceId);
  const rows = (state.invoiceCoverage ?? []).filter(
    (c) => c.invoiceId === invoiceId,
  );
  const allocatedCents = rows.reduce(
    (sum, row) => sum + (row.amountCents ?? 0),
    0,
  );
  return {
    allocatedCents,
    unallocatedCents: invoice ? invoice.amountCents - allocatedCents : null,
    unknownAllocations: rows.filter((c) => c.amountCents === null).length,
  };
}
