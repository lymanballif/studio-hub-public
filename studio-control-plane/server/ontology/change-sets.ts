import { createHash } from "node:crypto";
import { z } from "zod";
import type { Person, StudioState } from "../../shared/types.js";
import type {
  PreparedEffect,
  PreparedStepInput,
  PreparedStep,
} from "../../shared/ontology-actions.js";
import {
  applyAction,
  authorizeReplay,
  DomainError,
  visibleState,
} from "../domain.js";
import { withPreparedIds } from "../domain-ids.js";
import { validateStudioState } from "../studio-data.js";
import { operationalSourceHash } from "../operational-review.js";
import { canAccessFinance } from "../../shared/permissions.js";
import { resolvePreparedStepPayload } from "./actions.js";

export const prepareChangeSetSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    summary: z.string().trim().max(240).default("Review studio changes"),
    steps: z.array(z.unknown()).min(1).max(20),
    evidence: z
      .array(
        z
          .object({
            type: z.enum(["Source", "Review"]),
            id: z.string().min(1).max(200),
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();
export const commitChangeSetSchema = z
  .object({
    id: z.string().uuid(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: z
      .string()
      .min(8)
      .max(200)
      .refine(
        (value) => !value.startsWith("change-set:"),
        "This retry-key namespace is reserved for child receipts.",
      ),
  })
  .strict();
export const canonicalValue = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonicalValue)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonicalValue(item)]),
        )
      : value;
export const contentDigest = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalValue(value)))
    .digest("hex");
export const staleChangeSet = () =>
  new DomainError(
    409,
    "This prepared change is stale. Prepare and review a new change set.",
    "CHANGE_SET_STALE",
  );

// Explicit readable fields: a diff never serializes whole domain records. Values
// still come from visibleState, so reviewed narrative and finance policy apply.
const effectCollections = [
  {
    type: "Project",
    collection: "projects",
    fields: [
      "name",
      "reference",
      "phase",
      "health",
      "startDate",
      "forecastDate",
      "status",
      "revision",
    ],
  },
  {
    type: "Deliverable",
    collection: "deliverables",
    fields: [
      "title",
      "reference",
      "projectId",
      "description",
      "status",
      "dueDate",
      "obligations",
      "revision",
    ],
  },
  {
    type: "Assignment",
    collection: "assignments",
    fields: [
      "title",
      "reference",
      "projectId",
      "deliverableId",
      "description",
      "makerId",
      "reviewerId",
      "dueDate",
      "reviewDate",
      "estimatedHours",
      "remainingHours",
      "remainingUpdatedAt",
      "blocker",
      "status",
      "boardOrder",
      "version",
      "revision",
    ],
  },
  {
    type: "Review",
    collection: "reviews",
    fields: [
      "projectId",
      "assignmentId",
      "version",
      "status",
      "reviewerId",
      "revision",
    ],
  },
] as const;
export function changeSetEffects(
  before: StudioState,
  after: StudioState,
  actor: Person,
): PreparedEffect[] {
  const from = visibleState(before, actor),
    to = visibleState(after, actor),
    effects: PreparedEffect[] = [];
  for (const { type, collection, fields } of effectCollections) {
    const previous = new Map(from[collection].map((row) => [row.id, row]));
    for (const row of to[collection]) {
      const old = previous.get(row.id),
        left: Record<string, unknown> = {},
        right: Record<string, unknown> = {};
      for (const field of fields) {
        const a = old
          ? ((old as unknown as Record<string, unknown>)[field] ?? null)
          : null;
        const b = (row as unknown as Record<string, unknown>)[field] ?? null;
        if (
          !old ||
          JSON.stringify(canonicalValue(a)) !==
            JSON.stringify(canonicalValue(b))
        ) {
          left[field] = a;
          right[field] = b;
        }
      }
      if (Object.keys(right).length)
        effects.push({
          type,
          id: row.id,
          operation: old ? "update" : "create",
          before: old ? left : null,
          after: right,
        });
    }
  }
  // Saving ordinary task text can also publish its reviewed operational form.
  // Finance readers already see the original, so their own record diff alone
  // cannot reveal that audience change. Show the exact newly shared text too.
  for (const { collection } of effectCollections) {
    const ids = new Set(
      [...from[collection], ...to[collection]].map((row) => row.id),
    );
    const rawBefore = new Map(before[collection].map((row) => [row.id, row])),
      rawAfter = new Map(after[collection].map((row) => [row.id, row]));
    const viewBefore = new Map(from[collection].map((row) => [row.id, row])),
      viewAfter = new Map(to[collection].map((row) => [row.id, row]));
    const reviewsBefore = new Map(
      (before.operationalReviews ?? [])
        .filter((row) => row.collection === collection)
        .map((row) => [row.recordId, row]),
    );
    const reviewsAfter = new Map(
      (after.operationalReviews ?? [])
        .filter((row) => row.collection === collection)
        .map((row) => [row.recordId, row]),
    );
    for (const id of ids) {
      const publication = (side: "before" | "after") => {
        const source = (side === "before" ? rawBefore : rawAfter).get(id),
          readable = (side === "before" ? viewBefore : viewAfter).get(id);
        if (!source || !readable) return null;
        const review = (side === "before" ? reviewsBefore : reviewsAfter).get(
          id,
        );
        if (
          !review ||
          review.sourceHash !== operationalSourceHash(collection, source)
        )
          return null;
        const fields = Object.fromEntries(
          Object.entries(review.fields).filter(([key, value]) => {
            if (canAccessFinance(actor)) return true;
            if (key.startsWith("obligations.") && "obligations" in readable)
              return readable.obligations.some(
                (item) =>
                  key === `obligations.${item.id}.label` &&
                  item.label === value,
              );
            return (
              (readable as unknown as Record<string, unknown>)[key] === value
            );
          }),
        );
        return Object.keys(fields).length
          ? {
              audience: "People with access to this project",
              publishedFields: fields,
            }
          : null;
      };
      const left = publication("before"),
        right = publication("after");
      if (contentDigest(left) !== contentDigest(right))
        effects.push({
          type: "OperationalPublication",
          id,
          operation: left ? "update" : "create",
          before: left,
          after: right,
        });
    }
  }
  return effects;
}

function semanticValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(semanticValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["revision", "reviewedAt"].includes(key))
      .map(([key, item]) => [
        key,
        semanticValue(
          key === "operationalReviews" && Array.isArray(item)
            ? [...item].sort((a, b) =>
                `${a.collection}:${a.recordId}`.localeCompare(
                  `${b.collection}:${b.recordId}`,
                ),
              )
            : item,
        ),
      ]),
  );
}
export type SimulatedChild = {
  key: string;
  action: PreparedStepInput["action"];
  payload: Record<string, unknown>;
  before: StudioState;
  after: StudioState;
  changed: ReturnType<typeof applyAction>;
  outcome: "applied" | "unchanged";
};
export function simulateChangeSet(
  original: StudioState,
  actor: Person,
  steps: PreparedStepInput[],
  seed: string,
  effectiveAt: Date,
  projectionActor: Person = actor,
) {
  return withPreparedIds(seed, () => {
    const candidate = structuredClone(original),
      authority = structuredClone(original),
      results = new Map<string, Record<string, unknown>>();
    const children: SimulatedChild[] = [],
      preparedSteps: PreparedStep[] = [];
    for (const step of steps) {
      const payload = resolvePreparedStepPayload(step, results),
        before = structuredClone(candidate);
      const currentActor = candidate.people.find(
        (person) => person.id === actor.id && person.active !== false,
      );
      if (!currentActor || contentDigest(currentActor) !== contentDigest(actor))
        throw new DomainError(
          403,
          "A change set cannot change its own authority.",
          "CHANGE_SET_AUTHORITY_CHANGED",
        );
      // Check against original rights as well as the sequential candidate. Newly
      // created work is added to authority; edits never grant further privileges.
      authorizeReplay(authority, actor, step.action, payload, before);
      const changed = applyAction(
        candidate,
        currentActor,
        step.action,
        payload,
        effectiveAt,
      );
      const modeled = new Set([
        "projects",
        "deliverables",
        "assignments",
        "reviews",
        "operationalReviews",
        "workReferenceRegistry",
        "schemaVersion",
      ]);
      for (const key of new Set([
        ...Object.keys(before),
        ...Object.keys(candidate),
      ])) {
        if (
          !modeled.has(key) &&
          contentDigest(
            (before as unknown as Record<string, unknown>)[key] ?? null,
          ) !==
            contentDigest(
              (candidate as unknown as Record<string, unknown>)[key] ?? null,
            )
        ) {
          throw new DomainError(
            422,
            "This command has consequences outside the supported work preview. Use its dedicated workflow.",
            "CHANGE_SET_UNMODELED_EFFECT",
          );
        }
      }
      const outcome =
        contentDigest(semanticValue(before)) ===
        contentDigest(semanticValue(candidate))
          ? "unchanged"
          : "applied";
      if (outcome === "unchanged") Object.assign(candidate, before);
      for (const collection of ["assignments", "deliverables"] as const) {
        for (const row of candidate[collection])
          if (!authority[collection].some((old) => old.id === row.id))
            (authority[collection] as { id: string }[]).push(
              structuredClone(row),
            );
      }
      results.set(step.key, changed.result);
      preparedSteps.push({ ...step, result: changed.result });
      children.push({
        key: step.key,
        action: step.action,
        payload,
        before,
        after: structuredClone(candidate),
        changed,
        outcome,
      });
    }
    validateStudioState(candidate);
    // Review the sequence, including a field changed and later restored. Each
    // accepted child also has its own durable receipt, activity and intents.
    const effects = children.flatMap((child, index) =>
      changeSetEffects(child.before, child.after, projectionActor).map(
        (effect) => ({ ...effect, stepKey: child.key, stepIndex: index + 1 }),
      ),
    );
    if (
      effects.length > 200 ||
      Buffer.byteLength(JSON.stringify(effects)) > 256_000
    )
      throw new DomainError(
        422,
        "This change has too many effects for one review. Split it into smaller change sets.",
        "CHANGE_SET_TOO_LARGE",
      );
    return {
      state: candidate,
      steps: preparedSteps,
      effects,
      children,
      outcome: children.some((child) => child.outcome === "applied")
        ? ("applied" as const)
        : ("unchanged" as const),
    };
  });
}

export function validateChangeSetEvidence(
  state: StudioState,
  actor: Person,
  evidence: z.infer<typeof prepareChangeSetSchema>["evidence"],
) {
  const projected = visibleState(state, actor);
  for (const item of evidence) {
    const source =
      item.type === "Source"
        ? projected.sources.find((row) => row.id === item.id)
        : projected.reviews.find((row) => row.id === item.id);
    if (!source || (source.version ?? 1) !== item.version)
      throw new DomainError(
        409,
        "Referenced evidence is unavailable or changed. Read current evidence before preparing.",
        "CHANGE_SET_EVIDENCE_STALE",
      );
  }
}
