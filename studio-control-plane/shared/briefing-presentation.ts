import type { DayItem } from "./overview-day";
import { shiftedDay } from "./overview-day";

/** Agenda history remains available in the calendar, but is never a next action. */
export function briefingPriorities(items: DayItem[], now: Date, visit = 0) {
  const available = items.filter(
    (item) =>
      item.kind !== "meeting" ||
      item.allDay ||
      (item.end && new Date(item.end) > now),
  );
  const primary =
    available.find((item) => item.kind !== "waiting") ?? available[0];
  if (!primary) return { primary: undefined, supporting: [], all: available };
  const rest = available.filter((item) => item.id !== primary.id);
  // Rotate ties only. Returning to Overview never hides a more urgent obligation.
  const groups = new Map<string, DayItem[]>();
  for (const item of rest) {
    const key = JSON.stringify([item.priority, item.date, item.start]);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const supporting = [...groups.values()]
    .flatMap((group) => {
      const offset = visit % group.length;
      return [...group.slice(offset), ...group.slice(0, offset)];
    })
    .slice(0, 2);
  return { primary, supporting, all: available };
}

export function briefingTiming(item: DayItem, today: string, timeZone: string) {
  const date = (value: string) =>
    new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${value}T12:00:00Z`));
  const relative = (value: string) =>
    value === today
      ? "Today"
      : value === shiftedDay(today, 1)
        ? "Tomorrow"
        : date(value);
  if (item.kind === "meeting") {
    const time = item.continues
      ? "Continues today"
      : item.allDay
        ? "All day"
        : item.start
          ? new Intl.DateTimeFormat("en-US", {
              timeZone,
              hour: "numeric",
              minute: "2-digit",
            }).format(new Date(item.start))
          : "";
    return [item.date && !item.continues ? relative(item.date) : "", time]
      .filter(Boolean)
      .join(" · ");
  }
  // A review's task date belongs to the maker; a scope date is when it was requested.
  if (item.kind === "review-plan")
    return item.date ? `Review planned · ${relative(item.date)}` : "";
  if (item.kind === "review" && item.reviewDate)
    return `Review planned · ${relative(item.reviewDate)}`;
  if (["review", "waiting", "scope", "readiness", "time"].includes(item.kind))
    return "";
  if (!item.date)
    return item.kind === "followup" ? "No follow-up date" : "No date set";
  if (item.kind === "followup")
    return item.date < today
      ? `Follow-up overdue · ${date(item.date)}`
      : relative(item.date);
  return item.date < today
    ? `Overdue · ${date(item.date)}`
    : `Due ${item.date === today ? "today" : item.date === shiftedDay(today, 1) ? "tomorrow" : date(item.date)}`;
}

/** Preserve consequential categories before filling a bounded generation context. */
export function briefingCandidates(items: DayItem[], limit = 6) {
  const chosen: DayItem[] = [],
    kinds = new Set<string>();
  for (const item of items)
    if (!kinds.has(item.kind) && chosen.length < limit) {
      chosen.push(item);
      kinds.add(item.kind);
    }
  for (const item of items)
    if (!chosen.includes(item) && chosen.length < limit) chosen.push(item);
  return chosen.sort((a, b) => items.indexOf(a) - items.indexOf(b));
}
