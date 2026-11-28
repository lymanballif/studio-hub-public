import { z } from "zod";
const id = z.string().trim().min(1).max(300);
const email = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const optionalText = (max: number) => z.string().trim().max(max).default("");
export const captureSelectionSchema = z
  .object({
    autoSync: z.boolean().default(false),
    mailbox: email,
    labelIds: z.array(id).min(1).max(10),
    calendarId: id.default("primary"),
    includeCalendar: z.boolean().default(false),
    visibility: z.enum(["metadata", "body"]).default("metadata"),
    historyDays: z.number().int().min(1).max(90).default(30),
    internalDomains: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/),
      )
      .min(1)
      .max(20),
    excludedEmails: z.array(email).max(100).default([]),
  })
  .strict();
export const captureImportSchema = z
  .object({
    captureId: id,
    expectedCaptureRevision: z.number().int().positive(),
    organizationId: id.optional(),
    contactId: id.optional(),
    opportunityId: id.optional(),
    createContact: z.boolean().optional(),
    createOpportunity: z.boolean().optional(),
    ownerId: id.optional(),
    responseDueAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export const captureTriageSchema = z
  .object({
    id,
    expectedCaptureRevision: z.number().int().positive(),
    ownerId: id.nullable().optional(),
    responseDueAt: z.iso.datetime({ offset: true }).nullable().optional(),
    suppressed: z.boolean().optional(),
  })
  .strict();
export const captureIntakeSchema = z
  .object({
    eventId: id,
    externalId: id,
    type: z.enum([
      "inquiry.created",
      "booking.created",
      "booking.rescheduled",
      "booking.cancelled",
      "booking.completed",
    ]),
    occurredAt: z.iso.datetime({ offset: true }),
    email,
    name: optionalText(200),
    company: optionalText(200),
    subject: optionalText(500),
    content: optionalText(12000),
    participants: z.array(email).max(30).default([]),
    referrer: optionalText(500),
    campaign: z
      .record(
        z
          .string()
          .regex(/^(utm_source|utm_medium|utm_campaign|utm_term|utm_content)$/),
        z.string().max(300),
      )
      .default({}),
    sourceUrl: z
      .union([
        z.literal(""),
        z
          .url()
          .max(2048)
          .refine((value) => {
            const url = new URL(value);
            return (
              url.protocol === "https:" &&
              !url.username &&
              !url.password &&
              !url.search &&
              !url.hash
            );
          }, "Use a public HTTPS page without tracking or access parameters."),
      ])
      .default(""),
    meetingStartsAt: z.iso.datetime({ offset: true }).nullable().default(null),
    meetingEndsAt: z.iso.datetime({ offset: true }).nullable().default(null),
    ownerId: id.nullable().default(null),
    responseDueAt: z.iso.datetime({ offset: true }).nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.type === "inquiry.created" && !value.content.trim())
      ctx.addIssue({
        code: "custom",
        message: "Keep the actual inquiry message.",
        path: ["content"],
      });
    if (
      value.meetingStartsAt &&
      value.meetingEndsAt &&
      value.meetingStartsAt >= value.meetingEndsAt
    )
      ctx.addIssue({
        code: "custom",
        message: "The meeting must end after it starts.",
      });
  });
export type CaptureIntakeInput = z.infer<typeof captureIntakeSchema>;
