import { z } from "zod";
import { relationships } from "../shared/person-rates.js";
const cents = z.number().int().min(0).max(100000000000);
export const relationshipSchema = z.enum(relationships);
export const rateSettingsSchema = z
  .object({
    basis: z.enum([
      "Monthly salary",
      "Day rate",
      "Yearly salary",
      "Hourly rate",
      "Flat fee",
    ]),
    amountCents: cents.nullable(),
    hoursPerWeek: z.number().positive().max(168),
    weeksPerYear: z.number().positive().max(52),
    hoursPerDay: z.number().positive().max(24),
    feeHours: z.number().positive().max(100000).nullable(),
    annualTeamCostCents: cents,
  })
  .strict();

export const datedRateSchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    relationship: relationshipSchema,
    settings: rateSettingsSchema,
    costRateCents: cents.nullable(),
    recordedBy: z.string().min(1),
    recordedAt: z.string().datetime({ offset: true }),
  })
  .strict();
