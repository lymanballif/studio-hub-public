import { parseTimeDuration } from "./time-language.js";

/** Keep decimal hours at the data boundary; show elapsed time as a clock to people. */
export function durationClock(hours: number): string {
  const seconds = Math.max(0, Math.round(hours * 3600));
  const h = Math.floor(seconds / 3600),
    m = Math.floor(seconds / 60) % 60,
    s = seconds % 60;
  return `${h}:${String(m).padStart(2, "0")}${s ? `:${String(s).padStart(2, "0")}` : ""}`;
}
/** Whole minutes, as a clock would show them: 46m 48s is 46 minutes. Rounding to the second first keeps
 * values such as 17/60 of an hour from falling a minute short. */
const wholeMinutes = (hours: number) =>
  Math.max(0, Math.floor(Math.round(hours * 3600) / 60));
/** Totals in prose, to the minute: `2h 15m`. Seconds stay on the live clock and in stored values. */
export function formatLoggedDuration(hours: number): string {
  const minutes = wholeMinutes(hours);
  if (hours > 0 && minutes === 0) return "<1m";
  const h = Math.floor(minutes / 60),
    m = minutes % 60;
  return [h && `${h}h`, m && `${m}m`].filter(Boolean).join(" ") || "0m";
}
/** One entry's duration, to the minute: `1:30`, or `<1m` for anything shorter. */
export function formatDuration(hours: number): string {
  const minutes = wholeMinutes(hours);
  if (hours > 0 && minutes === 0) return "<1m";
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}
/** The editable form of a duration. Unlike `formatDuration`, it always parses back. */
export function durationInput(hours: number): string {
  const minutes = wholeMinutes(hours);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Helm has no studio locale setting yet; every clock time in the app uses this one. */
export const TIME_LOCALE = "en-US";
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
function clockParts(instant: string | number, timezone: string) {
  let formatter = clockFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(TIME_LOCALE, {
      timeZone: timezone,
      hour: "numeric",
      minute: "2-digit",
    });
    clockFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(new Date(instant));
  const period = parts.find((part) => part.type === "dayPeriod")?.value ?? "";
  return {
    clock: parts
      .filter((part) => part.type !== "dayPeriod")
      .map((part) => part.value)
      .join("")
      .trim(),
    period,
  };
}
/** A time of day without seconds, such as `5:01 PM`. */
export function clockLabel(instant: string | number, timezone: string): string {
  const { clock, period } = clockParts(instant, timezone);
  return period ? `${clock} ${period}` : clock;
}
/** A range such as `9:00 – 10:30 AM`; the first period is dropped when both ends share it. */
export function clockRangeLabel(
  start: string | number,
  end: string | number,
  timezone: string,
): string {
  const from = clockParts(start, timezone),
    to = clockParts(end, timezone);
  return `${from.period && from.period !== to.period ? `${from.clock} ${from.period}` : from.clock} – ${to.period ? `${to.clock} ${to.period}` : to.clock}`;
}

/** Read one typed clock time: `9`, `9:30`, `930`, `9.30am`, `17:05`. */
function parseClock(
  text: string,
): { hour: number; minute: number; period: "am" | "pm" | null } | null {
  const match = text
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*(a|p|am|pm|a\.m\.|p\.m\.)?$/);
  if (!match) return null;
  const hour = +match[1],
    minute = +(match[2] ?? 0),
    period = match[3] ? (match[3][0] === "a" ? "am" : "pm") : null;
  if (minute > 59 || hour > 23 || (period && (hour < 1 || hour > 12)))
    return null;
  return { hour, minute, period };
}
const to24 = (hour: number, period: "am" | "pm") =>
  period === "am" ? hour % 12 : (hour % 12) + 12;
/** Read a range typed as one value, such as `11:30-12:15` or `9-10:30am`. Returns 24-hour `HH:MM` clocks.
 * Without AM or PM, a start of 1–6 is read as afternoon (`1-2` is 1:00–2:00 PM), and an end at or before
 * the start moves to the afternoon when that fits (`9-5`); otherwise the range runs overnight (`23-1`).
 * An end without AM or PM after a start that has one follows the same rule: `9am-5` ends at 5:00 PM,
 * and `11pm-1` ends at 1:00 the next morning. */
export function parseClockRange(
  value: string,
): { start: string; end: string } | null {
  const parts = value.trim().split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (parts.length !== 2) return null;
  const from = parseClock(parts[0]),
    to = parseClock(parts[1]);
  if (!from || !to) return null;
  let startHour = from.period ? to24(from.hour, from.period) : from.hour;
  let endHour = to.period ? to24(to.hour, to.period) : to.hour;
  if (!from.period && to.period && from.hour <= 12) {
    // "9-10:30am" and "1-2pm" share the period; "11-1pm" starts in the morning.
    const same = to24(from.hour, to.period);
    startHour =
      same * 60 + from.minute <= endHour * 60 + to.minute
        ? same
        : to24(from.hour, to.period === "am" ? "pm" : "am");
  }
  if (!from.period && !to.period) {
    if (startHour >= 1 && startHour <= 6) startHour += 12;
    const startMinutes = startHour * 60 + from.minute;
    if (
      endHour < 12 &&
      endHour * 60 + to.minute <= startMinutes &&
      (endHour + 12) * 60 + to.minute > startMinutes
    )
      endHour += 12;
  }
  if (from.period && !to.period && to.hour >= 1 && to.hour <= 12) {
    // "9am-5": the end is read as typed, then twelve hours later. The first reading after the start wins;
    // when neither is, the range runs overnight and the shorter one is meant ("11pm-1", "11:30pm-12").
    const startMinutes = startHour * 60 + from.minute;
    const readings = [to.hour, to.hour === 12 ? 0 : to.hour + 12];
    const span = (hour: number) =>
      (hour * 60 + to.minute - startMinutes + 1440) % 1440 || 1440;
    endHour =
      readings.find((hour) => hour * 60 + to.minute > startMinutes) ??
      (span(readings[1]) < span(readings[0]) ? readings[1] : readings[0]);
  }
  const clock = (hour: number, minute: number) =>
    `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return {
    start: clock(startHour, from.minute),
    end: clock(endHour, to.minute),
  };
}
/** A typed duration in hours. Adds three forms to the shared duration language: a clock with seconds
 * (`1:30:15`), a decimal without its zero (`.5`), and hours followed by bare minutes (`1h30`). */
export function parseEntryDuration(value: string): number | null {
  const clock = value.trim().match(/^(\d+):(\d{2}):(\d{2})$/);
  if (!clock) {
    const text = value.trim().replace(/^\.(?=\d)/, "0.");
    const hoursThenMinutes = text.match(
      /^(\d+)\s*(?:h|hrs?|hours?)\s*(\d{1,2})$/i,
    );
    if (hoursThenMinutes)
      return +hoursThenMinutes[2] < 60
        ? parseTimeDuration(`${hoursThenMinutes[1]}h ${hoursThenMinutes[2]}m`)
        : null;
    return parseTimeDuration(text);
  }
  if (+clock[2] > 59 || +clock[3] > 59) return null;
  const seconds = +clock[1] * 3600 + +clock[2] * 60 + +clock[3];
  return seconds > 0 && seconds <= 86400 ? seconds / 3600 : null;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
export function zonedDateTime(instant: string | number, timezone: string) {
  const date = new Date(instant);
  let formatter = zoneFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    zoneFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)!.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}:${part("second")}`,
  };
}

/** Resolve a wall clock in its recorded zone. Reject DST gaps; retain the original fold when possible. */
export function localTimeInstant(
  date: string,
  time: string,
  timezone: string,
  preferred?: string,
): string | null {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^\d{2}:\d{2}(?::\d{2})?$/.test(time)
  )
    return null;
  const wall = Date.parse(
    `${date}T${time.length === 5 ? time + ":00" : time}Z`,
  );
  if (!Number.isFinite(wall)) return null;
  const target = `${date}T${time.length === 5 ? time + ":00" : time}`;
  const matches = (at: number) => {
    const p = zonedDateTime(at, timezone);
    return `${p.date}T${p.time}` === target;
  };
  try {
    if (
      preferred &&
      Number.isFinite(Date.parse(preferred)) &&
      matches(Date.parse(preferred))
    )
      return preferred;
    const offsets = new Set<number>();
    for (const delta of [-86400000, 0, 86400000]) {
      const probe = wall + delta,
        p = zonedDateTime(probe, timezone);
      offsets.add(Date.parse(`${p.date}T${p.time}Z`) - probe);
    }
    const candidates = [...offsets]
      .map((offset) => wall - offset)
      .filter(matches)
      .sort((a, b) => a - b);
    if (!candidates.length) return null;
    if (preferred && Number.isFinite(Date.parse(preferred))) {
      const p = zonedDateTime(preferred, timezone);
      const offset =
        Date.parse(`${p.date}T${p.time}Z`) -
        Math.floor(Date.parse(preferred) / 1000) * 1000;
      if (candidates.includes(wall - offset))
        return new Date(wall - offset).toISOString();
    }
    return new Date(candidates[0]).toISOString();
  } catch {
    return null;
  }
}

/** A datetime-local value for an instant, in the given zone. */
export const clockInput = (instant: number | string, zone: string) => {
  const wall = zonedDateTime(instant, zone);
  return `${wall.date}T${wall.time.slice(0, 5)}`;
};
/** The instant a datetime-local value names in the given zone. */
export const cutoffInstant = (
  value: string,
  zone: string,
  preferred?: string,
) => {
  const [date, time] = value.split("T");
  return localTimeInstant(date, time ?? "", zone, preferred);
};
