/** Infrastructure lifecycle decisions. Persistence and authorization remain with
 * each caller, inside its existing database gate and transaction. */
export type MailState =
  | "pending"
  | "sending"
  | "delivered"
  | "failed"
  | "cancelled"
  | "expired";
export type MailEvent =
  | "claim"
  | "lease-expired"
  | "expire"
  | "cancel"
  | "delivered"
  | "retry"
  | "fail";
export function mailTransition(
  state: MailState,
  event: MailEvent,
): MailState | null {
  if (state === "pending" && event === "claim") return "sending";
  if (state === "sending" && (event === "lease-expired" || event === "retry"))
    return "pending";
  if ((state === "pending" || state === "sending") && event === "expire")
    return "expired";
  if ((state === "pending" || state === "sending") && event === "cancel")
    return "cancelled";
  if (state === "sending" && event === "delivered") return "delivered";
  if ((state === "pending" || state === "sending") && event === "fail")
    return "failed";
  return null;
}
export function mailResultEvent(input: {
  delivered: boolean;
  unreadable: boolean;
  attempts: number;
  expired: boolean;
}): "delivered" | "fail" | "retry" {
  return input.delivered
    ? "delivered"
    : input.unreadable || input.attempts >= 5 || input.expired
      ? "fail"
      : "retry";
}

export type PairingStatus = "pending" | "approved" | "denied" | "consumed";
export type PairingState = PairingStatus | "expired" | "missing";
export function pairingState(
  row: { status: PairingStatus; expires_at: number } | undefined,
  now: number,
): PairingState {
  return !row ? "missing" : row.expires_at <= now ? "expired" : row.status;
}
export function pairingTransition(
  state: PairingState,
  event: "approve" | "deny" | "consume",
): PairingStatus | null {
  if (state === "pending" && event === "approve") return "approved";
  if (state === "pending" && event === "deny") return "denied";
  if (state === "approved" && event === "consume") return "consumed";
  return null;
}

export type BatchState =
  | "sending"
  | "retry"
  | "delivered"
  | "failed"
  | "cancelled";
export type BatchEvent =
  | "lease-expired"
  | "claim-retry"
  | "observed-shown"
  | "sent"
  | "retry"
  | "fail"
  | "cancel";
export function notificationBatchTransition(
  state: BatchState,
  event: BatchEvent,
): BatchState | null {
  if (state === "sending" && (event === "lease-expired" || event === "retry"))
    return "retry";
  if (state === "retry" && event === "claim-retry") return "sending";
  if (
    (state === "retry" && event === "observed-shown") ||
    (state === "sending" && event === "sent")
  )
    return "delivered";
  if ((state === "retry" || state === "sending") && event === "fail")
    return "failed";
  if ((state === "retry" || state === "sending") && event === "cancel")
    return "cancelled";
  return null;
}
export type NotificationPushState = "pending" | "sent" | "quiet" | "cancelled";
export type NotificationPushEvent =
  | "delivered"
  | "suppress"
  | "cancel"
  | "mark"
  | "snooze"
  | { type: "preferences"; allowed: boolean };
export const initialNotificationPushState = (
  enabled: boolean,
): NotificationPushState => (enabled ? "pending" : "quiet");
/** Read markers and reminders may quiet or requeue an already delivered item. */
export function notificationPushTransition(
  state: NotificationPushState,
  event: NotificationPushEvent,
): NotificationPushState | null {
  if (event === "mark") return "quiet";
  if (event === "snooze") return "pending";
  if (state !== "pending") return null;
  if (typeof event === "object") return event.allowed ? "pending" : "quiet";
  if (event === "delivered") return "sent";
  if (event === "suppress") return "quiet";
  if (event === "cancel") return "cancelled";
  return null;
}
export function notificationUnread(
  item: {
    resolved: boolean;
    displayedAt: string | null;
    openedAt: string | null;
    acknowledgedAt: string | null;
    snoozedUntil: string | null;
  },
  now: number,
): boolean {
  return (
    !item.resolved &&
    !item.displayedAt &&
    !item.openedAt &&
    !item.acknowledgedAt &&
    (!item.snoozedUntil || Date.parse(item.snoozedUntil) <= now)
  );
}
export function notificationInteraction(
  action: string,
):
  | { kind: "snooze" }
  | {
      kind: "mark";
      field: "displayed_at" | "opened_at" | "acknowledged_at";
      clearReminder: boolean;
    }
  | null {
  switch (action) {
    case "snooze":
      return { kind: "snooze" };
    case "displayed":
      return { kind: "mark", field: "displayed_at", clearReminder: false };
    case "open":
      return { kind: "mark", field: "opened_at", clearReminder: true };
    case "acknowledge":
      return { kind: "mark", field: "acknowledged_at", clearReminder: true };
    default:
      return null;
  }
}

export type AuthorizationState =
  | "missing"
  | "available"
  | "consumed"
  | "expired";
export function authorizationState(
  row: { expires_at: number; consumed_at: number | null } | undefined,
  now: number,
): AuthorizationState {
  return !row
    ? "missing"
    : row.consumed_at !== null
      ? "consumed"
      : row.expires_at <= now
        ? "expired"
        : "available";
}
export function accessLinkState(
  row:
    | {
        expires_at: number;
        claimed_at: number | null;
        consumed_at: number | null;
      }
    | undefined,
  now: number,
): "missing" | "available" | "claimed" | "consumed" | "expired" {
  return !row
    ? "missing"
    : row.consumed_at !== null
      ? "consumed"
      : row.claimed_at !== null
        ? "claimed"
        : row.expires_at <= now
          ? "expired"
          : "available";
}
export type IntegrationSyncState =
  | "not-connected"
  | "needs-attention"
  | "syncing"
  | "current"
  | "needs-sync";
export type IntegrationOperation = "connect" | "sync" | "disconnect";
/** Replacing or disconnecting aborts an older operation; a sync cannot do so. */
export function integrationOperationTransition(
  current: IntegrationOperation | "idle",
  requested: IntegrationOperation,
): IntegrationOperation | null {
  return requested === "sync" && current !== "idle" ? null : requested;
}
export function integrationSyncState(input: {
  connected: boolean;
  error: boolean;
  syncing: boolean;
  hasSuccess: boolean;
}): IntegrationSyncState {
  return !input.connected
    ? "not-connected"
    : input.error
      ? "needs-attention"
      : input.syncing
        ? "syncing"
        : input.hasSuccess
          ? "current"
          : "needs-sync";
}
