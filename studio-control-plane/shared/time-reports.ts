import type { StudioState, TimeEntry } from "./types.js";
import { durationClock, zonedDateTime } from "./time-entry.js";
import { weekStart } from "./calculations.js";
/** What reports and exports call time that has no project. */
export const INTERNAL_WORK_LABEL = "No project (internal)";
/** A contractor's time on a project they no longer belong to, when no name was recorded with it. */
export const FORMER_PROJECT_LABEL = "Former project";
/** The project name recorded with the time. Records saved before the rename call internal time "Studio / internal". */
export const snapshotProjectName = (e: Pick<TimeEntry, "displaySnapshot">) =>
  e.displaySnapshot?.projectName === "Studio / internal"
    ? INTERNAL_WORK_LABEL
    : e.displaySnapshot?.projectName;
/** Why time was held for review. Held time saved before the wording change keeps its old sentence, so it is translated here for display. */
const OLD_HELD_REASONS: Record<string, string> = {
  "The captured work attribution needs review.":
    "The project or task saved with this timer needs review.",
  "The captured work target is unavailable or inconsistent.":
    "The project or task for this timer is missing or no longer matches.",
  "The captured commercial attribution needs review.":
    "The billing agreement linked to this timer needs review.",
  "The captured work attribution needs correction.":
    "The project or task saved with this timer needs correcting.",
  "Completed timer attribution":
    "Changed the project or task of the whole timer",
};
const OLD_INTERNAL_OVERLAP = "Overlaps existing time for Studio / internal";
export const heldTimeReason = (reason: string) =>
  Object.hasOwn(OLD_HELD_REASONS, reason)
    ? OLD_HELD_REASONS[reason]!
    : reason.startsWith(OLD_INTERNAL_OVERLAP)
      ? "Overlaps existing time for " +
        INTERNAL_WORK_LABEL +
        reason.slice(OLD_INTERNAL_OVERLAP.length)
      : reason;
export interface TimeFilters {
  from?: string;
  to?: string;
  personId?: string;
  clientId?: string;
  projectId?: string;
  classification?: string;
  phase?: string;
  text?: string;
  tag?: string;
  group?: string;
  subgroup?: string;
}
export function filterTime(
  s: StudioState,
  filters: TimeFilters,
  entries = s.timeEntries,
) {
  // Cheap field checks run first; project and task lookups use maps built once per call.
  // A contractor's time on a project they have left arrives with no project id and `readOnlyHistory`. It is not internal time.
  const projects =
    filters.clientId || filters.text
      ? new Map(s.projects.map((p) => [p.id, p]))
      : undefined;
  const tasks = filters.text
    ? new Map(s.assignments.map((t) => [t.id, t]))
    : undefined;
  const text = filters.text?.toLowerCase();
  return entries.filter((e) => {
    if (
      (filters.from && e.date < filters.from) ||
      (filters.to && e.date > filters.to)
    )
      return false;
    if (
      filters.personId &&
      filters.personId !== "all" &&
      e.personId !== filters.personId
    )
      return false;
    if (
      filters.projectId &&
      filters.projectId !== "all" &&
      (filters.projectId === "internal"
        ? e.projectId !== null || Boolean(e.readOnlyHistory)
        : e.projectId !== filters.projectId)
    )
      return false;
    if (
      filters.classification &&
      filters.classification !== "all" &&
      (e.readOnlyHistory
        ? "former"
        : e.projectId
          ? e.billable
            ? "billable"
            : "non-billable"
          : "internal") !== filters.classification
    )
      return false;
    if (
      (filters.phase && e.phase !== filters.phase) ||
      (filters.tag && !e.tags?.includes(filters.tag))
    )
      return false;
    const p = e.projectId ? projects?.get(e.projectId) : undefined;
    if (filters.clientId && p?.clientId !== filters.clientId) return false;
    return (
      !text ||
      [
        e.note,
        p?.name,
        e.assignmentId ? tasks?.get(e.assignmentId)?.title : undefined,
      ]
        .join(" ")
        .toLowerCase()
        .includes(text)
    );
  });
}
export function runningEntries(s: StudioState, now: number): TimeEntry[] {
  const rows: TimeEntry[] = [];
  for (const timer of s.timers) {
    let cursor = Date.parse(timer.startedAt);
    if (!Number.isFinite(cursor) || cursor >= now) continue;
    while (cursor < now) {
      const date = zonedDateTime(cursor, s.studio.timezone).date;
      let end = now;
      if (zonedDateTime(now - 1, s.studio.timezone).date !== date) {
        let low = cursor,
          high = now;
        while (high - low > 1) {
          const mid = Math.floor((low + high) / 2);
          if (zonedDateTime(mid, s.studio.timezone).date === date) low = mid;
          else high = mid;
        }
        end = high;
      }
      rows.push({
        ...timer,
        id: "running:" + timer.id + ":" + date,
        date,
        hours: (end - cursor) / 3600000,
        source: "Timer",
        revision: 0,
        intervalStart: new Date(cursor).toISOString(),
        intervalEnd: new Date(end).toISOString(),
        intervalTimezone: s.studio.timezone,
      });
      cursor = end;
    }
  }
  return rows;
}
/** An entry's billed value in whole cents. Each entry rounds once, so on-screen totals equal the sum of exported rows. */
export const entryAmountCents = (e: TimeEntry) =>
  e.projectId && e.billable && e.billRateCents != null && e.billCurrency
    ? Math.round(e.hours * e.billRateCents)
    : null;
export const timeTotals = (entries: TimeEntry[]) => {
  const hours = entries.reduce((n, e) => n + e.hours, 0),
    billableHours = entries
      .filter((e) => e.projectId && e.billable)
      .reduce((n, e) => n + e.hours, 0);
  const internalHours = entries
      .filter((e) => e.projectId == null && !e.readOnlyHistory)
      .reduce((n, e) => n + e.hours, 0),
    historicalHours = entries
      .filter((e) => e.readOnlyHistory)
      .reduce((n, e) => n + e.hours, 0);
  const amounts: Record<string, number> = {};
  let unratedBillableHours = 0;
  for (const e of entries) {
    const cents = entryAmountCents(e);
    if (cents != null)
      amounts[e.billCurrency!] = (amounts[e.billCurrency!] ?? 0) + cents;
    else if (e.projectId && e.billable && !e.readOnlyHistory)
      unratedBillableHours += e.hours;
  }
  return {
    hours,
    billableHours,
    internalHours,
    historicalHours,
    billablePercent: hours ? (billableHours / hours) * 100 : 0,
    count: entries.length,
    amounts,
    unratedBillableHours,
  };
};
export function groupTime(
  s: StudioState,
  entries: TimeEntry[],
  group = "client",
  subgroup = "project",
) {
  const label = (e: TimeEntry, kind: string) =>
    kind === "person"
      ? (s.people.find((p) => p.id === e.personId)?.name ?? "Unknown person")
      : kind === "task"
        ? (s.assignments.find((t) => t.id === e.assignmentId)?.title ??
          (e.readOnlyHistory ? e.displaySnapshot?.taskTitle : undefined) ??
          "General work")
        : kind === "phase"
          ? (e.phase ?? "No phase")
          : kind === "project"
            ? (s.projects.find((p) => p.id === e.projectId)?.name ??
              snapshotProjectName(e) ??
              (e.readOnlyHistory ? FORMER_PROJECT_LABEL : INTERNAL_WORK_LABEL))
            : (s.organizations.find(
                (c) =>
                  c.id ===
                  s.projects.find((p) => p.id === e.projectId)?.clientId,
              )?.name ??
              (e.readOnlyHistory ? FORMER_PROJECT_LABEL : INTERNAL_WORK_LABEL));
  const value = (e: TimeEntry, kind: string) =>
    kind === "person"
      ? e.personId
      : kind === "phase"
        ? e.phase
        : e.readOnlyHistory
          ? "history:" + label(e, kind)
          : kind === "task"
            ? e.assignmentId
            : kind === "project"
              ? e.projectId
              : s.projects.find((p) => p.id === e.projectId)?.clientId;
  const kinds = [
      group,
      ...(subgroup ? [subgroup] : []),
      ...(group === "client" && subgroup === "project" ? ["task"] : []),
    ],
    groups = new Map<string, { labels: string[]; entries: TimeEntry[] }>();
  for (const e of entries) {
    const key = JSON.stringify(kinds.map((kind) => value(e, kind)));
    const existing = groups.get(key);
    if (existing) existing.entries.push(e);
    else
      groups.set(key, {
        labels: kinds.map((kind) => label(e, kind)),
        entries: [e],
      });
  }
  return [...groups.values()]
    .map(({ labels, entries }) => ({ labels, ...timeTotals(entries) }))
    .sort((a, b) => a.labels.join().localeCompare(b.labels.join()));
}
export function detailedTimeRows(
  s: StudioState,
  entries: TimeEntry[],
  finance = true,
) {
  return entries.map((e) => {
    const project = s.projects.find((p) => p.id === e.projectId);
    return [
      e.date,
      project?.name ?? snapshotProjectName(e) ?? INTERNAL_WORK_LABEL,
      s.assignments.find((t) => t.id === e.assignmentId)?.title ??
        e.displaySnapshot?.taskTitle ??
        "",
      Number(e.hours.toFixed(4)),
      e.note,
      e.readOnlyHistory ? "" : e.billable ? "Yes" : "No",
      s.people.find((p) => p.id === e.personId)?.name ?? "",
      s.organizations.find((c) => c.id === project?.clientId)?.name ?? "",
      e.phase ?? "",
      s.deliverables.find((d) => d.id === e.deliverableId)?.title ?? "",
      e.intervalStart ?? "",
      e.intervalEnd ?? "",
      e.intervalTimezone ?? s.studio.timezone,
      durationClock(e.hours),
      e.source,
      s.weekReviews.find(
        (w) => w.personId === e.personId && w.weekStart === weekStart(e.date),
      )?.status ?? "Unsubmitted",
      e.tags?.join(", ") ?? "",
      e.billRateCents ?? "",
      e.billCurrency ?? "",
      entryAmountCents(e) != null
        ? (entryAmountCents(e)! / 100).toFixed(2)
        : "",
    ].slice(0, finance ? 20 : 17);
  });
}
export const detailedTimeHeader = [
  "Date",
  "Project",
  "Task",
  "Hours",
  "Note",
  "Billable",
  "Person",
  "Client",
  "Phase",
  "Deliverable",
  "Start",
  "End",
  "Timezone",
  "h:mm:ss",
  "Source",
  "Week status",
  "Tags",
  "Bill rate cents",
  "Bill currency",
  "Bill amount",
];
export const detailedTimeHeaderFor = (finance: boolean) =>
  finance ? detailedTimeHeader : detailedTimeHeader.slice(0, 17);
export function timeCSV(rows: unknown[][]) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            let cell = String(value ?? "");
            if (/^[\s]*[=+\-@\t\r]/.test(cell)) cell = "'" + cell;
            return '"' + cell.replaceAll('"', '""') + '"';
          })
          .join(","),
      )
      .join("\r\n") +
    "\r\n"
  );
}
