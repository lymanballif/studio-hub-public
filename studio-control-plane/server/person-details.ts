import { z } from "zod";
import {
  contactMethods,
  tshirtSizes,
  validPersonalTimezone,
} from "../shared/person-details.js";

const text = (max: number) => z.string().trim().max(max).optional();
const email = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((value) => value.toLowerCase()),
  ])
  .optional();

// The same optional fields validate commands and stored records. Missing details in
// older studios stay missing; blank strings explicitly clear an entered value.
export const personalDetailsSchema = z
  .object({
    personalEmail: email,
    newApologyEmail: email,
    phoneNumber: text(100),
    preferredContactMethod: z.enum(["", ...contactMethods]).optional(),
    telegramUsername: text(100),
    discordUsername: text(100),
    githubUsername: text(100),
    website: z
      .union([
        z.literal(""),
        z
          .string()
          .trim()
          .url()
          .max(2000)
          .refine(
            (value) => /^https?:\/\//i.test(value),
            "Use an HTTP or HTTPS website address",
          ),
      ])
      .optional(),
    homeAddress: text(2000),
    timezone: z
      .string()
      .trim()
      .max(100)
      .refine(
        (value) => !value || validPersonalTimezone(value),
        "Use a timezone such as America/Denver",
      )
      .optional(),
    tshirtSize: z.enum(["", ...tshirtSizes]).optional(),
    notes: text(4000),
  })
  .strict();
