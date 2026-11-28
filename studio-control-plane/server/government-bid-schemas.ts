import { z } from "zod";
import {
  bidLifecycles,
  bidStages,
  type GovernmentBid,
} from "../shared/government-bids.js";
import type { StudioState } from "../shared/types.js";
import { bidTransition } from "../shared/editorial-state-machine.js";

const short = z.string().trim().min(1).max(200);
const note = z.string().trim().max(12000);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date",
  )
  .nullable();
const fields = {
  name: short,
  agency: short,
  solicitation: z.string().trim().max(200),
  solicitationUrl: z.union([
    z.literal(""),
    z
      .string()
      .url()
      .max(2000)
      .refine((value) => /^https?:/.test(value), "Use an HTTP or HTTPS link"),
  ]),
  stage: z.enum(bidStages),
  lifecycle: z.enum(bidLifecycles),
  ownerId: short.nullable(),
  contributorIds: z.array(short).max(50),
  valueCents: z.number().int().min(0).max(100000000000).nullable(),
  decisionDate: day,
  dueDate: day,
  openingDate: day,
  startDate: day,
  submittedDate: day,
  awardDate: day,
  submissionEvidence: note,
  awardEvidence: note,
  nextAction: note,
  blocker: note,
  notes: note,
  handoffNotes: note,
  checklist: z
    .array(z.object({ id: short, label: short, done: z.boolean() }).strict())
    .max(100),
};
export const bidCreateSchema = z
  .object({
    ...fields,
    solicitation: fields.solicitation.default(""),
    solicitationUrl: fields.solicitationUrl.default(""),
    stage: fields.stage.default("Go / no-go"),
    lifecycle: fields.lifecycle.default("Open"),
    ownerId: fields.ownerId.optional(),
    contributorIds: fields.contributorIds.default([]),
    valueCents: fields.valueCents.default(null),
    decisionDate: day.default(null),
    dueDate: day.default(null),
    openingDate: day.default(null),
    startDate: day.default(null),
    submittedDate: day.default(null),
    awardDate: day.default(null),
    submissionEvidence: note.default(""),
    awardEvidence: note.default(""),
    nextAction: note.default(""),
    blocker: note.default(""),
    notes: note.default(""),
    handoffNotes: note.default(""),
    checklist: fields.checklist.default([]),
  })
  .strict();
export const bidUpdateSchema = z
  .object({
    id: short,
    expectedBidRevision: z.number().int().positive(),
    ...z.object(fields).partial().shape,
  })
  .strict();
export const bidMoveSchema = z
  .object({
    id: short,
    expectedBidRevision: z.number().int().positive(),
    stage: z.enum(bidStages),
    ownerId: short.nullable().optional(),
    beforeId: short.nullable().optional(),
    afterId: short.nullable().optional(),
  })
  .strict();
export const bidRecordSchema = z
  .object({
    ...fields,
    id: short,
    currency: z.string().regex(/^[A-Z]{3}$/),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    revision: z.number().int().positive(),
  })
  .strict();
export function validateBid(
  bid: GovernmentBid,
  state: StudioState,
  fail: (message: string, status?: number) => never,
) {
  if (new Set(bid.contributorIds).size !== bid.contributorIds.length)
    fail("Choose each contributor only once");
  for (const id of [bid.ownerId, ...bid.contributorIds].filter(
    (id): id is string => Boolean(id),
  )) {
    const person = state.people.find((person) => person.id === id);
    if (!person) fail("Choose an existing team member for this bid");
  }
  if (
    new Set(bid.checklist.map((item) => item.id)).size !== bid.checklist.length
  )
    fail("Each readiness item needs a unique identity");
  const transition = bidTransition(bid, "save");
  if (!transition.ok) fail(transition.message, transition.status);
}
