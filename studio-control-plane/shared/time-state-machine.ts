import type { WeekReview } from "./types.js";
import type { PendingTimeInterval } from "./work-attribution.js";

// These transitions describe lifecycle only. Authorization, locked dates, interval
// validity and side effects remain the responsibility of the command handler.
export type TimerState = "idle" | "running";
export type TimerEvent = "start" | "restore" | "switch" | "stop" | "discard";
export function timerTransition(
  state: TimerState,
  event: TimerEvent,
): TimerState | null {
  if (state === "idle")
    return event === "start" || event === "restore" ? "running" : null;
  if (event === "switch") return "running";
  return event === "stop" || event === "discard" ? "idle" : null;
}

export type CaptureStatus = PendingTimeInterval["status"];
export type CaptureEvent = "correct" | "reconcile" | "dismiss";
export type CaptureTransition =
  | { kind: "transition"; status: CaptureStatus }
  | { kind: "unchanged"; status: CaptureStatus }
  | { kind: "invalid" };
export function captureTransition(
  status: CaptureStatus,
  event: CaptureEvent,
): CaptureTransition {
  if (status === "posted" || status === "dismissed")
    return event === "correct"
      ? { kind: "invalid" }
      : { kind: "unchanged", status };
  if (event === "correct")
    return { kind: "transition", status: "needs-review" };
  if (event === "dismiss") return { kind: "transition", status: "dismissed" };
  return status === "needs-review"
    ? { kind: "transition", status: "posted" }
    : { kind: "invalid" };
}

export type WeekState = WeekReview["status"] | "unsubmitted";
export type WeekEvent = "submit" | "approve" | "return" | "finalize-inactive";
export function weekTransition(
  state: WeekState,
  event: WeekEvent,
): WeekReview["status"] | null {
  switch (event) {
    case "submit":
      return state === "unsubmitted" || state === "Returned"
        ? "Submitted"
        : null;
    case "approve":
      return state === "Submitted" ? "Approved" : null;
    case "return":
      return state === "Submitted" || state === "Approved" ? "Returned" : null;
    case "finalize-inactive":
      return state === "Approved" ? null : "Approved";
  }
}
// Unknown persisted statuses remain locked, matching the previous fail-closed
// behavior until the record is repaired or returned by an authorized reviewer.
export const isLockedWeekState = (state: WeekState) =>
  state !== "unsubmitted" && state !== "Returned";
