import type { StudioState } from "./types.js";
import { timeOffWorkdaysIn } from "./time-off.js";

export function utilization(state: StudioState, start: string) {
  const endDate = new Date(`${start}T12:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + 6);
  const end = endDate.toISOString().slice(0, 10);
  const activeInWeek = new Set(
    state.timeEntries
      .filter((entry) => entry.date >= start && entry.date <= end)
      .map((entry) => entry.personId),
  );
  for (const leave of state.timeOff ?? [])
    if (
      ["Approved", "Pending"].includes(leave.status) &&
      leave.startDate <= end &&
      leave.endDate >= start
    )
      activeInWeek.add(leave.personId);
  const historical = end < state.studio.today;
  const rows = state.people
    .filter(
      (person) =>
        person.type === "Employee" &&
        (activeInWeek.has(person.id) ||
          (!historical && person.active !== false)),
    )
    .map((person) => {
      const entries = state.timeEntries.filter(
        (entry) =>
          entry.personId === person.id &&
          entry.date >= start &&
          entry.date <= end,
      );
      const billable = entries
        .filter((entry) => entry.billable && entry.projectId != null)
        .reduce((sum, entry) => sum + entry.hours, 0);
      const total = entries.reduce((sum, entry) => sum + entry.hours, 0);
      const internal = entries
        .filter((e) => !e.projectId)
        .reduce((n, e) => n + e.hours, 0);
      // Approved time off reduces the hours a person could bill, the same way planning capacity does.
      const daysOff = (state.timeOff ?? [])
        .filter(
          (leave) =>
            leave.personId === person.id && leave.status === "Approved",
        )
        .reduce((sum, leave) => sum + timeOffWorkdaysIn(leave, start, end), 0);
      const capacity =
        person.weeklyCapacity == null
          ? null
          : Math.max(
              0,
              person.weeklyCapacity - (daysOff * person.weeklyCapacity) / 5,
            );
      return {
        person,
        billable,
        nonBillable: total - billable - internal,
        internal,
        total,
        capacity,
        rate:
          capacity != null && capacity > 0 ? (billable / capacity) * 100 : null,
      };
    });
  const capacity =
    rows.length > 0 && rows.every((row) => row.capacity != null)
      ? rows.reduce((sum, row) => sum + row.capacity!, 0)
      : null;
  const billable = rows.reduce((sum, row) => sum + row.billable, 0);
  const nonBillable = rows.reduce((sum, row) => sum + row.nonBillable, 0);
  return {
    start,
    end,
    rows,
    capacity,
    billable,
    nonBillable,
    internal: rows.reduce((n, r) => n + r.internal, 0),
    total: rows.reduce((n, r) => n + r.total, 0),
    rate: capacity != null && capacity > 0 ? (billable / capacity) * 100 : null,
  };
}
