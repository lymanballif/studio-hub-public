import type {
  MixtapeContent,
  MixtapeContributor,
  MixtapeRelease,
  MixtapeSettings,
} from "./mixtapes.js";
const pick = (r: object, keys: string[]) =>
  Object.fromEntries(
    keys
      .filter((k) => Object.hasOwn(r, k))
      .map((k) => [k, (r as Record<string, unknown>)[k]]),
  );
const playlist = (r: MixtapeContent["playlist"]) =>
  pick(r, [
    "status",
    "url",
    "trackList",
    "requestedDate",
    "receivedDate",
    "notes",
    "version",
  ]);
const mixing = (r: MixtapeContent["mixing"]) =>
  pick(r, [
    "status",
    "mixerName",
    "mixerContact",
    "mixerUrl",
    "playlistVersion",
    "handoffDate",
    "targetDate",
    "url",
    "receivedDate",
    "notes",
    "version",
    "finishedConfirmed",
  ]);
const artwork = (r: MixtapeContent["artwork"]) =>
  pick(r, [
    "status",
    "url",
    "requestedDate",
    "targetDate",
    "receivedDate",
    "notes",
    "version",
  ]);
const content = (r: MixtapeContent) => ({
  ...pick(r, [
    "title",
    "attribution",
    "artworkCredit",
    "artworkCreditNotApplicable",
  ]),
  playlist: playlist(r.playlist),
  mixing: mixing(r.mixing),
  artwork: artwork(r.artwork),
});
const confirmation = (r: MixtapeRelease["readyConfirmation"]) =>
  r ? pick(r, ["contentRevision", "at", "actorId", "confirmed"]) : null;
export const projectMixtapeContributor = (r: MixtapeContributor) =>
  pick(r, [
    "id",
    "displayName",
    "email",
    "handles",
    "profileUrl",
    "notes",
    "createdAt",
    "updatedAt",
    "revision",
  ]) as unknown as MixtapeContributor;
export const projectMixtapeSettings = (r: MixtapeSettings) =>
  pick(r, [
    "cadenceMinimum",
    "cadenceMaximum",
    "revision",
  ]) as unknown as MixtapeSettings;
export function projectMixtapeRelease(r: MixtapeRelease): MixtapeRelease {
  return {
    ...pick(r, [
      "id",
      "contributorId",
      "ownerId",
      "releaseNumber",
      "lifecycle",
      "productionStartedAt",
      "nextAction",
      "nextActionDate",
      "blocker",
      "notes",
      "plannedReleaseDate",
      "contentRevision",
      "boardOrder",
      "createdAt",
      "updatedAt",
      "revision",
    ]),
    ...content(r),
    invitation: pick(r.invitation, [
      "sentDate",
      "channel",
      "destination",
      "sentBy",
      "threadUrl",
      "replyStatus",
      "replyDate",
      "acceptedDate",
      "followUpDate",
    ]),
    readyConfirmation: confirmation(r.readyConfirmation),
    website: {
      ...pick(r.website, [
        "draftUrl",
        "draftDate",
        "stagingUrl",
        "stagedDate",
        "publicUrl",
        "currentlyLive",
        "firstPublishedAt",
        "lastPublishedAt",
      ]),
      staging: confirmation(r.website.staging),
      publication: confirmation(r.website.publication),
      publishedSnapshot: r.website.publishedSnapshot
        ? content(r.website.publishedSnapshot)
        : null,
    },
    history: r.history.map((h) => ({
      ...pick(h, [
        "id",
        "kind",
        "at",
        "actorId",
        "note",
        "date",
        "channel",
        "destination",
        "url",
        "previousDate",
        "newDate",
        "contentRevision",
      ]),
      snapshot: h.snapshot ? content(h.snapshot) : null,
    })),
  } as unknown as MixtapeRelease;
}
