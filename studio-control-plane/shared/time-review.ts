import { weekStart } from "./calculations.js";
import type { PendingTimeInterval } from "./work-attribution.js";
function dayAt(value: string, timezone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(value));
  } catch {
    return value.slice(0, 10);
  }
}
/** Unknown cutoffs are bounded by the snapshot captured during preflight, not all future weeks. */
export function pendingIntersectsWeek(
  pending: PendingTimeInterval,
  week: string,
) {
  if (!["needs-review", "needs-correction"].includes(pending.status))
    return false;
  if (pending.portions.length)
    return pending.portions.some((p) => weekStart(p.date) === week);
  const bounds = [
      dayAt(pending.timer.startedAt, pending.timer.timezone),
      dayAt(pending.stoppedAt, pending.timer.timezone),
    ].sort(),
    start = bounds[0]!,
    end = bounds[1]!;
  const finish = new Date(week + "T12:00:00Z");
  finish.setUTCDate(finish.getUTCDate() + 6);
  return start <= finish.toISOString().slice(0, 10) && end >= week;
}
