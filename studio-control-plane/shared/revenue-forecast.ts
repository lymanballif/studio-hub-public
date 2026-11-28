import {
  remainingPayments,
  scheduledPayments,
  type PaymentTerms,
  type ScheduledPayment,
} from "./payment-terms.js";
import type { StudioState } from "./types.js";

export interface RevenuePoint {
  date: string;
  position: number;
  billedCents: number | null;
  promisedCents: number | null;
  projectedCents: number | null;
  goalCents: number | null;
}
export interface BillingRow {
  id: string;
  name: string;
  amountCents: number | null;
  date: string | null;
  eligible: boolean;
  reason: string | null;
  paymentTermsKind?: PaymentTerms["kind"];
  payments?: ScheduledPayment[];
  unscheduledCents?: number;
}
const validAmount = (value: number | null | undefined): value is number =>
  value != null && Number.isSafeInteger(value) && value >= 0;
const instant = (date: string) => Date.parse(`${date}T00:00:00Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
export function revenueCurrencies(state: StudioState): string[] {
  return [
    ...new Set([
      state.studio.currency,
      ...state.projects.map((p) => p.currency),
      ...state.opportunities.map((o) => o.currency),
      ...state.invoices.flatMap((i) => (i.currency ? [i.currency] : [])),
      ...(state.revenuePlans ?? []).map((p) => p.currency),
    ]),
  ].sort();
}

/** Invoice issue totals and explicitly dated billing estimates, never earned revenue or bank cash. */
export function revenueForecast(
  state: StudioState,
  { year, currency }: { year: number; currency: string },
) {
  const start = `${year}-01-01`,
    end = `${year}-12-31`;
  const asOf =
    state.studio.today < start
      ? start
      : state.studio.today > end
        ? end
        : state.studio.today;
  const plan = state.revenuePlans?.find(
    (p) => p.year === year && p.currency === currency,
  );
  const goalCents = plan?.goalCents ?? null;
  const issued = state.invoices.filter(
    (i) =>
      i.status !== "Draft" &&
      i.status !== "Void" &&
      i.issueDate <= state.studio.today,
  );
  const invoiceCurrency = (i: (typeof issued)[number]) =>
    i.currency ?? state.projects.find((p) => p.id === i.projectId)?.currency;
  const annualInvoices = issued.filter(
    (i) =>
      invoiceCurrency(i) === currency &&
      i.issueDate >= start &&
      i.issueDate <= asOf &&
      state.studio.today >= start,
  );
  const billedCents = annualInvoices.reduce((sum, i) => sum + i.amountCents, 0);
  const paidCents = annualInvoices.reduce((sum, i) => sum + i.paidCents, 0);
  const outstandingCents = annualInvoices.reduce(
    (sum, i) => sum + Math.max(0, i.amountCents - i.paidCents),
    0,
  );
  const scheduleReason = (date: string | null) =>
    !date
      ? "Add an expected billing date"
      : date <= state.studio.today
        ? "Billing date is today or earlier; reschedule the remaining balance"
        : date < start || date > end
          ? "Billing date is outside this year"
          : null;
  const projectRows: BillingRow[] = state.projects
    .filter((p) => p.currency === currency)
    .map((project) => {
      const legacyDate =
        plan?.projectBilling.find((row) => row.projectId === project.id)
          ?.date ?? null;
      const invoiceRecords = issued.filter((i) => i.projectId === project.id);
      const mismatched = invoiceRecords.some(
        (i) => invoiceCurrency(i) !== currency,
      );
      const invoicedCents = invoiceRecords.reduce(
        (sum, i) => sum + i.amountCents,
        0,
      );
      const fixedRemainder =
        validAmount(project.feeCents) && !mismatched
          ? Math.max(0, project.feeCents - invoicedCents)
          : null;
      if (!project.paymentTerms) {
        const reason = mismatched
          ? "Invoice currency differs from the project fee"
          : fixedRemainder == null
            ? "Record the agreed fee"
            : fixedRemainder === 0
              ? "No remaining fee to bill"
              : project.removedAt
                ? "Project removed from active work"
                : project.status === "On hold"
                  ? "Project is on hold"
                  : scheduleReason(legacyDate);
        const hasFutureDate = (state.revenuePlans ?? []).some(
          (saved) =>
            saved.currency === currency &&
            saved.projectBilling.some(
              (entry) =>
                entry.projectId === project.id &&
                entry.date > state.studio.today,
            ),
        );
        return {
          id: project.id,
          name: project.name,
          amountCents: fixedRemainder,
          date: legacyDate,
          eligible: reason == null,
          reason,
          unscheduledCents: hasFutureDate ? 0 : (fixedRemainder ?? 0),
          payments:
            reason == null
              ? [{ date: legacyDate!, amountCents: fixedRemainder! }]
              : [],
        };
      }
      const terms = project.paymentTerms;
      // Earlier project work does not consume a new retainer. Same-month invoices
      // can be advances against that month's scheduled billing day.
      const scheduledInvoicedCents =
        terms.kind === "Monthly"
          ? invoiceRecords
              .filter(
                (invoice) =>
                  invoice.issueDate.slice(0, 7) >= terms.startDate.slice(0, 7),
              )
              .reduce((sum, invoice) => sum + invoice.amountCents, 0)
          : invoicedCents;
      const allPayments = remainingPayments(
        scheduledPayments(
          terms,
          end > state.studio.today ? end : state.studio.today,
        ),
        scheduledInvoicedCents,
        terms.kind === "Monthly" ? Infinity : (fixedRemainder ?? 0),
      );
      const inYear = allPayments.filter(
        (payment) => payment.date >= start && payment.date <= end,
      );
      const amountCents = mismatched
        ? null
        : terms.kind === "Monthly"
          ? inYear.reduce((sum, payment) => sum + payment.amountCents, 0)
          : fixedRemainder;
      const future = inYear.filter(
        (payment) =>
          payment.date > state.studio.today && payment.amountCents > 0,
      );
      const datedFuture = (terms.kind === "Monthly" ? inYear : allPayments)
        .filter((payment) => payment.date > state.studio.today)
        .reduce((sum, payment) => sum + payment.amountCents, 0);
      const reason = mismatched
        ? "Invoice currency differs from the project fee"
        : amountCents == null
          ? "Record the agreed fee"
          : amountCents === 0
            ? "No remaining fee to bill"
            : project.removedAt
              ? "Project removed from active work"
              : project.status === "On hold"
                ? "Project is on hold"
                : future.length
                  ? null
                  : "No future payments in this year; review the payment terms";
      return {
        id: project.id,
        name: project.name,
        amountCents,
        date:
          future[0]?.date ??
          inYear.find((payment) => payment.amountCents > 0)?.date ??
          null,
        eligible: reason == null,
        reason,
        paymentTermsKind: terms.kind,
        payments: reason == null ? future : [],
        unscheduledCents: Math.max(0, (amountCents ?? 0) - datedFuture),
      };
    });
  const opportunityRows = state.opportunities
    .filter((o) => o.currency === currency)
    .map((opportunity) => {
      const date =
        plan?.opportunityBilling.find(
          (row) => row.opportunityId === opportunity.id,
        )?.date ?? null;
      const amountCents = validAmount(opportunity.valueCents)
        ? opportunity.valueCents
        : null;
      const probability =
        opportunity.probability != null &&
        Number.isFinite(opportunity.probability) &&
        opportunity.probability >= 0 &&
        opportunity.probability <= 100
          ? opportunity.probability
          : null;
      const weightedCents =
        amountCents != null && probability != null
          ? Math.round((amountCents * probability) / 100)
          : null;
      const converted = Boolean(
        opportunity.convertedProjectId ||
          state.projects.some((p) => p.opportunityId === opportunity.id),
      );
      const reason = converted
        ? "Already handed off to a project"
        : opportunity.lifecycle !== "Active"
          ? `Opportunity is ${opportunity.lifecycle.toLowerCase()}`
          : amountCents == null
            ? "Record the opportunity value"
            : probability == null
              ? "Record a close probability"
              : amountCents === 0
                ? "No opportunity value"
                : scheduleReason(date);
      return {
        id: opportunity.id,
        name: opportunity.name,
        amountCents,
        probability,
        weightedCents,
        date,
        eligible: reason == null,
        reason,
      };
    });
  const scheduledProjects = projectRows
    .filter((row) => row.eligible)
    .flatMap((row) => row.payments ?? []);
  const scheduledOpportunities = opportunityRows.filter((row) => row.eligible);
  const awaitingBillingCents = scheduledProjects.reduce(
    (sum, row) => sum + row.amountCents!,
    0,
  );
  const weightedPipelineCents = scheduledOpportunities.reduce(
    (sum, row) => sum + row.weightedCents!,
    0,
  );
  const facePipeline = scheduledOpportunities.reduce(
    (sum, row) => sum + row.amountCents!,
    0,
  );
  const projectedCents =
    billedCents + awaitingBillingCents + weightedPipelineCents;
  // Scheduling is separate from the remaining fee. A fee without a usable date
  // stays visible, and a date in another year's plan is still a recorded date.
  const unscheduledProjects = projectRows.filter(
    (row) => (row.unscheduledCents ?? 0) > 0,
  );
  const unscheduledCents = unscheduledProjects.reduce(
    (sum, row) => sum + row.unscheduledCents!,
    0,
  );
  const unknownFees = projectRows.filter(
    (row) => row.amountCents == null,
  ).length;
  const summary = {
    billedCents,
    paidCents,
    outstandingCents,
    awaitingBillingCents,
    weightedPipelineCents,
    projectedCents,
    unbilledCents: projectRows.reduce(
      (sum, row) => sum + (row.amountCents ?? 0),
      0,
    ),
    unscheduledCents,
    unknownFees,
    averageProbability:
      facePipeline > 0 ? (weightedPipelineCents / facePipeline) * 100 : null,
    goalShare:
      goalCents != null && goalCents > 0 ? projectedCents / goalCents : null,
  };
  const yearStart = instant(start),
    yearLength = instant(`${year + 1}-01-01`) - yearStart;
  const point = (date: string): RevenuePoint => {
    const future = date >= asOf;
    const actual =
      date <= asOf
        ? annualInvoices
            .filter((i) => i.issueDate <= date)
            .reduce((sum, i) => sum + i.amountCents, 0)
        : null;
    const promised = future
      ? billedCents +
        scheduledProjects
          .filter((row) => row.date! <= date)
          .reduce((sum, row) => sum + row.amountCents!, 0)
      : null;
    const projected =
      promised == null
        ? null
        : promised +
          scheduledOpportunities
            .filter((row) => row.date! <= date)
            .reduce((sum, row) => sum + row.weightedCents!, 0);
    const elapsed =
      (instant(date) - yearStart + (date === start ? 0 : 86400000)) /
      yearLength;
    return {
      date,
      position: Math.min(1, Math.max(0, elapsed)),
      billedCents: actual,
      promisedCents: promised,
      projectedCents: projected,
      goalCents: goalCents == null ? null : Math.round(goalCents * elapsed),
    };
  };
  const monthEnds = Array.from({ length: 12 }, (_, month) =>
    iso(new Date(Date.UTC(year, month + 1, 0))),
  );
  const points = [
    ...new Set([
      start,
      ...monthEnds,
      asOf,
      ...annualInvoices.map((i) => i.issueDate),
      ...scheduledProjects.map((row) => row.date!),
      ...scheduledOpportunities.map((row) => row.date!),
    ]),
  ]
    .sort()
    .map(point);
  const months = monthEnds.map((date, month) => {
    const p = point(date);
    return {
      ...p,
      month,
      label: new Intl.DateTimeFormat("en-US", {
        month: "short",
        timeZone: "UTC",
      }).format(new Date(instant(date))),
      billedCents:
        date.slice(0, 7) === asOf.slice(0, 7) ? billedCents : p.billedCents,
    };
  });
  const missingProjects = projectRows.filter(
    (row) =>
      !row.eligible &&
      (row.amountCents == null || row.amountCents > 0) &&
      row.reason !== "Project is on hold" &&
      row.reason !== "Project removed from active work",
  );
  const missingOpportunities = opportunityRows.filter(
    (row) =>
      !row.eligible &&
      row.reason !== "Already handed off to a project" &&
      state.opportunities.find((o) => o.id === row.id)?.lifecycle ===
        "Active" &&
      (row.amountCents == null || row.amountCents > 0),
  );
  const issues: string[] = [];
  if (goalCents == null)
    issues.push("Set an annual goal to compare the forecast with goal pace.");
  if (missingProjects.length)
    issues.push(
      `${missingProjects.length} ${missingProjects.length === 1 ? "project has" : "projects have"} an unknown fee, missing billing date, or billing date that needs attention; excluded from promised revenue.`,
    );
  if (missingOpportunities.length)
    issues.push(
      `${missingOpportunities.length} active ${missingOpportunities.length === 1 ? "opportunity needs" : "opportunities need"} a value, probability, or future billing date; excluded from the pipeline forecast.`,
    );
  if (
    projectRows.some(
      (row) =>
        row.reason === "Project is on hold" && (row.amountCents ?? 0) > 0,
    )
  )
    issues.push(
      "Unbilled fees on projects on hold are excluded from the forecast.",
    );
  if (
    projectRows.some(
      (row) =>
        row.reason === "Project removed from active work" &&
        (row.amountCents ?? 0) > 0,
    )
  )
    issues.push(
      "Unbilled fees on removed projects remain recorded but are excluded from the forecast.",
    );
  if (
    !annualInvoices.length &&
    !scheduledProjects.length &&
    !scheduledOpportunities.length
  )
    issues.push(
      "No issued invoices or dated billing forecasts in this year and currency.",
    );
  return {
    year,
    currency,
    asOf,
    plan,
    goalCents,
    points,
    months,
    summary,
    projectRows,
    opportunityRows,
    unscheduledProjects,
    issues,
  };
}
