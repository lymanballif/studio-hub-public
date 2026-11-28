import { z } from "zod";

export const PAYMENT_TERMS_SCHEMA_VERSION = 11;
const day = z
  .string()
  .regex(/^(20\d{2}|2100)-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date between 2000 and 2100",
  );
const cents = z.number().int().min(0).max(100_000_000_000);
export const paymentTermsSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("Installments"),
      installments: z
        .array(
          z
            .object({
              id: z.string().trim().min(1).max(200),
              date: day,
              amountCents: cents,
            })
            .strict(),
        )
        .min(1)
        .max(240),
    })
    .strict()
    .superRefine((terms, context) => {
      if (
        new Set(terms.installments.map((row) => row.id)).size !==
        terms.installments.length
      )
        context.addIssue({
          code: "custom",
          message: "Each installment needs a unique identity.",
        });
      if (
        terms.installments.reduce((sum, row) => sum + row.amountCents, 0) >
        100_000_000_000
      )
        context.addIssue({
          code: "custom",
          message: "The installment total exceeds the supported project fee.",
        });
    }),
  z
    .object({
      kind: z.literal("Monthly"),
      amountCents: cents,
      startDate: day,
      endDate: day.nullable(),
    })
    .strict()
    .refine(
      (terms) => terms.endDate == null || terms.endDate >= terms.startDate,
      "The retainer end date must be on or after its start date.",
    ),
]);
