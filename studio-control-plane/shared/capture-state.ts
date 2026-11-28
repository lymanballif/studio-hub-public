export type CaptureImportState =
  | "suppressed"
  | "unrecorded"
  | "updated"
  | "recorded";
/** Imported evidence binds to the capture revision, independent of suppression. */
export function captureImportState(
  suppressed: boolean,
  revision: number,
  recordedRevisions: number[],
): CaptureImportState {
  if (suppressed) return "suppressed";
  if (recordedRevisions.some((value) => value >= revision)) return "recorded";
  return recordedRevisions.length ? "updated" : "unrecorded";
}
export function captureSuppressionPatch(
  suppressed: boolean | undefined,
): { suppressed: boolean; suppressionReason: string } | null {
  return suppressed === undefined
    ? null
    : {
        suppressed,
        suppressionReason: suppressed ? "Dismissed during review" : "",
      };
}

/** Delivery retries transport and transient server errors, but retains invalid deliveries for review. */
export function captureRelayOutcome(
  event:
    | { type: "response"; ok: boolean; status: number }
    | { type: "network-error" },
): "pending" | "delivered" | "failed" {
  if (event.type === "network-error") return "pending";
  return event.ok
    ? "delivered"
    : [400, 401, 403, 409, 413].includes(event.status)
      ? "failed"
      : "pending";
}

export function captureAutoSyncState(input: {
  enabled: boolean;
  connected: boolean;
  serverEnabled: boolean;
  ownerAuthorized: boolean;
}): "off" | "scheduled" | "owner-unavailable" | "server-disabled" {
  if (!input.enabled || !input.connected) return "off";
  if (!input.serverEnabled) return "server-disabled";
  return input.ownerAuthorized ? "scheduled" : "owner-unavailable";
}
/** Connecting replaces an in-flight operation. A sync cannot replace one. */
export function captureOperationTransition(
  active: "connect" | "sync" | null,
  requested: "connect" | "sync",
): "start" | "replace" | "busy" {
  if (!active) return "start";
  return requested === "sync" ? "busy" : "replace";
}
export function captureOAuthState(
  oauth:
    | { generation: string; person_id: string; expires_at: number }
    | undefined,
  actorId: string,
  generation: string,
  now: number,
): "valid" | "unavailable" {
  return oauth &&
    oauth.expires_at > now &&
    oauth.person_id === actorId &&
    oauth.generation === generation
    ? "valid"
    : "unavailable";
}
