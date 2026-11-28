import { z } from "zod";
const rate = z
  .object({
    cents: z.number().int().min(0).max(1000000000),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .strict();
export const timeSettingsSchema = z
  .object({
    defaultRate: rate.nullable().optional(),
    clientRates: z.record(z.string().max(200), rate).optional(),
    projectRates: z.record(z.string().max(200), rate).optional(),
    personProjectRates: z.record(z.string().max(401), rate).optional(),
    costRates: z
      .array(
        z
          .object({
            personId: z.string().max(200),
            from: z.iso.date(),
            cents: z.number().int().min(0).max(1000000000).nullable(),
          })
          .strict(),
      )
      .max(10000)
      .optional(),
  })
  .strict();
export const tagsSchema = z.array(z.string().trim().min(1).max(100)).max(50);
export const timeExtensionShape = {
  tags: tagsSchema.optional(),
  billRateCents: z.number().int().min(0).max(1000000000).nullable().optional(),
  billCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  costRateFallback: z.boolean().optional(),
  splitGroupId: z.string().min(1).max(200).optional(),
  editHistory: z
    .array(
      z
        .object({
          actorId: z.string().min(1).max(200),
          recordedAt: z.string().datetime({ offset: true }),
          changes: z.record(
            z.string().max(100),
            z.object({ before: z.unknown(), after: z.unknown() }).strict(),
          ),
        })
        .strict(),
    )
    .max(10000)
    .optional(),
};

// Command patches may delete one map key without accepting null in stored settings.
export const timeSettingsPatchSchema = timeSettingsSchema.extend({
  clientRates: z.record(z.string().max(200), rate.nullable()).optional(),
  projectRates: z.record(z.string().max(200), rate.nullable()).optional(),
  personProjectRates: z.record(z.string().max(401), rate.nullable()).optional(),
});
