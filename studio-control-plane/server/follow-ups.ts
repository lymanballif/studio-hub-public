import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import type { FollowUpTargetType } from "../shared/follow-ups.js";
import { canAccessFinance } from "../shared/permissions.js";
import { relationshipDay } from "./relationship-schemas.js";
import {
  assertOperationalReviewRoom,
  operationalReview,
} from "./operational-review.js";

export const FOLLOW_UP_SCHEMA_VERSION = 22;
export const FOLLOW_UP_COMPLETION_LIMIT = 20000;
const id = z.string().trim().min(1).max(200);
const targetType = z.enum(["company", "contact", "opportunity"]);
const target = {
  targetType,
  targetId: id,
  expectedRevision: z.number().int().positive(),
};
export const followUpCompleteSchema = z
  .object({
    ...target,
    outcome: z.string().trim().min(1).max(12000),
    nextFollowUp: z
      .object({
        date: relationshipDay,
        text: z.string().trim().min(1).max(12000),
      })
      .strict()
      .optional(),
  })
  .strict();
export const followUpRescheduleSchema = z
  .object({ ...target, date: relationshipDay })
  .strict();
export const followUpCompletionSchema = z
  .object({
    id,
    targetType,
    targetId: id,
    ownerId: id.nullable(),
    scheduledOn: relationshipDay,
    action: z.string().max(12000),
    outcome: z.string().trim().min(1).max(12000),
    completedAt: z.string().datetime({ offset: true }),
    completedBy: id,
  })
  .strict();
type Fail = (message: string, status?: number) => never;
export const followUpCollection = (type: FollowUpTargetType) =>
  type === "company"
    ? "organizations"
    : type === "contact"
      ? "contacts"
      : "opportunities";
export function authorizeFollowUp(
  actor: Person,
  action: string,
  fail: Fail,
): boolean {
  if (action !== "followup.complete" && action !== "followup.reschedule")
    return false;
  if (
    actor.active === false ||
    actor.type !== "Employee" ||
    !["Partner", "Operations"].includes(actor.role)
  )
    fail("Only internal Partners and Operations can manage follow-ups.", 403);
  return true;
}
export function applyFollowUp(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  fail: Fail,
  at: string,
): Record<string, unknown> {
  authorizeFollowUp(actor, action, fail);
  const parsed = (
    action === "followup.complete"
      ? followUpCompleteSchema
      : followUpRescheduleSchema
  ).safeParse(raw);
  if (!parsed.success)
    return fail(parsed.error.issues.map((issue) => issue.message).join("; "));
  const p = parsed.data,
    collection = followUpCollection(p.targetType);
  const nextDate = "date" in p ? p.date : p.nextFollowUp?.date;
  if (nextDate && nextDate < state.studio.today)
    fail("Choose today or a future date for the next follow-up.");
  const record =
    state[collection]?.find((item) => item.id === p.targetId) ??
    fail("Follow-up record not found.", 404);
  if ((record.revision ?? 1) !== p.expectedRevision)
    fail("This follow-up changed. Reopen it before saving.", 409);
  const opportunity =
    p.targetType === "opportunity"
      ? state.opportunities.find((item) => item.id === p.targetId)!
      : null;
  if (
    opportunity &&
    (opportunity.lifecycle !== "Active" || opportunity.convertedProjectId)
  )
    fail(
      "Only an active opportunity before project handoff has a pending follow-up.",
      409,
    );
  const pending = record as unknown as {
    nextFollowUpOn?: string | null;
    nextFollowUp?: string;
    relationshipOwnerId?: string | null;
    nextActionDate?: string | null;
    nextAction?: string;
    ownerId?: string | null;
    revision?: number;
  };
  const dateKey = opportunity ? "nextActionDate" : "nextFollowUpOn";
  const textKey = opportunity ? "nextAction" : "nextFollowUp";
  const scheduledOn = pending[dateKey];
  if (!scheduledOn)
    fail(
      "This record has no scheduled follow-up to complete or reschedule.",
      409,
    );
  if (action === "followup.reschedule" && "date" in p) {
    pending[dateKey] = p.date;
    pending.revision = (pending.revision ?? 1) + 1;
    return { id: record.id, targetType: p.targetType };
  }
  if (!("outcome" in p)) return fail("Choose a completion outcome.");
  const actionText = pending[textKey] ?? "";
  if (
    !canAccessFinance(actor) &&
    actionText &&
    operationalReview(state, collection, record)?.fields[textKey] !== actionText
  )
    fail(
      "This follow-up needs Partner review before it can be completed.",
      409,
    );
  if ((state.followUpCompletions?.length ?? 0) >= FOLLOW_UP_COMPLETION_LIMIT)
    fail(
      "The studio has reached its follow-up history limit. Export and review records before adding more.",
      409,
    );
  assertOperationalReviewRoom(state, [
    { collection, id: record.id },
    { collection: "followUpCompletions" },
  ]);
  const completion = {
    id: randomUUID(),
    targetType: p.targetType,
    targetId: record.id,
    ownerId:
      (opportunity ? pending.ownerId : pending.relationshipOwnerId) ?? null,
    scheduledOn: scheduledOn!,
    action: actionText,
    outcome: p.outcome,
    completedAt: at,
    completedBy: actor.id,
  };
  (state.followUpCompletions ??= []).push(completion);
  pending[dateKey] = p.nextFollowUp?.date ?? null;
  pending[textKey] = p.nextFollowUp?.text ?? "";
  pending.revision = (pending.revision ?? 1) + 1;
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    FOLLOW_UP_SCHEMA_VERSION,
  );
  return {
    id: record.id,
    targetType: p.targetType,
    completionId: completion.id,
  };
}
