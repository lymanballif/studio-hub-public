import {
  mixtapeIsReady,
  mixtapeMissingRequirements,
  mixtapeStagingChecked,
  type MixtapeRelease,
} from "./mixtapes.js";
import type { OfficeHoursEpisode, OfficeHoursGuest } from "./office-hours.js";
import type { GovernmentBid } from "./government-bids.js";

type Result<T> =
  | { ok: true; next: T }
  | { ok: false; message: string; status?: number };
const error = (message: string, status?: number): Result<never> => ({
  ok: false,
  message,
  status,
});

/** Editorial stages are editable classifications, not a forced forward-only pipeline. */
export function guestTransition(
  guest: Pick<OfficeHoursGuest, "stage" | "invitedOn" | "confirmedOn">,
  today?: string,
): Result<OfficeHoursGuest["stage"]> {
  if (
    today &&
    [guest.invitedOn, guest.confirmedOn].some((date) => date && date > today)
  )
    return error("Invitation and confirmation dates must be today or earlier");
  if (guest.stage === "Invited" && !guest.invitedOn)
    return error("Record when the invitation was sent");
  if (["Confirmed", "Appeared"].includes(guest.stage) && !guest.confirmedOn)
    return error("Record when the guest confirmed");
  if (
    guest.invitedOn &&
    guest.confirmedOn &&
    guest.confirmedOn < guest.invitedOn
  )
    return error("Confirmation cannot precede the invitation");
  return { ok: true, next: guest.stage };
}

export function episodeTransition(
  episode: Pick<OfficeHoursEpisode, "status" | "startsAt">,
  now?: Date,
): Result<OfficeHoursEpisode["status"]> {
  if (
    now &&
    episode.status === "Aired" &&
    episode.startsAt &&
    Date.parse(episode.startsAt) > now.getTime()
  )
    return error("A future episode cannot be marked as aired");
  if (["Scheduled", "Aired"].includes(episode.status) && !episode.startsAt)
    return error("A scheduled or aired episode needs a date and time");
  return { ok: true, next: episode.status };
}

/** Stage and lifecycle remain independent, and historical corrections are allowed. */
export function bidTransition(
  bid: Pick<
    GovernmentBid,
    | "stage"
    | "lifecycle"
    | "submittedDate"
    | "submissionEvidence"
    | "awardDate"
    | "awardEvidence"
  >,
  event: "save" | "move",
): Result<{
  stage: GovernmentBid["stage"];
  lifecycle: GovernmentBid["lifecycle"];
}> {
  if (
    bid.stage === "Submitted" &&
    (!bid.submittedDate || !bid.submissionEvidence)
  )
    return error(
      "Record the submission date and confirmation before marking this bid Submitted",
    );
  if (bid.stage === "Awarded" && (!bid.awardDate || !bid.awardEvidence))
    return error(
      "Record the award date and evidence before marking this bid Awarded",
    );
  if (bid.stage === "Awarded" && bid.lifecycle !== "Open")
    return error(
      "An awarded bid cannot also be marked no-go, lost, or withdrawn",
    );
  if (event === "move" && bid.lifecycle !== "Open")
    return error("Reopen a closed bid before moving it", 409);
  return { ok: true, next: { stage: bid.stage, lifecycle: bid.lifecycle } };
}

export type MixtapeEvent =
  | { type: "require-active" }
  | { type: "record-invitation" }
  | { type: "accept-invitation" }
  | { type: "record-reply"; replyStatus: "Replied" | "Declined" }
  | { type: "clear-acceptance" }
  | { type: "start-production" }
  | { type: "confirm-ready"; confirmed: boolean }
  | { type: "withdraw-ready"; reason: string }
  | { type: "schedule"; date: string | null }
  | { type: "stage-site" }
  | { type: "check-staging" }
  | { type: "publish"; publishedAt: string; now: Date }
  | { type: "remove-site" }
  | { type: "set-lifecycle"; lifecycle: MixtapeRelease["lifecycle"] };

/** Guards correspond to events, not board-column moves: stage is derived from
 * invitation, asset versions, readiness and website evidence. */
export function mixtapeTransition(
  r: MixtapeRelease,
  event: MixtapeEvent,
): Result<{
  lifecycle: MixtapeRelease["lifecycle"];
  currentlyLive: boolean;
  replyStatus: MixtapeRelease["invitation"]["replyStatus"];
  invalidateReady: boolean;
}> {
  const next = {
    lifecycle: r.lifecycle,
    currentlyLive: r.website.currentlyLive,
    replyStatus: r.invitation.replyStatus,
    invalidateReady: false,
  };
  if (event.type === "require-active" && r.lifecycle !== "Active")
    return error("Resume this contribution before changing its workflow", 409);
  if (event.type === "record-invitation" && r.invitation.sentDate)
    return error(
      "Invitation already recorded. Use a follow-up or explicit correction",
      409,
    );
  if (event.type === "accept-invitation") next.replyStatus = "Accepted";
  if (event.type === "record-reply") {
    next.replyStatus =
      event.replyStatus === "Replied" && r.invitation.acceptedDate
        ? "Accepted"
        : event.replyStatus;
    if (event.replyStatus === "Declined") {
      next.lifecycle = "Declined";
      next.invalidateReady = true;
    }
  }
  if (
    event.type === "clear-acceptance" &&
    (r.website.currentlyLive || r.website.staging)
  )
    return error(
      "Remove or correct website evidence before reversing acceptance",
    );
  if (event.type === "start-production" && !r.invitation.acceptedDate)
    return error("Record acceptance before starting production");
  if (event.type === "confirm-ready") {
    const missing = mixtapeMissingRequirements(r);
    if (missing.length) return error("Not ready: " + missing.join("; "));
    if (!event.confirmed)
      return error("Explicitly complete the final ready check");
  }
  if (event.type === "withdraw-ready" && !event.reason.trim())
    return error("Give a reason for withdrawing readiness");
  if (
    event.type === "schedule" &&
    !r.plannedReleaseDate &&
    event.date &&
    !mixtapeIsReady(r)
  )
    return error(
      "Complete the current ready check before assigning the first release date",
    );
  if (event.type === "stage-site" && !r.invitation.acceptedDate)
    return error("Record acceptance before staging");
  if (
    event.type === "check-staging" &&
    (!r.website.stagingUrl ||
      r.website.staging?.contentRevision !== r.contentRevision)
  )
    return error("Record the current content on staging before checking it");
  if (event.type === "publish") {
    if (!mixtapeIsReady(r))
      return error(
        "Publication requires a current final ready check: " +
          mixtapeMissingRequirements(r).join("; "),
      );
    if (!mixtapeStagingChecked(r))
      return error("Publication requires a current staging check");
    if (!r.plannedReleaseDate)
      return error(
        "Choose a planned release date before recording publication",
      );
    if (Date.parse(event.publishedAt) > event.now.getTime())
      return error("Actual publication cannot be in the future");
    if (
      r.website.firstPublishedAt &&
      Date.parse(event.publishedAt) < Date.parse(r.website.lastPublishedAt!)
    )
      return error("A publication update cannot predate the last publication");
    next.currentlyLive = true;
  }
  if (event.type === "remove-site") {
    if (!r.website.currentlyLive)
      return error("This page is not currently recorded live");
    next.currentlyLive = false;
  }
  if (event.type === "set-lifecycle") {
    if (event.lifecycle === r.lifecycle)
      return error("Choose a different lifecycle");
    next.lifecycle = event.lifecycle;
  }
  return { ok: true, next };
}

export function mixtapeAssetTransition(
  r: MixtapeRelease,
  asset: "playlist" | "mixing" | "artwork",
  patch: Record<string, unknown>,
  recordNewVersion: boolean,
  confirmCurrentPlaylist: boolean,
): Result<{
  newVersion: boolean;
  playlistVersion: number | null;
  invalidateReady: boolean;
}> {
  const current = r[asset];
  const newVersion =
    recordNewVersion ||
    (Object.hasOwn(patch, "url") && patch.url !== current.url) ||
    (asset === "playlist" &&
      Object.hasOwn(patch, "trackList") &&
      patch.trackList !== r.playlist.trackList);
  let playlistVersion = r.mixing.playlistVersion;
  if (asset === "mixing") {
    if (patch.status === "Queued with mixer" || patch.status === "Mixing") {
      if (r.playlist.status !== "Received")
        return error("Receive the playlist before handing it to the mixer");
      playlistVersion ??= r.playlist.version;
    }
    if (confirmCurrentPlaylist) {
      if (r.playlist.status !== "Received")
        return error("Receive the current playlist first");
      playlistVersion = r.playlist.version;
    }
  }
  const status =
    typeof patch.status === "string" ? patch.status : current.status;
  return {
    ok: true,
    next: {
      newVersion,
      playlistVersion,
      invalidateReady: [
        "Changes needed",
        "Changes requested",
        "Requested",
        "In progress",
        "Not requested",
        "Not sent",
        "Queued with mixer",
        "Mixing",
      ].includes(status),
    },
  };
}
