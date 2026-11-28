import { z } from "zod";
import { assistantFormSchema } from "./assistant-form-schema.js";
import type { AssistantResponse } from "./assistant.js";

export const ASSISTANT_STREAM_TYPE = "application/x-ndjson";
export const ASSISTANT_EVENT_BYTES = 1024 * 1024;
export const ASSISTANT_STREAM_BYTES = 2 * 1024 * 1024;
export const ASSISTANT_STAGES = ["reading", "preparing", "checking"] as const;
export type AssistantStage = (typeof ASSISTANT_STAGES)[number];
export const ASSISTANT_STAGE_LABELS: Record<AssistantStage, string> = {
  reading: "Reading your studio records…",
  preparing: "Preparing your answer…",
  checking: "Checking the latest records…",
};
const text = z.string().max(8000),
  id = z.string().min(1).max(200),
  number = z.number().finite();
const link = z.object({
  kind: z.enum(["project", "assignment", "client", "person", "page"]),
  id,
});
const base = { id, title: text, datasetId: id.optional() };
const metric = z.object({
  label: text,
  value: number,
  decimals: z.number().int().min(0).max(10).optional(),
  suffix: text.optional(),
  context: text,
});
const view = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("table"),
    columns: z
      .array(
        z.object({ key: id, label: text, numeric: z.boolean().optional() }),
      )
      .max(30),
    rows: z
      .array(
        z.object({
          key: id,
          cells: z.record(
            z.string(),
            z.union([text, number, z.boolean(), z.null()]),
          ),
          link: link.optional(),
        }),
      )
      .max(50),
    truncated: z.boolean(),
  }),
  z.object({
    ...base,
    kind: z.literal("bar-chart"),
    period: text,
    unit: text,
    valueLabel: text,
    categoryLabel: text,
    data: z
      .array(
        z.object({
          key: id,
          label: text,
          axisLabel: text.optional(),
          value: number,
        }),
      )
      .max(50),
  }),
  z.object({
    ...base,
    kind: z.literal("metrics"),
    metrics: z.array(metric).max(20),
  }),
  z.object({
    ...base,
    kind: z.literal("gauge"),
    value: number,
    max: number,
    label: text,
    detail: text,
  }),
  z.object({
    ...base,
    kind: z.literal("records"),
    records: z
      .array(
        z.object({
          key: id,
          title: text,
          subtitle: text,
          badge: text.optional(),
          link,
        }),
      )
      .max(50),
  }),
]);
export const assistantComponentSchema = z.discriminatedUnion("kind", [
  z
    .object({
      id,
      kind: z.literal("action-form"),
      form: assistantFormSchema,
      selection: z
        .object({
          source: z.enum(["jev", "fallback"]),
          confidence: z.number().min(0).max(1).nullable(),
        })
        .optional(),
    })
    .strict(),
  z
    .object({
      id,
      selection: z
        .object({
          source: z.enum(["jev", "fallback"]),
          confidence: z.number().min(0).max(1).nullable(),
        })
        .optional(),
      kind: z.literal("time-tracker"),
      projectId: id.nullable(),
      assignmentId: id.nullable(),
      note: z.string().max(5000),
    })
    .strict(),
  z
    .object({
      id,
      selection: z
        .object({
          source: z.enum(["jev", "fallback"]),
          confidence: z.number().min(0).max(1).nullable(),
        })
        .optional(),
      kind: z.literal("package-approval"),
      opportunityId: id.nullable(),
      offerIds: z.array(id).max(100),
      expectedRevision: z.number().int().nonnegative(),
      evidence: z.string().max(4000),
      request: z.string().max(4000),
      route: z.string().max(200).optional(),
    })
    .strict(),
]);
const selection = z.object({
  viewId: id.nullable(),
  source: z.enum(["jev", "fallback"]),
  confidence: number.min(0).max(1).nullable(),
});
const uniqueViews = (value: {
  views: { id: string }[];
  selection: { viewId: string | null };
}) =>
  new Set(value.views.map((row) => row.id)).size === value.views.length &&
  (!value.selection.viewId ||
    value.views.some((row) => row.id === value.selection.viewId));
/** Views shown while the text is still being written. Each is freshness-checked at delivery and replaced by the result. */
export const assistantPreviewSchema = z
  .object({ views: z.array(view).min(1).max(12), selection })
  .refine(uniqueViews, "Invalid preview selection");
export type AssistantPreview = z.infer<typeof assistantPreviewSchema>;
const effectValue = z.json();
export const assistantChangeSetSchema = z
  .object({
    id,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    status: z.enum(["prepared", "applied"]),
    summary: z.string().max(500),
    createdAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    expectedRevision: z.number().int().positive(),
    stepCount: z.number().int().min(1).max(20),
    effects: z
      .array(
        z
          .object({
            type: id,
            id,
            operation: z.enum(["create", "update"]),
            stepKey: z.string().min(1).max(64).optional(),
            stepIndex: z.number().int().min(1).max(20).optional(),
            before: z.record(z.string(), effectValue).nullable(),
            after: z.record(z.string(), effectValue).nullable(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();
export const assistantResultSchema: z.ZodType<AssistantResponse> = z
  .object({
    reply: text,
    views: z.array(view).max(12),
    selection,
    proposals: z
      .array(
        z.object({
          id,
          action: id,
          summary: text,
          payload: z.record(z.string(), z.unknown()),
          fields: z
            .array(z.object({ label: text, value: z.string().max(24000) }))
            .max(1000),
          expectedRevision: z.number().int().nonnegative(),
        }),
      )
      .max(3),
    components: z.array(assistantComponentSchema).max(3).optional(),
    changeSets: z.array(assistantChangeSetSchema).max(1).optional(),
    executions: z
      .array(
        z.object({
          action: id,
          summary: text,
          receiptId: id,
          revision: z.number().int().nonnegative(),
          result: z.record(z.string(), z.unknown()),
        }),
      )
      .max(5)
      .optional(),
    steps: z.array(id).max(160),
    model: text,
    revision: z.number().int().nonnegative(),
    requestId: id.optional(),
    mentions: z
      .array(z.object({ text: z.string().min(2).max(200), link }))
      .max(40)
      .optional(),
    suggestions: z.array(z.string().min(2).max(160)).max(3).optional(),
    timings: z
      .object({
        totalMs: number.nonnegative(),
        chatMs: number.nonnegative(),
        toolMs: number.nonnegative(),
        selectionMs: number.nonnegative(),
        rounds: z.number().int().nonnegative(),
        lookupMs: number.nonnegative().optional(),
        previewMs: number.nonnegative().optional(),
        firstTextMs: number.nonnegative().optional(),
      })
      .optional(),
  })
  .superRefine((result, context) => {
    if (!uniqueViews(result))
      context.addIssue({ code: "custom", message: "Invalid result selection" });
  });
// Streamed text arrives in many small events, so the sequence bound is generous; the byte budgets still cap the stream.
const envelope = { requestId: id, sequence: z.number().int().min(0).max(5000) };
export const assistantEventSchema = z.discriminatedUnion("type", [
  z.object({ ...envelope, type: z.literal("accepted") }).strict(),
  z
    .object({
      ...envelope,
      type: z.literal("progress"),
      stage: z.enum(ASSISTANT_STAGES),
    })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("preview"),
      preview: assistantPreviewSchema,
    })
    .strict(),
  /** Reply text as it is written. `reset` discards earlier draft text; the result's reply always replaces the draft. */
  z
    .object({
      ...envelope,
      type: z.literal("text"),
      delta: z.string().max(8000),
      reset: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("result"),
      result: assistantResultSchema,
    })
    .strict(),
  z
    .object({
      ...envelope,
      type: z.literal("error"),
      message: z.string().max(1000),
      status: z.number().int().min(400).max(599),
    })
    .strict(),
]);
export type AssistantStreamEvent = z.infer<typeof assistantEventSchema>;
