import type { ExternalRecord, ReviewedRecord } from "./integrations.js";
import type { Invoice, Project, StudioState } from "./types.js";

type SourceRecord = ExternalRecord & { ignored?: boolean; missing?: boolean };
type ReviewError = { message: string; status: number };
type AllocationDecision =
  | { amountCents: number; error: null }
  | { amountCents: null; error: ReviewError };
const providerNames: Record<string, string> = {
  quickbooks: "QuickBooks Online",
  mercury: "Mercury",
};
const invoiceCurrency = (state: StudioState, invoice: Invoice) =>
  invoice.currency ??
  state.projects.find((project) => project.id === invoice.projectId)?.currency;
const sourceError = (record: SourceRecord): ReviewError | null =>
  record.ignored
    ? {
        message:
          "This provider record is marked as ignored. Restore it before importing.",
        status: 409,
      }
    : !/^[A-Z]{3}$/.test(record.currency)
      ? {
          message:
            "The provider record has no supported currency. Keep it in your accounting system.",
          status: 409,
        }
      : null;
// Missing/changed are evidence, not new authority rules: explicit sourced commands
// retain their existing eligibility, and never overwrite previously recorded money.
const linkedInvoice = (state: StudioState, record: ExternalRecord) =>
  state.invoices.find(
    (invoice) =>
      invoice.external?.provider === record.provider &&
      invoice.external.id === record.id,
  );

export function receiptInvoiceImport(
  state: StudioState,
  record: SourceRecord,
  project: Project,
): ReviewError | null {
  const source = sourceError(record);
  if (source) return source;
  if (linkedInvoice(state, record))
    return {
      message: "This QuickBooks invoice is already recorded in Helm.",
      status: 409,
    };
  if (record.currency !== project.currency)
    return {
      message: `This invoice is in ${record.currency}, but the project uses ${project.currency}. Choose a ${record.currency} project.`,
      status: 409,
    };
  if (record.date > state.studio.today)
    return {
      message:
        "A future-dated QuickBooks invoice cannot be recorded as issued yet.",
      status: 409,
    };
  const number = (record.number || `QBO-${record.id}`).slice(0, 200);
  if (
    state.invoices.some(
      (invoice) => invoice.number.toLowerCase() === number.toLowerCase(),
    )
  )
    return {
      message:
        "That invoice number is already recorded. Use a distinct number.",
      status: 409,
    };
  return null;
}

export function receiptInvoiceLink(
  state: StudioState,
  record: SourceRecord,
  invoice: Invoice,
): ReviewError | null {
  const source = sourceError(record);
  if (source) return source;
  if (invoice.external)
    return {
      message: "This Helm invoice is already linked to a provider record.",
      status: 409,
    };
  if (linkedInvoice(state, record))
    return {
      message:
        "This QuickBooks invoice is already linked to another Helm invoice.",
      status: 409,
    };
  if (invoice.status === "Void")
    return { message: "A void invoice cannot be linked.", status: 409 };
  if (
    invoiceCurrency(state, invoice) !== record.currency ||
    invoice.amountCents !== record.amountCents
  )
    return {
      message:
        "The QuickBooks invoice total and currency must match the Helm invoice. Correct the Helm draft or void it and import instead.",
      status: 409,
    };
  if (invoice.status === "Draft" && record.date > state.studio.today)
    return {
      message:
        "A future-dated QuickBooks invoice cannot be recorded as issued yet.",
      status: 409,
    };
  return null;
}

const paymentsFor = (state: StudioState, record: ExternalRecord) =>
  (state.invoicePayments ?? []).filter(
    (payment) =>
      !payment.reversedAt &&
      payment.external?.provider === record.provider &&
      payment.external.id === record.id,
  );

/** The same sourced-receipt decision drives review choices and the final write. */
export function receiptAllocation(
  state: StudioState,
  record: SourceRecord,
  invoice: Invoice,
  requestedCents?: number,
): AllocationDecision {
  const reject = (message: string, status = 409): AllocationDecision => ({
    amountCents: null,
    error: { message, status },
  });
  const source = sourceError(record);
  if (source) return { amountCents: null, error: source };
  const prior = paymentsFor(state, record);
  let amountCents: number;
  if (record.provider === "quickbooks") {
    if (requestedCents !== undefined)
      return reject(
        "QuickBooks payment amounts come from the QuickBooks allocation.",
        422,
      );
    if (!invoice.external || invoice.external.provider !== "quickbooks")
      return reject(
        "Import or link this invoice from QuickBooks before importing its payments.",
      );
    const allocation = record.allocations
      .filter((item) => item.externalInvoiceId === invoice.external!.id)
      .reduce((sum, item) => sum + item.amountCents, 0);
    if (!allocation)
      return reject(
        "This QuickBooks payment is not applied to the selected invoice.",
      );
    if (prior.some((payment) => payment.invoiceId === invoice.id))
      return reject(
        "This QuickBooks payment is already recorded for the invoice.",
      );
    amountCents = allocation;
  } else {
    if (prior.some((payment) => payment.invoiceId === invoice.id))
      return reject("This Mercury deposit is already applied to the invoice.");
    const remaining =
      record.amountCents -
      prior.reduce((sum, payment) => sum + payment.amountCents, 0);
    amountCents =
      requestedCents ??
      Math.min(remaining, invoice.amountCents - invoice.paidCents);
    if (amountCents <= 0 || amountCents > remaining)
      return reject("This Mercury deposit has already been applied in full.");
  }
  const currency = invoiceCurrency(state, invoice);
  if (record.currency !== currency)
    return reject(
      `This ${record.currency} receipt cannot be applied to a ${currency} invoice.`,
    );
  if (invoice.status === "Draft" || invoice.status === "Void")
    return reject("Record an issued invoice before its payment.");
  if (record.date < invoice.issueDate || record.date > state.studio.today)
    return reject(
      "Payment date must be between the invoice issue date and today.",
      422,
    );
  if (amountCents > invoice.amountCents - invoice.paidCents)
    return reject(
      "This payment exceeds the invoice balance. Record credits or overpayments in your accounting system.",
    );
  const reference =
    `${providerNames[record.provider]} ${record.entity} ${record.id}`.slice(
      0,
      200,
    );
  if (
    (state.invoicePayments ?? []).some(
      (payment) =>
        !payment.reversedAt &&
        payment.invoiceId === invoice.id &&
        payment.reference.toLowerCase() === reference.toLowerCase(),
    )
  )
    return reject(
      "That payment reference is already recorded for this invoice.",
    );
  return { amountCents, error: null };
}

/** Review is derived from recorded financial facts; it never imports or changes them. */
export function financialReceiptReview(
  state: StudioState,
  record: SourceRecord,
) {
  const invoices = state.invoices,
    linked = paymentsFor(state, record),
    notes: string[] = [];
  let review: ReviewedRecord["review"] = "New",
    invoiceId: string | null = null,
    importedCents = 0;
  let allocationsReviewed: ReviewedRecord["allocationsReviewed"] = [];
  if (record.entity === "invoice") {
    const invoice = invoices.find(
      (item) =>
        item.external?.provider === record.provider &&
        item.external.id === record.id,
    );
    if (invoice) {
      invoiceId = invoice.id;
      review =
        invoice.external!.version === record.version ? "Imported" : "Changed";
      importedCents = invoice.amountCents;
      if (review === "Changed")
        notes.push(
          "Changed in QuickBooks after import. Review the source before correcting the Helm record.",
        );
      if (invoice.amountCents !== record.amountCents)
        notes.push(
          "The QuickBooks total differs from the Helm invoice amount.",
        );
      const helmBalance =
        invoice.status === "Void" ? 0 : invoice.amountCents - invoice.paidCents;
      if (record.balanceCents !== null && helmBalance !== record.balanceCents)
        notes.push(
          "QuickBooks shows a different open balance. Import the related payments or record the correction.",
        );
    }
  } else {
    importedCents = linked.reduce(
      (sum, payment) => sum + payment.amountCents,
      0,
    );
    if (record.entity === "payment") {
      allocationsReviewed = record.allocations.map((allocation) => {
        const invoice = invoices.find(
          (item) =>
            item.external?.provider === "quickbooks" &&
            item.external.id === allocation.externalInvoiceId,
        );
        return {
          ...allocation,
          invoiceId: invoice?.id ?? null,
          imported:
            !!invoice &&
            linked.some((payment) => payment.invoiceId === invoice.id),
        };
      });
      if (!record.allocations.length)
        notes.push("This payment is not applied to an invoice in QuickBooks.");
      if (allocationsReviewed.some((item) => !item.invoiceId))
        notes.push(
          "Import or link the QuickBooks invoice before this payment.",
        );
      if (record.account.toLowerCase().includes("undeposited"))
        notes.push("Held in Undeposited Funds; this is not bank cash.");
    }
    review =
      importedCents === 0
        ? "New"
        : importedCents >=
            (record.entity === "payment"
              ? record.allocations.reduce(
                  (sum, item) => sum + item.amountCents,
                  0,
                )
              : record.amountCents)
          ? "Imported"
          : "Partly imported";
    if (
      linked.some((payment) => payment.external!.version !== record.version)
    ) {
      review = "Changed";
      notes.push("Changed at the provider after import.");
    }
    if (record.provider === "mercury" && review !== "Imported")
      notes.push(
        "If QuickBooks already recorded this receipt, import it from one source only.",
      );
  }
  if (record.currency === "Unknown" || !/^[A-Z]{3}$/.test(record.currency)) {
    notes.push("The currency could not be determined.");
    if (review === "New") review = "Unsupported";
  }
  if (record.missing) {
    notes.push(
      "No longer returned by the provider. It may have been deleted or voided.",
    );
    if (review === "New") review = "Missing";
  }
  if (record.ignored && review === "New") review = "Ignored";
  const reviewed: ReviewedRecord = {
    ...record,
    ignored: !!record.ignored,
    missing: !!record.missing,
    review,
    invoiceId,
    importedCents,
    allocationsReviewed,
    notes,
  };
  const allocations =
    record.entity === "invoice"
      ? []
      : invoices.map((invoice) => ({
          invoice,
          ...receiptAllocation(state, record, invoice),
        }));
  return {
    record: reviewed,
    projects:
      record.entity === "invoice"
        ? state.projects.filter(
            (project) => !receiptInvoiceImport(state, record, project),
          )
        : [],
    linkable:
      record.entity === "invoice"
        ? invoices.filter(
            (invoice) => !receiptInvoiceLink(state, record, invoice),
          )
        : [],
    payable: allocations
      .filter((allocation) => !allocation.error)
      .map((allocation) => allocation.invoice),
    allocations,
    remainingCents: record.amountCents - importedCents,
  };
}
