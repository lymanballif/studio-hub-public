import { randomUUID } from "node:crypto";
import {
  canApproveTimeOff,
  canOverrideTimeOffLimit,
  canUseTimeOff,
  isActiveTimeOff,
  isTimeOffApprover,
  ptoImpact,
  timeOffLimitMessage,
  timeOffRangeError,
  type TimeOffRequest,
} from "../shared/time-off.js";
import type { Person, StudioState } from "../shared/types.js";
import { timeOffSchemas, TIME_OFF_SCHEMA_VERSION } from "./time-off-schemas.js";
import { friendlyMessage } from "./validation-messages.js";
import { timeOffTransition } from "../shared/time-off-state-machine.js";
type Fail = (message: string, status?: number) => never;
const stale =
  "This record changed while you were editing. Your draft is retained; close and reopen to reconcile the latest version.";
export function authorizeTimeOffReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  fail: Fail,
) {
  if (!action.startsWith("time-off.")) return false;
  if (!canUseTimeOff(actor))
    fail("Time off is available to active employees only.", 403);
  const row = payload.id
    ? (state.timeOff ?? []).find((r) => r.id === payload.id)
    : undefined;
  if (
    payload.id &&
    (!row || (row.personId !== actor.id && !isTimeOffApprover(actor)))
  )
    fail("Time off request not found.", 404);
  if (action === "time-off.decide" && (!row || !canApproveTimeOff(actor, row)))
    fail("Another approver must decide this request.", 403);
  const personId = row?.personId ?? payload.personId ?? actor.id;
  if (personId !== actor.id && !isTimeOffApprover(actor))
    fail("Only approvers can add time off for someone else.", 403);
  if (payload.overrideLimitReason && !canOverrideTimeOffLimit(actor))
    fail("Only a partner can approve a limit exception.", 403);
  return true;
}
export function applyTimeOffAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (
    !authorizeTimeOffReplay(
      state,
      actor,
      action,
      (raw ?? {}) as Record<string, unknown>,
      fail,
    )
  )
    return null;
  const schema = timeOffSchemas[action as keyof typeof timeOffSchemas];
  if (!schema) return fail("Unknown time off action.");
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail(friendlyMessage(parsed.error.issues));
  const p = parsed.data,
    rows = state.timeOff ?? [],
    old = "id" in p && p.id ? rows.find((r) => r.id === p.id)! : undefined;
  if (!old && action === "time-off.save" && rows.length >= 20000)
    fail("Time off has reached 20,000 records.");
  if (old && old.revision !== p.expectedRecordRevision) fail(stale, 409);
  const at = now.toISOString(),
    today = new Intl.DateTimeFormat("en-CA", {
      timeZone: state.studio.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  const year = Number(today.slice(0, 4));
  if (old && !isActiveTimeOff(old))
    fail(
      action === "time-off.decide"
        ? "This request was already decided."
        : "This request is final. Create a new request instead.",
      409,
    );
  if (
    old &&
    action !== "time-off.decide" &&
    !isTimeOffApprover(actor) &&
    old.endDate < today
  )
    fail("Past time off can only be changed by an approver.", 403);
  let row: TimeOffRequest;
  const checkLimit = (
    candidate: TimeOffRequest,
    includePending: boolean,
    reason?: string,
  ) => {
    const over = ptoImpact(state, candidate, { includePending }).some(
      (i) => i.overBy > 0,
    );
    if (reason && (!canOverrideTimeOffLimit(actor) || !over))
      fail(
        "A partner exception reason is only allowed for PTO over the yearly limit.",
      );
    if (!over) return null;
    if (candidate.status !== "Approved" && canOverrideTimeOffLimit(actor))
      fail(
        "Approve this request with an exception instead of editing it past the yearly limit.",
        409,
      );
    const overBy = Math.max(
      ...ptoImpact(state, candidate, { includePending }).map((i) => i.overBy),
    );
    if (!canOverrideTimeOffLimit(actor)) fail(timeOffLimitMessage(overBy), 409);
    if (!reason) fail("Give a short reason for the partner exception.", 409);
    return { byId: actor.id, at, reason };
  };
  if (action === "time-off.save" && "kind" in p) {
    const personId = old?.personId ?? p.personId ?? actor.id;
    if (old && p.personId && p.personId !== old.personId)
      fail("The person cannot be changed. Create a new request.");
    if (
      !state.people.some(
        (person) => person.id === personId && canUseTimeOff(person),
      )
    )
      fail("Choose an active employee.");
    const error = timeOffRangeError(p);
    if (error) fail(error);
    if (p.startDate < `${year - 1}-01-01` || p.endDate > `${year + 1}-12-31`)
      fail(
        "Choose dates between January 1 of last year and December 31 of next year.",
      );
    const overlap = rows.find(
      (r) =>
        r.id !== old?.id &&
        r.personId === personId &&
        isActiveTimeOff(r) &&
        r.startDate <= p.endDate &&
        r.endDate >= p.startDate,
    );
    if (overlap)
      fail(
        `You already have time off on ${overlap.startDate > p.startDate ? overlap.startDate : p.startDate}. Edit that request instead.`,
        409,
      );
    const changed =
      old &&
      (old.startDate !== p.startDate ||
        old.endDate !== p.endDate ||
        old.kind !== p.kind);
    const automatic =
      p.kind === "Sick leave" ||
      (canOverrideTimeOffLimit(actor) && personId === actor.id) ||
      (!old && personId !== actor.id);
    const status = timeOffTransition(old?.status ?? null, {
      type: "save",
      automaticallyApproved: automatic,
      selfChanged: !!changed && personId === actor.id,
    });
    if (!status)
      return fail("This request is final. Create a new request instead.", 409);
    row = {
      id: old?.id ?? randomUUID(),
      personId,
      kind: p.kind,
      startDate: p.startDate,
      endDate: p.endDate,
      note: p.note,
      status,
      requestedById: old?.requestedById ?? actor.id,
      decidedById:
        status === "Approved"
          ? old?.status === "Approved"
            ? old.decidedById
            : actor.id
          : null,
      decidedAt:
        status === "Approved"
          ? old?.status === "Approved"
            ? old.decidedAt
            : at
          : null,
      decisionNote: status === "Approved" ? (old?.decisionNote ?? "") : "",
      limitOverride: null,
      revision: (old?.revision ?? 0) + 1,
      createdAt: old?.createdAt ?? at,
      updatedAt: at,
    };
    row.limitOverride = checkLimit(
      row,
      personId === actor.id && !canOverrideTimeOffLimit(actor),
      p.overrideLimitReason,
    );
  } else if (action === "time-off.decide") {
    const p = timeOffSchemas["time-off.decide"].parse(raw);
    if (!old) return fail("This request was already decided.", 409);
    const status = timeOffTransition(old.status, {
      type: "decide",
      decision: p.decision,
    });
    if (!status) return fail("This request was already decided.", 409);
    if (
      p.decision === "Approved" &&
      !state.people.some(
        (person) => person.id === old.personId && canUseTimeOff(person),
      )
    )
      fail("Choose an active employee.");
    if (p.decision === "Declined" && !p.note)
      fail("Give a reason for declining this request.");
    if (p.decision === "Declined" && p.overrideLimitReason)
      fail("An exception is only allowed when approving PTO over the limit.");
    row = {
      ...old,
      status,
      decidedById: actor.id,
      decidedAt: at,
      decisionNote: p.note,
      revision: old.revision + 1,
      updatedAt: at,
    };
    row.limitOverride =
      p.decision === "Approved"
        ? checkLimit(row, false, p.overrideLimitReason)
        : null;
  } else {
    if (!old) return fail("Time off request not found.", 404);
    if (actor.id !== old.personId && !p.note)
      fail("Give a reason for cancelling someone else’s time off.");
    const status = timeOffTransition(old.status, { type: "cancel" });
    if (!status)
      return fail("This request is final. Create a new request instead.", 409);
    row = {
      ...old,
      status,
      decisionNote: p.note,
      revision: old.revision + 1,
      updatedAt: at,
    };
  }
  state.timeOff = [...rows.filter((r) => r.id !== row.id), row];
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    TIME_OFF_SCHEMA_VERSION,
  );
  return {
    result: { id: row.id },
    projectId: null,
    text: "Time off request updated",
    audience: "studio" as const,
  };
}
