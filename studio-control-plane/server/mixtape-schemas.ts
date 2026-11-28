import { z } from "zod";
import {
  artworkStatuses,
  mixStatuses,
  mixtapeLifecycles,
  mixtapeStages,
  playlistStatuses,
  type MixtapeRelease,
} from "../shared/mixtapes.js";
import type { StudioState } from "../shared/types.js";
const text = z.string().trim().max(12000),
  short = z.string().trim().min(1).max(200),
  optionalText = z.string().trim().max(200);
const revision = z.number().int().positive(),
  id = short;
export const mixtapeDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Use a valid calendar date",
  );
const day = mixtapeDay.nullable(),
  instant = z.string().datetime({ offset: true });
export const mixtapeUrl = z
  .string()
  .url()
  .max(2000)
  .refine((v) => /^https?:\/\//i.test(v), "Use an HTTP or HTTPS link");
const url = mixtapeUrl.nullable();
const email = z
  .string()
  .trim()
  .email()
  .max(320)
  .transform((v) => v.toLowerCase())
  .nullable();
const contributorFields = {
  displayName: short,
  email,
  handles: optionalText,
  profileUrl: url,
  notes: text,
};
export const mixtapeContributorSchema = z
  .object({
    ...contributorFields,
    id,
    createdAt: instant,
    updatedAt: instant,
    revision,
  })
  .strict();
const newContributor = z
  .object({
    displayName: short,
    email: email.default(null),
    handles: optionalText.default(""),
    profileUrl: url.default(null),
    notes: text.default(""),
  })
  .strict();
export const mixtapeCreateSchema = z
  .object({
    contributorId: id.optional(),
    contributor: newContributor.optional(),
    ownerId: id.nullable().optional(),
    note: text.optional(),
    allowRepeat: z.boolean().default(false),
  })
  .strict()
  .refine(
    (v) => !!v.contributorId !== !!v.contributor,
    "Choose an existing contributor or enter a new contributor",
  );
export const mixtapeContributorUpdateSchema = z
  .object({
    id,
    expectedContributorRevision: revision,
    ...z.object(contributorFields).partial().shape,
  })
  .strict();
const target = { id, expectedMixtapeRevision: revision };
export const mixtapeUpdateSchema = z
  .object({
    ...target,
    ownerId: id.nullable().optional(),
    releaseNumber: short.nullable().optional(),
    title: optionalText.optional(),
    attribution: optionalText.optional(),
    artworkCredit: optionalText.optional(),
    artworkCreditNotApplicable: z.boolean().optional(),
    nextAction: text.optional(),
    nextActionDate: day.optional(),
    blocker: text.optional(),
    notes: text.optional(),
  })
  .strict();
const contactBase = {
  ...target,
  date: mixtapeDay,
  note: text.default(""),
  threadUrl: url.default(null),
};
export const mixtapeContactSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...contactBase,
      kind: z.literal("invitation"),
      channel: short,
      destination: short,
      followUpDate: day.default(null),
    })
    .strict(),
  z
    .object({ ...contactBase, kind: z.literal("acceptance") })
    .strict()
    .refine(
      (v) => !!v.note || !!v.threadUrl,
      "Record an acceptance note or thread link",
    ),
  z
    .object({
      ...contactBase,
      kind: z.literal("reply"),
      replyStatus: z.enum(["Replied", "Declined"]),
    })
    .strict()
    .refine(
      (v) => !!v.note || !!v.threadUrl,
      "Record the reply note or thread link",
    ),
  z
    .object({
      ...contactBase,
      kind: z.literal("follow-up"),
      channel: short,
      destination: short,
      nextFollowUpDate: day,
    })
    .strict()
    .refine(
      (v) => !!v.note || !!v.threadUrl,
      "Record the follow-up note or thread link",
    ),
  z
    .object({
      ...contactBase,
      kind: z.literal("correction"),
      clear: z.enum(["acceptance", "invitation"]),
      reason: short,
    })
    .strict(),
]);
const playlistFields = {
  status: z.enum(playlistStatuses),
  url,
  trackList: text,
  requestedDate: day,
  receivedDate: day,
  notes: text,
};
const mixingFields = {
  status: z.enum(mixStatuses),
  mixerName: optionalText,
  mixerContact: optionalText,
  mixerUrl: url,
  handoffDate: day,
  targetDate: day,
  url,
  receivedDate: day,
  notes: text,
  finishedConfirmed: z.boolean(),
};
const artworkFields = {
  status: z.enum(artworkStatuses),
  url,
  requestedDate: day,
  targetDate: day,
  receivedDate: day,
  notes: text,
};
const assetPatch = <T extends z.ZodRawShape>(fields: T) =>
  z
    .object({
      ...z.object(fields).partial().shape,
      recordNewVersion: z.boolean().optional(),
    })
    .strict();
export const mixtapeProductionSchema = z
  .object({
    ...target,
    start: z.literal(true).optional(),
    playlist: assetPatch(playlistFields).optional(),
    mixing: assetPatch({
      ...mixingFields,
      confirmCurrentPlaylist: z.boolean(),
    }).optional(),
    artwork: assetPatch(artworkFields).optional(),
    note: text.default(""),
  })
  .strict();
export const mixtapeReadySchema = z
  .object({
    ...target,
    ready: z.boolean(),
    confirmed: z.boolean().optional(),
    reason: text.default(""),
  })
  .strict();
export const mixtapeScheduleSchema = z
  .object({ ...target, date: day, reason: short })
  .strict();
export const mixtapeSiteSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...target,
      kind: z.literal("draft"),
      url: mixtapeUrl,
      date: mixtapeDay,
      note: text.default(""),
    })
    .strict(),
  z
    .object({
      ...target,
      kind: z.literal("staging"),
      url: mixtapeUrl,
      date: mixtapeDay,
      checked: z.boolean(),
      note: text.default(""),
    })
    .strict(),
  z
    .object({
      ...target,
      kind: z.literal("staging-check"),
      checked: z.literal(true),
      note: text.default(""),
    })
    .strict(),
  z
    .object({
      ...target,
      kind: z.literal("publication"),
      url: mixtapeUrl,
      publishedAt: instant,
      checkedLive: z.literal(true),
      note: text.default(""),
    })
    .strict(),
  z.object({ ...target, kind: z.literal("removal"), reason: short }).strict(),
  z
    .object({
      ...target,
      kind: z.literal("correction"),
      clear: z.enum(["draft", "staging"]),
      reason: short,
    })
    .strict(),
]);
export const mixtapeLifecycleSchema = z
  .object({ ...target, lifecycle: z.enum(mixtapeLifecycles), reason: short })
  .strict();
export const mixtapeReorderSchema = z
  .object({
    ...target,
    stage: z.enum(mixtapeStages),
    beforeId: id.nullable().optional(),
    afterId: id.nullable().optional(),
  })
  .strict();
export const mixtapeSettingsSchema = z
  .object({
    cadenceMinimum: z.number().int().min(1).max(20),
    cadenceMaximum: z.number().int().min(1).max(20),
    revision,
  })
  .strict()
  .refine(
    (v) => v.cadenceMinimum <= v.cadenceMaximum,
    "Cadence minimum must not exceed maximum",
  );
export const mixtapeSettingsUpdateSchema = z
  .object({
    expectedSettingsRevision: revision,
    cadenceMinimum: z.number().int().min(1).max(20),
    cadenceMaximum: z.number().int().min(1).max(20),
  })
  .strict()
  .refine(
    (v) => v.cadenceMinimum <= v.cadenceMaximum,
    "Cadence minimum must not exceed maximum",
  );
const confirmation = z
  .object({
    contentRevision: revision,
    at: instant,
    actorId: id,
    confirmed: z.boolean(),
  })
  .strict();
const playlist = z.object({ ...playlistFields, version: revision }).strict();
const mixing = z
  .object({
    ...mixingFields,
    playlistVersion: revision.nullable(),
    version: revision,
  })
  .strict();
const artwork = z.object({ ...artworkFields, version: revision }).strict();
const content = {
  title: optionalText,
  attribution: optionalText,
  artworkCredit: optionalText,
  artworkCreditNotApplicable: z.boolean(),
  playlist,
  mixing,
  artwork,
};
const snapshot = z.object(content).strict().nullable();
export const mixtapeReleaseSchema = z
  .object({
    ...content,
    id,
    contributorId: id,
    ownerId: id.nullable(),
    releaseNumber: short.nullable(),
    lifecycle: z.enum(mixtapeLifecycles),
    invitation: z
      .object({
        sentDate: day,
        channel: short.nullable(),
        destination: short.nullable(),
        sentBy: id.nullable(),
        threadUrl: url,
        replyStatus: z.enum(["Unknown", "Accepted", "Declined", "Replied"]),
        replyDate: day,
        acceptedDate: day,
        followUpDate: day,
      })
      .strict(),
    productionStartedAt: instant.nullable(),
    nextAction: text,
    nextActionDate: day,
    blocker: text,
    notes: text,
    plannedReleaseDate: day,
    contentRevision: revision,
    readyConfirmation: confirmation.nullable(),
    website: z
      .object({
        draftUrl: url,
        draftDate: day,
        stagingUrl: url,
        stagedDate: day,
        staging: confirmation.nullable(),
        publicUrl: url,
        currentlyLive: z.boolean(),
        firstPublishedAt: instant.nullable(),
        lastPublishedAt: instant.nullable(),
        publication: confirmation.nullable(),
        publishedSnapshot: snapshot,
      })
      .strict(),
    history: z.array(
      z
        .object({
          id,
          kind: short,
          at: instant,
          actorId: id,
          note: text,
          date: day,
          channel: short.nullable(),
          destination: short.nullable(),
          url,
          previousDate: day,
          newDate: day,
          contentRevision: revision,
          snapshot,
        })
        .strict(),
    ),
    boardOrder: z.number().finite(),
    createdAt: instant,
    updatedAt: instant,
    revision,
  })
  .strict();
export const mixtapeSchemas = {
  "mixtape.create": mixtapeCreateSchema,
  "mixtape-contributor.update": mixtapeContributorUpdateSchema,
  "mixtape.update": mixtapeUpdateSchema,
  "mixtape.contact.record": mixtapeContactSchema,
  "mixtape.production.update": mixtapeProductionSchema,
  "mixtape.ready.set": mixtapeReadySchema,
  "mixtape.schedule.set": mixtapeScheduleSchema,
  "mixtape.site.record": mixtapeSiteSchema,
  "mixtape.lifecycle.set": mixtapeLifecycleSchema,
  "mixtape.reorder": mixtapeReorderSchema,
  "mixtape.settings.update": mixtapeSettingsUpdateSchema,
};
export function validateMixtapeReferences(
  r: MixtapeRelease,
  s: StudioState,
  fail: (message: string, status?: number) => never,
) {
  if (!s.mixtapeContributors?.some((c) => c.id === r.contributorId))
    fail("Contributor not found");
  const people = new Set(s.people.map((p) => p.id));
  for (const id of [
    r.ownerId,
    r.invitation.sentBy,
    r.readyConfirmation?.actorId,
    r.website.staging?.actorId,
    r.website.publication?.actorId,
    ...r.history.map((h) => h.actorId),
  ])
    if (id && !people.has(id)) fail("Missing mixtape teammate reference");
  if (new Set(r.history.map((h) => h.id)).size !== r.history.length)
    fail("Duplicate mixtape history identity");
  if (r.history.some((h) => h.contentRevision > r.contentRevision))
    fail("History references a future content revision");
  if (
    r.playlist.status === "Received" &&
    (!(r.playlist.url || r.playlist.trackList.trim()) ||
      !r.playlist.receivedDate)
  )
    fail("Received playlist requires a link or track list and receipt date");
  if (
    r.artwork.status === "Received" &&
    (!r.artwork.url || !r.artwork.receivedDate)
  )
    fail("Received artwork requires a link and receipt date");
  if (
    r.mixing.status === "MP3 received" &&
    (!r.mixing.url ||
      !r.mixing.receivedDate ||
      !r.mixing.finishedConfirmed ||
      !r.mixing.playlistVersion)
  )
    fail(
      "Received MP3 requires a link, receipt date, playlist version and finished confirmation",
    );
  if (
    r.mixing.status !== "Not sent" &&
    (!r.mixing.handoffDate || !r.mixing.mixerName || !r.mixing.playlistVersion)
  )
    fail(
      "Mixer handoff requires the mixer name, handoff date and playlist version",
    );
  if (
    r.invitation.sentDate &&
    (!r.invitation.channel || !r.invitation.destination || !r.invitation.sentBy)
  )
    fail("Invitation requires channel, destination and teammate");
  if (
    r.invitation.replyStatus === "Accepted" &&
    (!r.invitation.acceptedDate || !r.invitation.replyDate)
  )
    fail("Acceptance requires a reply date");
  if (
    r.website.staging &&
    (!r.invitation.acceptedDate ||
      !r.website.stagingUrl ||
      !r.website.stagedDate)
  )
    fail("Staging requires acceptance, URL and recorded date");
  if (
    r.website.currentlyLive &&
    (!r.website.firstPublishedAt ||
      !r.website.publication ||
      !r.website.publishedSnapshot ||
      !r.website.publicUrl)
  )
    fail("Live publication evidence is incomplete");
  if (
    r.website.firstPublishedAt &&
    (!r.website.lastPublishedAt ||
      !r.website.publishedSnapshot ||
      !r.website.publication)
  )
    fail("Publication history is incomplete");
  for (const c of [
    r.readyConfirmation,
    r.website.staging,
    r.website.publication,
  ])
    if (c && c.contentRevision > r.contentRevision)
      fail("Confirmation references a future content revision");
  if (
    r.releaseNumber &&
    s.mixtapeReleases?.some(
      (x) => x.id !== r.id && x.releaseNumber === r.releaseNumber,
    )
  )
    fail("This release number is already in use");
}
