import type { Invoice } from "./types.js";

type Snapshot = Pick<Invoice, "status" | "amountCents" | "paidCents">;
type InvoiceEvent =
  | { type: "issue" }
  | { type: "void" }
  | { type: "payment"; amountCents: number }
  | { type: "reverse-payment"; amountCents: number };
type Result =
  | { ok: true; status: Invoice["status"]; paidCents: number }
  | { ok: false; message: string; status: 409 };

/** The caller checks dates, authorization, duplicate payments and evidence, and
 * persists the invoice and payment ledger together. */
export function invoiceTransition(
  invoice: Snapshot,
  event: InvoiceEvent,
): Result {
  if (event.type === "issue") {
    if (invoice.status !== "Draft")
      return {
        ok: false,
        message: "Only a draft can be recorded as issued.",
        status: 409,
      };
    return {
      ok: true,
      status: invoice.amountCents === 0 ? "Paid" : "Issued",
      paidCents: invoice.paidCents,
    };
  }
  if (event.type === "void") {
    if (invoice.status === "Void")
      return {
        ok: false,
        message: "This invoice is already void.",
        status: 409,
      };
    if (invoice.paidCents > 0)
      return {
        ok: false,
        message:
          "Reconcile or reverse the recorded payments before voiding the invoice.",
        status: 409,
      };
    return { ok: true, status: "Void", paidCents: invoice.paidCents };
  }
  if (event.type === "reverse-payment") {
    if (invoice.paidCents < event.amountCents)
      return {
        ok: false,
        message: "The payment balance needs reconciliation before reversal.",
        status: 409,
      };
    return {
      ok: true,
      status: "Issued",
      paidCents: invoice.paidCents - event.amountCents,
    };
  }
  if (invoice.status === "Draft" || invoice.status === "Void")
    return {
      ok: false,
      message: "Record an issued invoice before its payment.",
      status: 409,
    };
  const paidCents = invoice.paidCents + event.amountCents;
  return {
    ok: true,
    status: paidCents === invoice.amountCents ? "Paid" : "Issued",
    paidCents,
  };
}
