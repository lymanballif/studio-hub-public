import { canAccessFinance } from "../shared/permissions.js";
import { randomUUID } from "node:crypto";
import { commandNames, commands, parseCommandInput } from "./commands.js";
import type {
  Invoice,
  InvoicePayment,
  Person,
  Project,
  StudioState,
} from "../shared/types.js";
import type {
  ExternalEntity,
  ExternalRecord,
  IntegrationProvider,
} from "../shared/integrations.js";
import {
  receiptAllocation,
  receiptInvoiceImport,
  receiptInvoiceLink,
} from "../shared/financial-receipt-review.js";
import { invoiceTransition } from "../shared/invoice-state-machine.js";

export type ExternalLookup = (
  provider: IntegrationProvider,
  entity: ExternalEntity,
  id: string,
) => (ExternalRecord & { ignored: boolean; missing?: boolean }) | undefined;
type Helpers = {
  fail: (message: string, status?: number) => never;
  getProject: (state: StudioState, actor: Person, id: string) => Project;
  external?: ExternalLookup;
};
type Result = {
  result: Record<string, unknown>;
  projectId: string | null;
  text: string;
  audience: "finance";
};
export const importActions = new Set<string>(
  commandNames.filter((name) => !commands[name].agentAllowed),
);
const actions = new Set<string>(
  commandNames.filter((name) => name.startsWith("invoice.")),
);
const providerNames: Record<IntegrationProvider, string> = {
  quickbooks: "QuickBooks Online",
  mercury: "Mercury",
  toggl: "Toggl",
  granola: "Granola",
};

function authorize(actor: Person, helpers: Helpers) {
  if (!canAccessFinance(actor))
    helpers.fail(
      "Financial record changes require an active internal Partner with financial access.",
      403,
    );
}
export function authorizeFinanceReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  original: StudioState,
  helpers: Helpers,
): boolean {
  if (!actions.has(action)) return false;
  authorize(actor, helpers);
  const payment =
    action === "invoice.payment.reverse"
      ? (original.invoicePayments ?? []).find((item) => item.id === payload.id)
      : null;
  const invoice = original.invoices.find(
    (item) =>
      item.id === (payment?.invoiceId ?? payload.id ?? payload.invoiceId),
  );
  const projectId =
    action === "invoice.create" || action === "invoice.import"
      ? payload.projectId
      : invoice?.projectId;
  if (typeof projectId !== "string")
    helpers.fail("The original financial record is unavailable.", 404);
  helpers.getProject(state, actor, projectId);
  return true;
}

export function applyFinanceAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  helpers: Helpers,
): Result | null {
  if (!actions.has(action)) return null;
  authorize(actor, helpers);
  const findInvoice = (id: string) => {
    const invoice = state.invoices.find((item) => item.id === id);
    if (!invoice) helpers.fail("Invoice not found.", 404);
    helpers.getProject(state, actor, invoice.projectId);
    return invoice;
  };
  const validateDates = (invoice: Pick<Invoice, "issueDate" | "dueDate">) => {
    if (invoice.dueDate < invoice.issueDate)
      helpers.fail("The due date must be on or after the invoice date.");
  };
  const validateNumber = (number: string, id?: string) => {
    if (
      state.invoices.some(
        (item) =>
          item.id !== id && item.number.toLowerCase() === number.toLowerCase(),
      )
    )
      helpers.fail(
        "That invoice number is already recorded. Use a distinct number.",
        409,
      );
  };
  const result = (
    invoice: Invoice,
    text: string,
    extra: Record<string, unknown> = {},
  ): Result => ({
    result: { id: invoice.id, ...extra },
    projectId: invoice.projectId,
    text,
    audience: "finance",
  });
  const payments = (state.invoicePayments ??= []);
  if (action === "invoice.create") {
    const input = parseCommandInput("invoice.create", raw, helpers.fail);
    const project = helpers.getProject(state, actor, input.projectId);
    validateDates(input);
    validateNumber(input.number);
    const invoice: Invoice = {
      ...input,
      id: randomUUID(),
      currency: project.currency,
      paidCents: 0,
      status: "Draft",
      revision: 1,
    };
    state.invoices.push(invoice);
    return result(invoice, `Recorded invoice draft: ${invoice.number}`);
  }
  if (action === "invoice.payment.reverse") {
    const input = parseCommandInput(action, raw, helpers.fail);
    const payment = payments.find((item) => item.id === input.id);
    if (!payment) helpers.fail("Payment record not found.", 404);
    const invoice = findInvoice(payment.invoiceId);
    if (payment.reversedAt)
      helpers.fail("This payment record has already been reversed.", 409);
    const transition = invoiceTransition(invoice, {
      type: "reverse-payment",
      amountCents: payment.amountCents,
    });
    if (!transition.ok)
      return helpers.fail(transition.message, transition.status);
    payment.reversedAt = now.toISOString();
    payment.reversalReason = input.evidence;
    invoice.paidCents = transition.paidCents;
    invoice.status = transition.status;
    invoice.revision = (invoice.revision ?? 1) + 1;
    return result(invoice, `Reversed payment record for ${invoice.number}`, {
      paymentId: payment.id,
    });
  }
  if (action === "invoice.update") {
    const input = parseCommandInput("invoice.update", raw, helpers.fail);
    const invoice = findInvoice(input.id);
    if (invoice.status !== "Draft")
      helpers.fail(
        "Only unissued drafts can be edited. Preserve an issued invoice and record its correction separately.",
        409,
      );
    if (Object.keys(input).length === 1)
      helpers.fail("Provide at least one invoice field to update.");
    const updated = { ...invoice, ...input };
    validateDates(updated);
    validateNumber(updated.number, invoice.id);
    Object.assign(invoice, updated, { revision: (invoice.revision ?? 1) + 1 });
    return result(invoice, `Updated invoice draft: ${invoice.number}`);
  }
  if (action === "invoice.issue") {
    const input = parseCommandInput(action, raw, helpers.fail);
    const invoice = findInvoice(input.id);
    const transition = invoiceTransition(invoice, { type: "issue" });
    if (!transition.ok)
      return helpers.fail(transition.message, transition.status);
    if (invoice.issueDate > state.studio.today)
      helpers.fail("An invoice cannot be recorded as issued in the future.");
    invoice.status = transition.status;
    invoice.issueEvidence = input.evidence;
    invoice.revision = (invoice.revision ?? 1) + 1;
    return result(
      invoice,
      `Recorded external invoice issue: ${invoice.number}`,
    );
  }
  if (action === "invoice.void") {
    const input = parseCommandInput("invoice.void", raw, helpers.fail);
    const invoice = findInvoice(input.id);
    const transition = invoiceTransition(invoice, { type: "void" });
    if (!transition.ok)
      return helpers.fail(transition.message, transition.status);
    invoice.status = transition.status;
    invoice.voidedAt = now.toISOString();
    invoice.voidReason = input.reason;
    invoice.revision = (invoice.revision ?? 1) + 1;
    return result(invoice, `Voided invoice record: ${invoice.number}`);
  }
  const recordPayment = (
    invoice: Invoice,
    input: {
      amountCents: number;
      date: string;
      reference: string;
      evidence: string;
      external?: InvoicePayment["external"];
    },
  ) => {
    const transition = invoiceTransition(invoice, {
      type: "payment",
      amountCents: input.amountCents,
    });
    if (!transition.ok)
      return helpers.fail(transition.message, transition.status);
    if (input.date < invoice.issueDate || input.date > state.studio.today)
      helpers.fail(
        "Payment date must be between the invoice issue date and today.",
      );
    if (input.amountCents > invoice.amountCents - invoice.paidCents)
      helpers.fail(
        "This payment exceeds the invoice balance. Record credits or overpayments in your accounting system.",
        409,
      );
    if (
      payments.some(
        (payment) =>
          payment.invoiceId === invoice.id &&
          (!input.external || !payment.reversedAt) &&
          payment.reference.toLowerCase() === input.reference.toLowerCase(),
      )
    )
      helpers.fail(
        "That payment reference is already recorded for this invoice.",
        409,
      );
    const payment: InvoicePayment = {
      id: randomUUID(),
      invoiceId: invoice.id,
      amountCents: input.amountCents,
      date: input.date,
      reference: input.reference,
      evidence: input.evidence,
      createdAt: now.toISOString(),
      recordedBy: actor.id,
      reversedAt: null,
      reversalReason: "",
      ...(input.external ? { external: input.external } : {}),
    };
    payments.push(payment);
    invoice.paidCents = transition.paidCents;
    invoice.status = transition.status;
    invoice.revision = (invoice.revision ?? 1) + 1;
    return payment;
  };
  if (importActions.has(action)) {
    const source = (
      name: IntegrationProvider,
      entity: ExternalEntity,
      id: string,
    ) => {
      const record = helpers.external?.(name, entity, id);
      if (!record)
        helpers.fail(
          `That ${providerNames[name]} record has not been synced. Sync the connection and try again.`,
          404,
        );
      if (record.ignored)
        helpers.fail(
          "This provider record is marked as ignored. Restore it before importing.",
          409,
        );
      if (!/^[A-Z]{3}$/.test(record.currency))
        helpers.fail(
          "The provider record has no supported currency. Keep it in your accounting system.",
          409,
        );
      return record;
    };
    const reference = (record: ExternalRecord) => ({
      provider: record.provider,
      id: record.id,
      version: record.version,
    });
    const sourceText = (record: ExternalRecord) =>
      `${providerNames[record.provider]} ${record.entity} ${record.number || record.id} (ID ${record.id})${record.counterparty ? ` · ${record.counterparty}` : ""}`;
    if (action === "invoice.import") {
      const input = parseCommandInput("invoice.import", raw, helpers.fail);
      const project = helpers.getProject(state, actor, input.projectId);
      const record = source(input.provider, "invoice", input.externalId);
      const eligibility = receiptInvoiceImport(state, record, project);
      if (eligibility) helpers.fail(eligibility.message, eligibility.status);
      const number = (record.number || `QBO-${record.id}`).slice(0, 200);
      const invoice: Invoice = {
        id: randomUUID(),
        projectId: project.id,
        number,
        amountCents: record.amountCents,
        paidCents: 0,
        issueDate: record.date,
        dueDate:
          record.dueDate && record.dueDate >= record.date
            ? record.dueDate
            : record.date,
        status: record.amountCents === 0 ? "Paid" : "Issued",
        source: `Imported from ${sourceText(record)}`,
        currency: record.currency,
        issueEvidence: `Posted in ${providerNames[record.provider]} as invoice ${number}. Import records the accounting entry; it does not show delivery to the client.`,
        revision: 1,
        external: reference(record),
      };
      state.invoices.push(invoice);
      return result(invoice, `Imported QuickBooks invoice ${number}`);
    }
    if (action === "invoice.link") {
      const input = parseCommandInput("invoice.link", raw, helpers.fail);
      const invoice = findInvoice(input.invoiceId);
      const record = source(input.provider, "invoice", input.externalId);
      const eligibility = receiptInvoiceLink(state, record, invoice);
      if (eligibility) helpers.fail(eligibility.message, eligibility.status);
      invoice.external = reference(record);
      if (invoice.status === "Draft") {
        const transition = invoiceTransition(invoice, { type: "issue" });
        if (!transition.ok)
          return helpers.fail(transition.message, transition.status);
        invoice.status = transition.status;
        invoice.issueEvidence = `Posted in ${providerNames[record.provider]} as invoice ${record.number || record.id}.`;
      }
      invoice.revision = (invoice.revision ?? 1) + 1;
      return result(invoice, `Linked invoice ${invoice.number} to QuickBooks`);
    }
    if (action === "invoice.external.acknowledge") {
      const input = parseCommandInput(
        "invoice.external.acknowledge",
        raw,
        helpers.fail,
      );
      const invoice = findInvoice(input.id);
      if (!invoice.external)
        helpers.fail("This invoice is not linked to a provider record.", 409);
      const record = source(
        invoice.external.provider,
        "invoice",
        invoice.external.id,
      );
      if (record.version === invoice.external.version)
        helpers.fail("There is no provider change to acknowledge.", 409);
      invoice.external = { ...invoice.external, version: record.version };
      invoice.revision = (invoice.revision ?? 1) + 1;
      return result(
        invoice,
        `Reviewed QuickBooks changes to ${invoice.number}`,
      );
    }
    const input = parseCommandInput(
      "invoice.payment.import",
      raw,
      helpers.fail,
    );
    const invoice = findInvoice(input.invoiceId);
    const record = source(
      input.provider,
      input.provider === "quickbooks" ? "payment" : "transaction",
      input.externalId,
    );
    const allocation = receiptAllocation(
      state,
      record,
      invoice,
      input.amountCents,
    );
    if (allocation.error)
      helpers.fail(allocation.error.message, allocation.error.status);
    const amountCents = allocation.amountCents!;
    const payment = recordPayment(invoice, {
      amountCents,
      date: record.date,
      reference:
        `${providerNames[record.provider]} ${record.entity} ${record.id}`.slice(
          0,
          200,
        ),
      evidence: `Imported from ${sourceText(record)}${record.account ? ` · ${record.account}` : ""}`,
      external: reference(record),
    });
    return result(
      invoice,
      `Imported ${providerNames[record.provider]} receipt for ${invoice.number}`,
      { paymentId: payment.id },
    );
  }
  const input = parseCommandInput("invoice.payment", raw, helpers.fail);
  const invoice = findInvoice(input.id);
  const payment = recordPayment(invoice, input);
  return result(invoice, `Recorded payment against ${invoice.number}`, {
    paymentId: payment.id,
  });
}
