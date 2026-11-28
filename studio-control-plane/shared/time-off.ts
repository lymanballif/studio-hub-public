import type { Person, StudioState } from "./types.js";
export const timeOffKinds = ["PTO", "Sick leave"] as const;
export const timeOffStatuses = [
  "Pending",
  "Approved",
  "Declined",
  "Withdrawn",
  "Cancelled",
] as const;
export const PTO_STANDARD_DAYS = 10,
  PTO_EXTRA_DAYS = 10,
  PTO_MAX_DAYS = 20;
export interface TimeOffRequest {
  id: string;
  personId: string;
  kind: (typeof timeOffKinds)[number];
  startDate: string;
  endDate: string;
  note: string;
  status: (typeof timeOffStatuses)[number];
  requestedById: string;
  decidedById: string | null;
  decidedAt: string | null;
  decisionNote: string;
  limitOverride: { byId: string; at: string; reason: string } | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
type Range = Pick<TimeOffRequest, "startDate" | "endDate">;
export const canUseTimeOff = (p: Person) =>
  p.active !== false && p.type === "Employee";
export const isTimeOffApprover = (p: Person) =>
  canUseTimeOff(p) && ["Partner", "Operations"].includes(p.role);
export const canOverrideTimeOffLimit = (p: Person) =>
  canUseTimeOff(p) && p.role === "Partner";
export const canApproveTimeOff = (
  p: Person,
  r: Pick<TimeOffRequest, "personId">,
) =>
  isTimeOffApprover(p) && (p.id !== r.personId || canOverrideTimeOffLimit(p));
export const isActiveTimeOff = (r: TimeOffRequest) =>
  r.status === "Pending" || r.status === "Approved";
export const validTimeOffDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
export function timeOffWorkdaysIn(r: Range, from: string, to: string) {
  const start = r.startDate > from ? r.startDate : from,
    end = r.endDate < to ? r.endDate : to;
  if (!validTimeOffDay(start) || !validTimeOffDay(end) || start > end) return 0;
  const date = new Date(start + "T12:00:00Z"),
    last = Date.parse(end + "T12:00:00Z");
  const count = Math.floor((last - date.getTime()) / 86400000) + 1;
  let days = Math.floor(count / 7) * 5;
  for (let i = 0; i < count % 7; i++) {
    const weekday = (date.getUTCDay() + i) % 7;
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}
export const timeOffWorkdays = (r: Range) =>
  timeOffWorkdaysIn(r, r.startDate, r.endDate);
export function ptoBalance(
  state: Pick<StudioState, "timeOff">,
  personId: string,
  year: number,
) {
  let used = 0,
    pending = 0,
    sick = 0;
  for (const r of state.timeOff ?? []) {
    if (r.personId !== personId) continue;
    const days = timeOffWorkdaysIn(r, `${year}-01-01`, `${year}-12-31`);
    if (r.kind === "PTO") {
      if (r.status === "Approved") used += days;
      if (r.status === "Pending") pending += days;
    } else if (r.status === "Approved") sick += days;
  }
  const extraUsed = Math.max(0, used - PTO_STANDARD_DAYS);
  return {
    used,
    pending,
    standardLeft: Math.max(0, PTO_STANDARD_DAYS - used),
    extraUsed,
    extraLeft: Math.max(0, PTO_EXTRA_DAYS - extraUsed),
    left: Math.max(0, PTO_MAX_DAYS - used),
    sick,
  };
}
export function ptoImpact(
  state: Pick<StudioState, "timeOff">,
  request: Range & {
    id?: string;
    personId: string;
    kind: TimeOffRequest["kind"];
  },
  { includePending = false } = {},
) {
  if (
    !validTimeOffDay(request.startDate) ||
    !validTimeOffDay(request.endDate) ||
    request.startDate > request.endDate
  )
    return [];
  const result = [];
  for (
    let year = Number(request.startDate.slice(0, 4));
    year <= Number(request.endDate.slice(0, 4));
    year++
  ) {
    const days = timeOffWorkdaysIn(request, `${year}-01-01`, `${year}-12-31`);
    const balance = ptoBalance(
      { timeOff: (state.timeOff ?? []).filter((r) => r.id !== request.id) },
      request.personId,
      year,
    );
    const before = balance.used + (includePending ? balance.pending : 0);
    const standardDays =
      request.kind === "PTO"
        ? Math.min(days, Math.max(0, PTO_STANDARD_DAYS - before))
        : 0;
    result.push({
      year,
      days,
      standardDays,
      extraDays: request.kind === "PTO" ? days - standardDays : 0,
      overBy:
        request.kind === "PTO" ? Math.max(0, before + days - PTO_MAX_DAYS) : 0,
      usedAfter: before + (request.kind === "PTO" ? days : 0),
    });
  }
  return result;
}
/** Closed projection also protects callers that start from an unprojected snapshot. */
export function projectTimeOff(
  rows: TimeOffRequest[] | undefined,
  actor: Person,
): TimeOffRequest[] {
  if (!canUseTimeOff(actor)) return [];
  return (rows ?? [])
    .filter((r) => r.personId === actor.id || isTimeOffApprover(actor))
    .map((r) => ({
      id: r.id,
      personId: r.personId,
      kind: r.kind,
      startDate: r.startDate,
      endDate: r.endDate,
      note: r.note,
      status: r.status,
      requestedById: r.requestedById,
      decidedById: r.decidedById,
      decidedAt: r.decidedAt,
      decisionNote: r.decisionNote,
      limitOverride: r.limitOverride
        ? {
            byId: r.limitOverride.byId,
            at: r.limitOverride.at,
            reason: r.limitOverride.reason,
          }
        : null,
      revision: r.revision,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
}
export function timeOffRangeError(r: Range) {
  if (!validTimeOffDay(r.startDate) || !validTimeOffDay(r.endDate))
    return "Choose valid start and end dates.";
  if (r.startDate > r.endDate)
    return "The end date must be on or after the start date.";
  if ((Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 >= 60)
    return "Requests can cover up to 60 days. Split longer leave into two requests.";
  if (!timeOffWorkdays(r)) return "Choose at least one weekday.";
  return "";
}
export const timeOffLimitMessage = (overBy: number) =>
  `This would take you past the 20-day yearly limit by ${overBy} day${overBy === 1 ? "" : "s"}. A partner can approve an exception.`;
