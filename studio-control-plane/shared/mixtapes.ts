import type { Person } from "./types.js";

export const mixtapeStages = [
  "To invite",
  "Invited",
  "Accepted",
  "In production",
  "Ready to publish",
  "On staging",
  "Live",
] as const;
export type MixtapeStage = (typeof mixtapeStages)[number];
export const mixtapeLifecycles = [
  "Active",
  "Paused",
  "Declined",
  "Cancelled",
  "Archived",
] as const;
export const playlistStatuses = [
  "Not requested",
  "Requested",
  "Received",
  "Changes needed",
] as const;
export const mixStatuses = [
  "Not sent",
  "Queued with mixer",
  "Mixing",
  "Changes requested",
  "MP3 received",
] as const;
export const artworkStatuses = [
  "Not requested",
  "Requested",
  "In progress",
  "Changes requested",
  "Received",
] as const;
export interface MixtapeContributor {
  id: string;
  displayName: string;
  email: string | null;
  handles: string;
  profileUrl: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}
export interface MixtapePlaylist {
  status: (typeof playlistStatuses)[number];
  url: string | null;
  trackList: string;
  requestedDate: string | null;
  receivedDate: string | null;
  notes: string;
  version: number;
}
export interface MixtapeMix {
  status: (typeof mixStatuses)[number];
  mixerName: string;
  mixerContact: string;
  mixerUrl: string | null;
  playlistVersion: number | null;
  handoffDate: string | null;
  targetDate: string | null;
  url: string | null;
  receivedDate: string | null;
  notes: string;
  version: number;
  finishedConfirmed: boolean;
}
export interface MixtapeArtwork {
  status: (typeof artworkStatuses)[number];
  url: string | null;
  requestedDate: string | null;
  targetDate: string | null;
  receivedDate: string | null;
  notes: string;
  version: number;
}
export interface MixtapeContent {
  title: string;
  attribution: string;
  artworkCredit: string;
  artworkCreditNotApplicable: boolean;
  playlist: MixtapePlaylist;
  mixing: MixtapeMix;
  artwork: MixtapeArtwork;
}
export interface MixtapeHistory {
  id: string;
  kind: string;
  at: string;
  actorId: string;
  note: string;
  date: string | null;
  channel: string | null;
  destination: string | null;
  url: string | null;
  previousDate: string | null;
  newDate: string | null;
  contentRevision: number;
  snapshot: MixtapeContent | null;
}
export interface MixtapeConfirmation {
  contentRevision: number;
  at: string;
  actorId: string;
  confirmed: boolean;
}
export interface MixtapeRelease extends MixtapeContent {
  id: string;
  contributorId: string;
  ownerId: string | null;
  releaseNumber: string | null;
  lifecycle: (typeof mixtapeLifecycles)[number];
  invitation: {
    sentDate: string | null;
    channel: string | null;
    destination: string | null;
    sentBy: string | null;
    threadUrl: string | null;
    replyStatus: "Unknown" | "Accepted" | "Declined" | "Replied";
    replyDate: string | null;
    acceptedDate: string | null;
    followUpDate: string | null;
  };
  productionStartedAt: string | null;
  nextAction: string;
  nextActionDate: string | null;
  blocker: string;
  notes: string;
  plannedReleaseDate: string | null;
  contentRevision: number;
  readyConfirmation: MixtapeConfirmation | null;
  website: {
    draftUrl: string | null;
    draftDate: string | null;
    stagingUrl: string | null;
    stagedDate: string | null;
    staging: MixtapeConfirmation | null;
    publicUrl: string | null;
    currentlyLive: boolean;
    firstPublishedAt: string | null;
    lastPublishedAt: string | null;
    publication: MixtapeConfirmation | null;
    publishedSnapshot: MixtapeContent | null;
  };
  history: MixtapeHistory[];
  boardOrder: number;
  createdAt: string;
  updatedAt: string;
  revision: number;
}
export interface MixtapeSettings {
  cadenceMinimum: number;
  cadenceMaximum: number;
  revision: number;
}
export const defaultMixtapeSettings = (): MixtapeSettings => ({
  cadenceMinimum: 1,
  cadenceMaximum: 2,
  revision: 1,
});
export const canReadMixtapes = (
  person: Pick<Person, "type" | "active"> | null | undefined,
) => !!person && person.type === "Employee" && person.active !== false;
export const canManageMixtapeSettings = (person: Person) =>
  canReadMixtapes(person) && ["Partner", "Operations"].includes(person.role);
export const validMixtapeUrl = (value: string | null) => {
  try {
    return !!value && ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
export function mixtapeMissingRequirements(r: MixtapeRelease): string[] {
  const missing: string[] = [];
  if (r.lifecycle !== "Active") missing.push("Resume this contribution");
  if (!r.invitation.acceptedDate || r.invitation.replyStatus !== "Accepted")
    missing.push("Record acceptance");
  if (
    r.playlist.status !== "Received" ||
    !r.playlist.receivedDate ||
    !(validMixtapeUrl(r.playlist.url) || r.playlist.trackList.trim())
  )
    missing.push("Receive a playlist link or track list");
  if (
    r.mixing.status !== "MP3 received" ||
    !validMixtapeUrl(r.mixing.url) ||
    !r.mixing.receivedDate ||
    !r.mixing.finishedConfirmed
  )
    missing.push("Receive and confirm the finished MP3");
  if (r.mixing.playlistVersion !== r.playlist.version)
    missing.push("Confirm the MP3 matches the current playlist version");
  if (
    r.artwork.status !== "Received" ||
    !validMixtapeUrl(r.artwork.url) ||
    !r.artwork.receivedDate
  )
    missing.push("Receive artwork");
  if (!r.title.trim()) missing.push("Set the public title");
  if (!r.attribution.trim()) missing.push("Set contributor attribution");
  if (!r.artworkCredit.trim() && !r.artworkCreditNotApplicable)
    missing.push("Set artwork credit or mark it not applicable");
  if (r.blocker.trim()) missing.push("Resolve the blocker");
  return missing;
}
export const mixtapeIsReady = (r: MixtapeRelease) =>
  !!r.readyConfirmation?.confirmed &&
  r.readyConfirmation.contentRevision === r.contentRevision &&
  !mixtapeMissingRequirements(r).length;
export const mixtapeStagingChecked = (r: MixtapeRelease) =>
  !!r.website.staging?.confirmed &&
  r.website.staging.contentRevision === r.contentRevision;
export function mixtapeStage(r: MixtapeRelease): MixtapeStage {
  if (r.website.currentlyLive) return "Live";
  if (r.website.staging?.contentRevision === r.contentRevision)
    return "On staging";
  if (mixtapeIsReady(r)) return "Ready to publish";
  if (r.invitation.acceptedDate && r.invitation.replyStatus === "Accepted")
    return r.productionStartedAt ||
      r.playlist.status !== "Not requested" ||
      r.mixing.status !== "Not sent" ||
      r.artwork.status !== "Not requested"
      ? "In production"
      : "Accepted";
  return r.invitation.sentDate ? "Invited" : "To invite";
}
export function mixtapeAttention(r: MixtapeRelease, today: string): string[] {
  if (r.lifecycle !== "Active") return [];
  const flags: string[] = [];
  if (r.invitation.followUpDate && r.invitation.followUpDate < today)
    flags.push("Follow-up overdue");
  if (r.nextActionDate && r.nextActionDate < today)
    flags.push("Next action overdue");
  if (
    r.mixing.targetDate &&
    r.mixing.targetDate < today &&
    r.mixing.status !== "MP3 received"
  )
    flags.push("Mixer target missed");
  if (
    r.artwork.targetDate &&
    r.artwork.targetDate < today &&
    r.artwork.status !== "Received"
  )
    flags.push("Artwork target missed");
  if (r.blocker.trim()) flags.push(r.blocker);
  if (
    r.mixing.status === "MP3 received" &&
    r.mixing.playlistVersion !== r.playlist.version
  )
    flags.push("MP3 needs playlist confirmation");
  if (r.mixing.status === "MP3 received" && r.artwork.status !== "Received")
    flags.push("MP3 received · artwork missing");
  if (r.readyConfirmation && !mixtapeIsReady(r))
    flags.push("Ready check needs renewal");
  if (r.website.staging && !mixtapeStagingChecked(r))
    flags.push("Staging needs recheck");
  if (mixtapeIsReady(r) && !r.website.currentlyLive && !r.plannedReleaseDate)
    flags.push("Ready without a date");
  if (r.plannedReleaseDate && !r.website.currentlyLive && !mixtapeIsReady(r))
    flags.push("At risk");
  if (
    r.plannedReleaseDate &&
    r.plannedReleaseDate < today &&
    !r.website.currentlyLive
  )
    flags.push("Release date passed · not live");
  if (
    r.website.currentlyLive &&
    r.website.publication?.contentRevision !== r.contentRevision
  )
    flags.push("Unpublished changes");
  return flags;
}
export function mixtapeNextAction(r: MixtapeRelease): string {
  if (r.nextAction.trim()) return r.nextAction;
  const stage = mixtapeStage(r);
  if (stage === "To invite") return "Record invitation sent";
  if (stage === "Invited") return "Follow up with contributor";
  if (stage === "Accepted") return "Request playlist or artwork";
  if (stage === "Live")
    return r.website.publication?.contentRevision !== r.contentRevision
      ? "Check and publish updated content"
      : "Open live release";
  if (stage === "On staging")
    return !mixtapeStagingChecked(r)
      ? "Check staging"
      : !mixtapeIsReady(r)
        ? "Complete ready check"
        : !r.plannedReleaseDate
          ? "Choose a release date"
          : "Record publication";
  if (stage === "Ready to publish")
    return r.plannedReleaseDate ? "Prepare the site" : "Choose a release date";
  if (r.playlist.status !== "Received") return "Collect playlist";
  if (r.mixing.status === "Not sent") return "Send playlist to mixer";
  if (r.mixing.status !== "MP3 received") return "Awaiting MP3";
  if (r.mixing.playlistVersion !== r.playlist.version)
    return "Confirm MP3 playlist version";
  if (r.artwork.status !== "Received") return "Waiting for artwork";
  return "Complete ready check";
}
export const mixtapeCanMove = (r: MixtapeRelease, to: MixtapeStage) =>
  r.lifecycle === "Active" &&
  (mixtapeStage(r) === to ||
    (to === "Invited" &&
      !r.invitation.sentDate &&
      !r.invitation.acceptedDate) ||
    (to === "Accepted" && !r.invitation.acceptedDate) ||
    (to === "In production" &&
      !!r.invitation.acceptedDate &&
      !r.productionStartedAt) ||
    (to === "Ready to publish" && !r.website.currentlyLive) ||
    (to === "On staging" &&
      !!r.invitation.acceptedDate &&
      !r.website.currentlyLive) ||
    (to === "Live" && !!r.invitation.acceptedDate));
export const sortMixtapes = (rows: MixtapeRelease[]) =>
  [...rows].sort(
    (a, b) =>
      a.boardOrder - b.boardOrder ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
export const mixtapeContent = (r: MixtapeRelease): MixtapeContent =>
  structuredClone({
    title: r.title,
    attribution: r.attribution,
    artworkCredit: r.artworkCredit,
    artworkCreditNotApplicable: r.artworkCreditNotApplicable,
    playlist: r.playlist,
    mixing: r.mixing,
    artwork: r.artwork,
  });
export function mixtapeLocalDate(at: string, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}
export function mixtapeAddDays(day: string, count: number) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}
export function mixtapeWeek(day: string) {
  const d = new Date(day + "T12:00:00Z");
  return mixtapeAddDays(day, -((d.getUTCDay() + 6) % 7));
}
export function mixtapeSchedule(
  rows: MixtapeRelease[],
  today: string,
  timezone: string,
  settings = defaultMixtapeSettings(),
) {
  const active = rows.filter((r) => r.lifecycle === "Active");
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const start = mixtapeAddDays(mixtapeWeek(today), i * 7),
      end = mixtapeAddDays(start, 6);
    const published = rows.filter(
      (r) =>
        r.website.firstPublishedAt &&
        mixtapeWeek(mixtapeLocalDate(r.website.firstPublishedAt, timezone)) ===
          start,
    );
    const scheduled = active.filter(
      (r) =>
        !r.website.firstPublishedAt &&
        r.plannedReleaseDate &&
        mixtapeWeek(r.plannedReleaseDate) === start,
    );
    const total = published.length + scheduled.length;
    return {
      start,
      end,
      published,
      scheduled,
      total,
      gap: total < settings.cadenceMinimum,
      aboveTarget: total > settings.cadenceMaximum,
    };
  });
  return {
    weeks,
    readyWithoutDate: active.filter(
      (r) =>
        !r.website.currentlyLive && mixtapeIsReady(r) && !r.plannedReleaseDate,
    ),
    overdue: active.filter(
      (r) =>
        !r.website.currentlyLive &&
        r.plannedReleaseDate &&
        r.plannedReleaseDate < today,
    ),
  };
}
export function mixtapeScheduleWarnings(
  rows: MixtapeRelease[],
  r: MixtapeRelease,
  date: string,
  timezone: string,
  settings = defaultMixtapeSettings(),
) {
  const peers = rows.filter(
    (x) =>
      x.id !== r.id &&
      (x.website.firstPublishedAt
        ? mixtapeWeek(
            mixtapeLocalDate(x.website.firstPublishedAt, timezone),
          ) === mixtapeWeek(date)
        : x.lifecycle === "Active" &&
          !!x.plannedReleaseDate &&
          mixtapeWeek(x.plannedReleaseDate) === mixtapeWeek(date)),
  );
  return [
    ...(peers.length + 1 > settings.cadenceMaximum
      ? ["This week exceeds the cadence target"]
      : []),
    ...(peers.some(
      (x) =>
        (x.website.firstPublishedAt
          ? mixtapeLocalDate(x.website.firstPublishedAt, timezone)
          : x.plannedReleaseDate) === date,
    )
      ? ["Another release is on this date"]
      : []),
  ];
}
