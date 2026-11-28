/** Billing expectations, separate from invoices, receipts and earned revenue. */
export type PaymentTerms =
  | {
      kind: "Installments";
      installments: { id: string; date: string; amountCents: number }[];
    }
  | {
      kind: "Monthly";
      amountCents: number;
      startDate: string;
      endDate: string | null;
    };

export interface ScheduledPayment {
  date: string;
  amountCents: number;
}

/** The start day's anniversary is clamped in short months, without drifting. */
export function scheduledPayments(
  terms: PaymentTerms,
  through: string,
): ScheduledPayment[] {
  if (terms.kind === "Installments")
    return terms.installments
      .map(({ date, amountCents }) => ({ date, amountCents }))
      .sort((a, b) => a.date.localeCompare(b.date));
  const end = [through, terms.endDate ?? "2100-12-31", "2100-12-31"].sort()[0];
  const [year, month, day] = terms.startDate.split("-").map(Number);
  const result: ScheduledPayment[] = [];
  for (
    let index = year * 12 + month - 1;
    index <= Number(end.slice(0, 4)) * 12 + Number(end.slice(5, 7)) - 1;
    index++
  ) {
    const y = Math.floor(index / 12),
      m = index % 12;
    const date = new Date(
      Date.UTC(
        y,
        m,
        Math.min(day, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()),
      ),
    )
      .toISOString()
      .slice(0, 10);
    if (date >= terms.startDate && date <= end)
      result.push({ date, amountCents: terms.amountCents });
  }
  return result;
}

/** Issued invoice totals consume the oldest scheduled billing first, including advances. */
export function remainingPayments(
  payments: ScheduledPayment[],
  invoicedCents: number,
  capCents = Infinity,
): ScheduledPayment[] {
  let invoiced = invoicedCents,
    capacity = capCents;
  return payments.map((payment) => {
    const consumed = Math.min(invoiced, payment.amountCents);
    invoiced -= consumed;
    const amountCents = Math.min(capacity, payment.amountCents - consumed);
    capacity -= amountCents;
    return { date: payment.date, amountCents };
  });
}
