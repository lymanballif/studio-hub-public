import type { TimeOffRequest } from "./time-off.js";

type Status = TimeOffRequest["status"];
type Event =
  | { type: "save"; automaticallyApproved: boolean; selfChanged: boolean }
  | { type: "decide"; decision: "Approved" | "Declined" }
  | { type: "cancel" };

/** Permissions, dates, overlap and limits are checked by the command handler. */
export function timeOffTransition(
  status: Status | null,
  event: Event,
): Status | null {
  if (status !== null && status !== "Pending" && status !== "Approved")
    return null;
  if (event.type === "save")
    return event.automaticallyApproved ||
      (status === "Approved" && !event.selfChanged)
      ? "Approved"
      : "Pending";
  if (event.type === "decide")
    return status === "Pending" ? event.decision : null;
  if (status === "Pending") return "Withdrawn";
  if (status === "Approved") return "Cancelled";
  return null;
}
