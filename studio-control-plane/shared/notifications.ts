export const notificationCategories = [
  "reviews",
  "mentions",
  "changes",
  "blockers",
  "deadlines",
  "meetings",
  "progress",
  "time",
  "relationships",
] as const;
export type NotificationCategory = (typeof notificationCategories)[number];
export const notificationCategoryLabels: Record<NotificationCategory, string> =
  {
    reviews: "Reviews and feedback",
    mentions: "Mentions and comments",
    changes: "Assignments and changed plans",
    blockers: "Blockers",
    deadlines: "Due dates and planned reviews",
    meetings: "Meeting reminders",
    progress: "Approvals",
    time: "Time and time off",
    relationships: "CRM follow-ups",
  };
export interface NotificationPreferences {
  mode: "important" | "summary" | "off";
  timeZone: string;
  workingDays: number[];
  workStart: string;
  workEnd: string;
  summaryTime: string;
  pausedUntil: string | null;
  categories: Record<NotificationCategory, boolean>;
}
export function defaultNotificationPreferences(
  timeZone: string,
): NotificationPreferences {
  return {
    mode: "important",
    timeZone,
    workingDays: [1, 2, 3, 4, 5],
    workStart: "09:00",
    workEnd: "17:00",
    summaryTime: "09:00",
    pausedUntil: null,
    categories: {
      reviews: true,
      mentions: true,
      changes: true,
      blockers: true,
      deadlines: true,
      meetings: false,
      progress: false,
      time: true,
      relationships: true,
    },
  };
}
export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  kind: string;
  text: string;
  createdAt: string;
  route: string;
  entityType:
    | "task"
    | "event"
    | "week"
    | "time-off"
    | "follow-up"
    | "time-entry"
    | "timer"
    | "time-day";
  entityId: string;
  displayedAt: string | null;
  openedAt: string | null;
  acknowledgedAt: string | null;
  snoozedUntil: string | null;
  resolved: boolean;
  /** Who caused the update, resolved at read time under current visibility. Null for system reminders. */
  actor?: {
    id: string;
    name: string;
    initials: string;
    color: string;
    avatarUrl?: string;
  } | null;
  /** The record the update is about, such as the task or meeting title. */
  title?: string;
  /** Project and client, when the reader can see them. */
  context?: string;
  /** A short excerpt of a comment or review note the reader can already open. Never blocker notes. */
  excerpt?: string;
}
export interface NotificationFeed {
  items: NotificationItem[];
  unread: number;
  suppressedSignals?: string[];
}
const formatters = new Map<string, Intl.DateTimeFormat>();
export function notificationLocalTime(at: Date, timeZone: string) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(at).map((part) => [part.type, part.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    date,
    clock: `${parts.hour}:${parts.minute}`,
    day: new Date(`${date}T12:00:00Z`).getUTCDay(),
  };
}
/** Walk real instants, so DST gaps and repeated hours cannot manufacture a local time. */
export function nextNotificationTime(
  at: Date,
  preferences: NotificationPreferences,
  summary = false,
): number {
  const paused = preferences.pausedUntil
    ? Date.parse(preferences.pausedUntil)
    : 0;
  let candidate = Math.max(at.getTime(), paused || 0);
  const initial = notificationLocalTime(
    new Date(candidate),
    preferences.timeZone,
  );
  for (let minute = 0; minute < 8 * 24 * 60; minute++) {
    const local = notificationLocalTime(
      new Date(candidate),
      preferences.timeZone,
    );
    if (
      preferences.workingDays.includes(local.day) &&
      local.clock >= preferences.workStart &&
      local.clock < preferences.workEnd &&
      (!summary ||
        (local.clock >= preferences.summaryTime &&
          (local.date > initial.date ||
            initial.clock <= preferences.summaryTime)))
    )
      return candidate;
    candidate = Math.floor(candidate / 60000) * 60000 + 60000;
  }
  throw new Error("No working time is available in the next week.");
}
export function nextNotificationWorkday(
  at: Date,
  preferences: NotificationPreferences,
) {
  const today = notificationLocalTime(at, preferences.timeZone).date;
  let candidate = at.getTime() + 60000;
  while (
    notificationLocalTime(new Date(candidate), preferences.timeZone).date ===
    today
  )
    candidate += 60000;
  return nextNotificationTime(new Date(candidate), preferences);
}
