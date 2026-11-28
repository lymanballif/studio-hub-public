import { z } from "zod";
import {
  officeHoursEpisodeStatuses,
  officeHoursStages,
} from "../shared/office-hours.js";
import type { OfficeHours } from "../shared/office-hours.js";
import type { StudioState } from "../shared/types.js";
import {
  episodeTransition,
  guestTransition,
} from "../shared/editorial-state-machine.js";
const id = z.string().trim().min(1).max(200),
  text = z.string().trim().max(12000),
  short = z.string().trim().max(200);
const revision = z.number().int().positive(),
  instant = z.string().datetime({ offset: true });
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
const url = z.union([
  z.literal(""),
  z
    .string()
    .url()
    .max(2000)
    .refine(
      (value) => /^https?:\/\//i.test(value),
      "Use an HTTP or HTTPS link",
    ),
]);
const guestFields = {
  name: id,
  organization: short,
  email: z.union([
    z.literal(""),
    z
      .string()
      .trim()
      .email()
      .max(320)
      .transform((value) => value.toLowerCase()),
  ]),
  profileUrl: url,
  topic: text,
  stage: z.enum(officeHoursStages),
  ownerId: id.nullable(),
  invitedOn: day,
  confirmedOn: day,
  followUpOn: day,
  notes: text,
};
const episodeFields = {
  title: id,
  topic: text,
  guestIds: z
    .array(id)
    .max(50)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Choose each guest once",
    ),
  hostId: id.nullable(),
  startsAt: instant.nullable(),
  durationMinutes: z.number().int().min(15).max(480),
  status: z.enum(officeHoursEpisodeStatuses),
  streamUrl: url,
  recordingUrl: url,
  notes: text,
};
export const officeHoursGuestSchema = z
  .object({
    ...guestFields,
    id,
    boardOrder: z.number().finite(),
    revision,
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const officeHoursEpisodeSchema = z
  .object({
    ...episodeFields,
    id,
    revision,
    createdAt: instant,
    updatedAt: instant,
  })
  .strict();
export const officeHoursSchema = z
  .object({
    guests: z.array(officeHoursGuestSchema).max(5000),
    episodes: z.array(officeHoursEpisodeSchema).max(5000),
  })
  .strict();
const target = {
  id: id.optional(),
  expectedRecordRevision: revision.optional(),
};
const existingTarget = { id, expectedRecordRevision: revision };
const targetMatches = (value: {
  id?: string;
  expectedRecordRevision?: number;
}) => !!value.id === !!value.expectedRecordRevision;
export const officeHoursSchemas = {
  "office-hours.guest.save": z
    .object({ ...target, ...guestFields })
    .strict()
    .refine(
      targetMatches,
      "Updating a guest requires its current record revision",
    ),
  "office-hours.episode.save": z
    .object({ ...target, ...episodeFields })
    .strict()
    .refine(
      targetMatches,
      "Updating an episode requires its current record revision",
    ),
  "office-hours.guest.reorder": z
    .object({
      ...existingTarget,
      beforeId: id.nullable().default(null),
      afterId: id.nullable().default(null),
    })
    .strict()
    .refine(
      (value) => !(value.beforeId && value.afterId),
      "Choose one board anchor",
    ),
};
export function validateOfficeHours(
  value: OfficeHours,
  state: StudioState,
  fail: (message: string, status?: number) => never,
) {
  const guests = new Set(value.guests.map((guest) => guest.id)),
    episodes = new Set(value.episodes.map((episode) => episode.id));
  if (
    guests.size !== value.guests.length ||
    episodes.size !== value.episodes.length
  )
    fail("Duplicate Office Hours identity");
  const people = new Set(state.people.map((person) => person.id));
  for (const guest of value.guests) {
    if (guest.ownerId && !people.has(guest.ownerId))
      fail("Guest owner not found");
    const transition = guestTransition(guest);
    if (!transition.ok) fail(transition.message, transition.status);
  }
  for (const episode of value.episodes) {
    if (episode.hostId && !people.has(episode.hostId))
      fail("Episode host not found");
    if (episode.guestIds.some((id) => !guests.has(id)))
      fail("Episode guest not found");
    const transition = episodeTransition(episode);
    if (!transition.ok) fail(transition.message, transition.status);
  }
}
