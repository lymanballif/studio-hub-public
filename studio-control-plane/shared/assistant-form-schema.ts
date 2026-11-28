import { z } from "zod";
import type {
  AssistantForm,
  FormField,
  FormOption,
  FormValue,
} from "./assistant-form.js";
const option: z.ZodType<FormOption> = z
  .object({
    value: z.union([
      z.string().max(8000),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ]),
    label: z.string().max(500),
    projectId: z.string().nullable().optional(),
    clientId: z.string().nullable().optional(),
  })
  .strict();
const value = z.json() as z.ZodType<FormValue>;
const field: z.ZodType<FormField> = z.lazy(() =>
  z
    .object({
      key: z.string().max(200),
      path: z.string().max(1000),
      label: z.string().max(500),
      kind: z.enum([
        "string",
        "number",
        "boolean",
        "object",
        "array",
        "record",
        "union",
        "value",
      ]),
      required: z.boolean(),
      nullable: z.boolean(),
      control: z.enum([
        "input",
        "textarea",
        "select",
        "radio",
        "number",
        "checkbox",
        "date",
        "datetime",
        "group",
        "list",
        "dictionary",
        "variant",
        "value",
      ]),
      group: z.enum(["primary", "details"]),
      description: z.string().max(800).optional(),
      defaultValue: value.optional(),
      constant: value.optional(),
      min: z.number().finite().optional(),
      max: z.number().finite().optional(),
      minLength: z.number().int().optional(),
      maxLength: z.number().int().optional(),
      integer: z.boolean().optional(),
      money: z.boolean().optional(),
      currency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
      emptyAllowed: z.boolean().optional(),
      keyOptions: z.string().max(100).optional(),
      options: z.array(option).max(500).optional(),
      optionSet: z.string().max(100).optional(),
      fields: z.array(field).max(100).optional(),
      item: field.optional(),
      variants: z
        .array(z.object({ label: z.string().max(500), field }).strict())
        .max(30)
        .optional(),
    })
    .strict(),
);
export const assistantFormSchema: z.ZodType<AssistantForm> = z
  .object({
    timezone: z.string().min(1).max(100),
    action: z.string().min(1).max(100),
    title: z.string().max(500),
    summary: z.string().max(500),
    fields: z.array(field).max(100),
    optionSets: z.record(z.string(), z.array(option).max(500)),
    values: z.record(z.string(), value),
    expectedRevision: z.number().int().nonnegative(),
    valid: z.boolean(),
    error: z.string().max(1000).optional(),
    current: z
      .array(
        z.object({ label: z.string().max(500), value: z.string().max(24000) }),
      )
      .max(1000)
      .optional(),
    review: z
      .array(
        z.object({ label: z.string().max(500), value: z.string().max(24000) }),
      )
      .max(1000),
    mode: z.enum(["form", "review"]),
    selection: z
      .object({
        source: z.enum(["jev", "fallback"]),
        confidence: z.number().min(0).max(1).nullable(),
      })
      .strict(),
  })
  .strict();
