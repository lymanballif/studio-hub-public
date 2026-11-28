import { z } from "zod";
import {
  isActiveTimeOff,
  timeOffKinds,
  timeOffRangeError,
  timeOffStatuses,
  validTimeOffDay,
  type TimeOffRequest,
} from "../shared/time-off.js";
import type { StudioState } from "../shared/types.js";
export const TIME_OFF_SCHEMA_VERSION = 17;
const id = z.string().trim().min(1).max(200),
  revision = z.number().int().positive();
const day = z.string().refine(validTimeOffDay, "Use a valid calendar date");
const note = z.string().trim().max(500),
  instant = z.string().datetime({ offset: true });
const fields = {
  kind: z.enum(timeOffKinds),
  startDate: day,
  endDate: day,
  note: note.default(""),
};
export const timeOffRecordSchema = z
  .object({
    ...fields,
    id,
    personId: id,
    status: z.enum(timeOffStatuses),
    requestedById: id,
    decidedById: id.nullable(),
    decidedAt: instant.nullable(),
    decisionNote: note,
    limitOverride: z
      .object({ byId: id, at: instant, reason: note.min(1) })
      .strict()
      .nullable(),
    revision,
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const timeOffSchemas = {
  "time-off.save": z
    .object({
      ...fields,
      id: id.optional(),
      expectedRecordRevision: revision.optional(),
      personId: id.optional(),
      overrideLimitReason: note.min(1).optional(),
    })
    .strict()
    .refine(
      (p) => !!p.id === !!p.expectedRecordRevision,
      "Updating time off requires its current record revision",
    ),
  "time-off.decide": z
    .object({
      id,
      expectedRecordRevision: revision,
      decision: z.enum(["Approved", "Declined"]),
      note: note.default(""),
      overrideLimitReason: note.min(1).optional(),
    })
    .strict(),
  "time-off.cancel": z
    .object({ id, expectedRecordRevision: revision, note: note.default("") })
    .strict(),
};
export function validateTimeOff(
  rows: TimeOffRequest[],
  state: StudioState,
  fail: (message: string, status?: number) => never,
) {
  if (new Set(rows.map((r) => r.id)).size !== rows.length)
    fail("Duplicate time off identity");
  const people = new Set(state.people.map((p) => p.id));
  for (const r of rows) {
    for (const personId of [
      r.personId,
      r.requestedById,
      r.decidedById,
      r.limitOverride?.byId,
    ])
      if (personId && !people.has(personId)) fail("Time off person not found");
    const error = timeOffRangeError(r);
    if (error) fail(error);
    if (
      (r.status === "Approved" || r.status === "Declined") &&
      (!r.decidedById || !r.decidedAt)
    )
      fail("Decided time off needs a decision record");
    if (
      r.status === "Pending" &&
      (r.decidedById || r.decidedAt || r.limitOverride)
    )
      fail("Pending time off cannot have a decision record");
    if (r.status === "Declined" && !r.decisionNote)
      fail("Declining requires a reason");
    if (r.limitOverride && r.kind !== "PTO")
      fail("Only PTO can have a limit exception");
  }
  const active = rows
    .filter(isActiveTimeOff)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const ends = new Map<string, string>();
  for (const r of active) {
    if ((ends.get(r.personId) ?? "") >= r.startDate)
      fail("Active time off overlaps");
    ends.set(r.personId, r.endDate);
  }
}
