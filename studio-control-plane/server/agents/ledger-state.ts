/** External dispatch is durably marked before sending. A late or uncertain
 * result must never authorize a replay or be accepted as an on-time response. */
export type DispatchState = "dispatching" | "completed" | "uncertain" | "late";
export function dispatchTransition(
  state: DispatchState,
  event:
    | { type: "interrupt" }
    | { type: "settle"; accepted: boolean; response: boolean },
): DispatchState | null {
  if (state === "completed") return null;
  if (event.type === "interrupt")
    return state === "dispatching" ? "uncertain" : null;
  if (event.accepted)
    return state === "dispatching" && event.response ? "completed" : null;
  return event.response ? "late" : "uncertain";
}
export type EffectState = "pending" | "executing" | "completed" | "cancelled";
export function effectTransition(
  state: EffectState,
  event: "begin" | "complete" | "cancel",
): EffectState | null {
  if (event === "begin" && state === "pending") return "executing";
  if (event === "complete" && state === "executing") return "completed";
  if (event === "cancel" && (state === "pending" || state === "executing"))
    return "cancelled";
  return null;
}
