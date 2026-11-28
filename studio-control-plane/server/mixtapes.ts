import { randomUUID } from "node:crypto";
import type { Person, StudioState } from "../shared/types.js";
import {
  canManageMixtapeSettings,
  canReadMixtapes,
  defaultMixtapeSettings,
  mixtapeContent,
  mixtapeStage,
  sortMixtapes,
  type MixtapeHistory,
  type MixtapeRelease,
} from "../shared/mixtapes.js";
import {
  mixtapeSchemas,
  mixtapeReleaseSchema,
  validateMixtapeReferences,
} from "./mixtape-schemas.js";
import { friendlyMessage } from "./validation-messages.js";
import {
  mixtapeAssetTransition,
  mixtapeTransition,
  type MixtapeEvent,
} from "../shared/editorial-state-machine.js";
type Fail = (message: string, status?: number) => never;
const handlesAction = (action: string) =>
  action.startsWith("mixtape.") || action === "mixtape-contributor.update";
export function authorizeMixtapeReplay(
  s: StudioState,
  actor: Person,
  action: string,
  p: Record<string, unknown>,
  fail: Fail,
) {
  if (!handlesAction(action)) return false;
  if (!canReadMixtapes(actor))
    fail("March 2004 requires an active internal teammate", 403);
  if (action === "mixtape.settings.update") {
    if (!canManageMixtapeSettings(actor))
      fail("Only Partner or Operations can change cadence", 403);
  } else if (action === "mixtape-contributor.update") {
    if (!s.mixtapeContributors?.some((c) => c.id === p.id))
      fail("Contributor not found", 404);
  } else if (
    action !== "mixtape.create" &&
    !s.mixtapeReleases?.some((r) => r.id === p.id)
  )
    fail("Mixtape not found", 404);
  return true;
}
export function applyMixtapeAction(
  s: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (!handlesAction(action)) return null;
  authorizeMixtapeReplay(
    s,
    actor,
    action,
    (raw as Record<string, unknown>) ?? {},
    fail,
  );
  const schema = mixtapeSchemas[action as keyof typeof mixtapeSchemas];
  if (!schema) fail("Unknown mixtape action", 400);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) fail(friendlyMessage(parsed.error.issues));
  const p = parsed.data as Record<string, any>;
  const at = now.toISOString(),
    releases = s.mixtapeReleases ?? [],
    contributors = s.mixtapeContributors ?? [];
  const response = (id: string) => ({
    result: { id },
    projectId: null,
    text: "March 2004 editorial record saved",
    audience: "studio" as const,
  });
  const assign = (id: string | null) => {
    if (
      id &&
      !s.people.some((member) => member.id === id && canReadMixtapes(member))
    )
      fail("Choose an active internal teammate");
  };
  if (action === "mixtape.settings.update") {
    const settings = s.mixtapeSettings ?? defaultMixtapeSettings();
    if (settings.revision !== p.expectedSettingsRevision)
      fail(
        "Cadence changed while you were editing. Reconcile the latest settings.",
        409,
      );
    s.mixtapeSettings = {
      cadenceMinimum: p.cadenceMinimum,
      cadenceMaximum: p.cadenceMaximum,
      revision: settings.revision + 1,
    };
    s.schemaVersion = Math.max(s.schemaVersion ?? 1, 8);
    return response("mixtape-settings");
  }
  if (action === "mixtape-contributor.update") {
    const previous = contributors.find((c) => c.id === p.id)!;
    if (previous.revision !== p.expectedContributorRevision)
      fail(
        "Contributor changed while you were editing. Reconcile the latest contact.",
        409,
      );
    const { id: _, expectedContributorRevision: __, ...patch } = p;
    if (!Object.keys(patch).length) fail("Provide a contact field to update");
    s.mixtapeContributors = contributors.map((c) =>
      c.id === previous.id
        ? {
            ...previous,
            ...patch,
            revision: previous.revision + 1,
            updatedAt: at,
          }
        : c,
    );
    s.schemaVersion = Math.max(s.schemaVersion ?? 1, 8);
    return response(previous.id);
  }
  const previous =
    action === "mixtape.create" ? null : releases.find((r) => r.id === p.id)!;
  if (previous && previous.revision !== p.expectedMixtapeRevision)
    fail(
      "This mixtape changed while you were editing. Your draft is retained; reload and reconcile the saved record.",
      409,
    );
  let r: MixtapeRelease;
  let newContact: StudioState["mixtapeContributors"];
  if (!previous) {
    if (releases.length >= 5000)
      fail("The series has reached 5,000 contributions");
    let c = p.contributorId
      ? contributors.find((c) => c.id === p.contributorId)
      : undefined;
    if (p.contributorId && !c) fail("Contributor not found", 404);
    if (p.contributor) {
      const contact = p.contributor;
      const matching = contributors.find(
        (c) =>
          (contact.email && c.email === contact.email) ||
          (contact.handles &&
            c.handles.toLowerCase() === contact.handles.toLowerCase()),
      );
      if (matching && !p.allowRepeat)
        fail(
          `Matching contact: ${matching.displayName}. Open an existing contribution or explicitly allow a repeat.`,
          409,
        );
      c = {
        ...contact,
        id: randomUUID(),
        createdAt: at,
        updatedAt: at,
        revision: 1,
      };
      newContact = [...contributors, c!];
    }
    if (!c) fail("Choose a contributor");
    if (
      !p.allowRepeat &&
      releases.some(
        (r) =>
          r.contributorId === c!.id &&
          r.lifecycle === "Active" &&
          !r.website.currentlyLive,
      )
    )
      fail(
        "This contributor already has an unfinished contribution. Open existing or explicitly allow a repeat.",
        409,
      );
    const ownerId = p.ownerId === undefined ? actor.id : p.ownerId;
    assign(ownerId);
    r = {
      id: randomUUID(),
      contributorId: c.id,
      ownerId,
      releaseNumber: null,
      title: "",
      attribution: "",
      artworkCredit: "",
      artworkCreditNotApplicable: false,
      lifecycle: "Active",
      invitation: {
        sentDate: null,
        channel: null,
        destination: null,
        sentBy: null,
        threadUrl: null,
        replyStatus: "Unknown",
        replyDate: null,
        acceptedDate: null,
        followUpDate: null,
      },
      productionStartedAt: null,
      playlist: {
        status: "Not requested",
        url: null,
        trackList: "",
        requestedDate: null,
        receivedDate: null,
        notes: "",
        version: 1,
      },
      mixing: {
        status: "Not sent",
        mixerName: "",
        mixerContact: "",
        mixerUrl: null,
        playlistVersion: null,
        handoffDate: null,
        targetDate: null,
        url: null,
        receivedDate: null,
        notes: "",
        version: 1,
        finishedConfirmed: false,
      },
      artwork: {
        status: "Not requested",
        url: null,
        requestedDate: null,
        targetDate: null,
        receivedDate: null,
        notes: "",
        version: 1,
      },
      nextAction: "",
      nextActionDate: null,
      blocker: "",
      notes: p.note ?? "",
      plannedReleaseDate: null,
      contentRevision: 1,
      readyConfirmation: null,
      website: {
        draftUrl: null,
        draftDate: null,
        stagingUrl: null,
        stagedDate: null,
        staging: null,
        publicUrl: null,
        currentlyLive: false,
        firstPublishedAt: null,
        lastPublishedAt: null,
        publication: null,
        publishedSnapshot: null,
      },
      history: [],
      boardOrder: Math.max(0, ...releases.map((r) => r.boardOrder)) + 1,
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
  } else r = structuredClone(previous);
  const event = (
    kind: string,
    note = "",
    fields: Partial<MixtapeHistory> = {},
  ) =>
    r.history.push({
      id: randomUUID(),
      kind,
      at,
      actorId: actor.id,
      note,
      date: null,
      channel: null,
      destination: null,
      url: null,
      previousDate: null,
      newDate: null,
      contentRevision: r.contentRevision,
      snapshot: mixtapeContent(r),
      ...fields,
    });
  const advance = (event: MixtapeEvent) => {
    const transition = mixtapeTransition(r, event);
    if (!transition.ok) return fail(transition.message, transition.status);
    return transition.next;
  };
  const active = () => {
    advance({ type: "require-active" });
  };
  const invalidate = () => {
    if (r.readyConfirmation) r.readyConfirmation.confirmed = false;
  };
  let contentChanged = false;
  const orderPatch = new Map<string, number>();
  if (action === "mixtape.create") event("Created", p.note ?? "");
  if (action === "mixtape.update") {
    const { id: _, expectedMixtapeRevision: __, ...patch } = p;
    if (!Object.keys(patch).length) fail("Provide a release field to update");
    if (Object.hasOwn(patch, "ownerId") && patch.ownerId !== r.ownerId)
      assign(patch.ownerId);
    contentChanged = [
      "title",
      "attribution",
      "artworkCredit",
      "artworkCreditNotApplicable",
    ].some(
      (k) =>
        Object.hasOwn(patch, k) && patch[k] !== r[k as keyof MixtapeRelease],
    );
    Object.assign(r, patch);
    if (r.blocker.trim()) invalidate();
  }
  if (action === "mixtape.contact.record") {
    active();
    const i = r.invitation;
    if (p.kind === "invitation") {
      advance({ type: "record-invitation" });
      i.sentDate = p.date;
      i.channel = p.channel;
      i.destination = p.destination;
      i.sentBy = actor.id;
      i.threadUrl = p.threadUrl;
      i.followUpDate = p.followUpDate;
    } else if (p.kind === "acceptance") {
      i.replyStatus = advance({ type: "accept-invitation" }).replyStatus;
      i.replyDate = p.date;
      i.acceptedDate = p.date;
      i.followUpDate = null;
    } else if (p.kind === "reply") {
      const transition = advance({
        type: "record-reply",
        replyStatus: p.replyStatus,
      });
      i.replyDate = p.date;
      i.replyStatus = transition.replyStatus;
      r.lifecycle = transition.lifecycle;
      if (transition.invalidateReady) invalidate();
    } else if (p.kind === "follow-up") {
      i.followUpDate = p.nextFollowUpDate;
    } else {
      if (p.clear === "acceptance") advance({ type: "clear-acceptance" });
      if (p.clear === "acceptance") {
        i.acceptedDate = null;
        i.replyStatus = "Unknown";
        i.replyDate = null;
        invalidate();
      } else {
        i.sentDate = null;
        i.sentBy = null;
        i.channel = null;
        i.destination = null;
        i.threadUrl = null;
      }
    }
    event(p.kind, p.reason ?? p.note, {
      date: p.date,
      channel: p.channel ?? null,
      destination: p.destination ?? null,
      url: p.threadUrl,
      previousDate: previous?.invitation.followUpDate ?? null,
      newDate: i.followUpDate,
    });
  }
  if (action === "mixtape.production.update") {
    active();
    if (!p.start && !p.playlist && !p.mixing && !p.artwork)
      fail("Choose production start or an asset to update");
    if (p.start) {
      advance({ type: "start-production" });
      r.productionStartedAt ??= at;
    }
    for (const asset of ["playlist", "mixing", "artwork"] as const) {
      if (!p[asset]) continue;
      const { recordNewVersion, confirmCurrentPlaylist, ...patch } = p[asset];
      const transition = mixtapeAssetTransition(
        r,
        asset,
        patch,
        recordNewVersion === true,
        confirmCurrentPlaylist === true,
      );
      if (!transition.ok) return fail(transition.message, transition.status);
      Object.assign(r[asset], patch);
      if (transition.next.newVersion) {
        r[asset].version++;
        contentChanged = true;
      }
      if (asset === "mixing") {
        r.mixing.playlistVersion = transition.next.playlistVersion;
        if (confirmCurrentPlaylist) contentChanged = true;
      }
      if (transition.next.invalidateReady) invalidate();
    }
  }
  if (contentChanged) {
    r.contentRevision++;
    invalidate();
  }
  if (action === "mixtape.update") event("Metadata updated");
  if (action === "mixtape.production.update")
    event("Production updated", p.note);
  if (action === "mixtape.ready.set") {
    active();
    if (p.ready) {
      advance({ type: "confirm-ready", confirmed: p.confirmed === true });
      r.readyConfirmation = {
        contentRevision: r.contentRevision,
        at,
        actorId: actor.id,
        confirmed: true,
      };
    } else {
      advance({ type: "withdraw-ready", reason: p.reason });
      invalidate();
    }
    event(p.ready ? "Ready confirmed" : "Ready withdrawn", p.reason);
  }
  if (action === "mixtape.schedule.set") {
    active();
    advance({ type: "schedule", date: p.date });
    const old = r.plannedReleaseDate;
    r.plannedReleaseDate = p.date;
    event("Schedule changed", p.reason, { previousDate: old, newDate: p.date });
  }
  if (action === "mixtape.site.record") {
    active();
    const w = r.website;
    if (p.kind === "draft") {
      w.draftUrl = p.url;
      w.draftDate = p.date;
    }
    if (p.kind === "staging") {
      advance({ type: "stage-site" });
      w.stagingUrl = p.url;
      w.stagedDate = p.date;
      w.staging = {
        contentRevision: r.contentRevision,
        at,
        actorId: actor.id,
        confirmed: p.checked,
      };
    }
    if (p.kind === "staging-check") {
      advance({ type: "check-staging" });
      w.staging = {
        contentRevision: r.contentRevision,
        at,
        actorId: actor.id,
        confirmed: true,
      };
    }
    if (p.kind === "publication") {
      const transition = advance({
        type: "publish",
        publishedAt: p.publishedAt,
        now,
      });
      w.publicUrl = p.url;
      w.currentlyLive = transition.currentlyLive;
      w.firstPublishedAt ??= p.publishedAt;
      w.lastPublishedAt = p.publishedAt;
      w.publication = {
        contentRevision: r.contentRevision,
        at: p.publishedAt,
        actorId: actor.id,
        confirmed: true,
      };
      w.publishedSnapshot = mixtapeContent(r);
    }
    if (p.kind === "removal")
      w.currentlyLive = advance({ type: "remove-site" }).currentlyLive;
    const recordedUrl =
      p.url ??
      (p.kind === "removal"
        ? w.publicUrl
        : p.kind === "correction" && p.clear === "draft"
          ? w.draftUrl
          : w.stagingUrl);
    if (p.kind === "correction") {
      if (p.clear === "staging") {
        w.staging = null;
        w.stagingUrl = null;
        w.stagedDate = null;
      } else {
        w.draftUrl = null;
        w.draftDate = null;
      }
    }
    event("Website " + p.kind, p.reason ?? p.note, {
      date: p.date ?? null,
      url: recordedUrl,
    });
  }
  if (action === "mixtape.lifecycle.set") {
    r.lifecycle = advance({
      type: "set-lifecycle",
      lifecycle: p.lifecycle,
    }).lifecycle;
    event("Lifecycle " + p.lifecycle, p.reason);
  }
  if (action === "mixtape.reorder") {
    active();
    const stage = mixtapeStage(r);
    if (stage !== p.stage)
      fail("The destination column changed. Refresh before reordering.", 409);
    if (p.beforeId && p.afterId) fail("Choose only one board anchor");
    const peers = sortMixtapes(
      releases.filter(
        (x) =>
          x.id !== r.id &&
          x.lifecycle === "Active" &&
          mixtapeStage(x) === stage,
      ),
    );
    const anchorId = p.beforeId ?? p.afterId;
    const anchor = anchorId ? peers.find((x) => x.id === anchorId) : null;
    if (anchorId && !anchor)
      fail(
        "The board anchor is unavailable or changed column. Refresh before reordering.",
        409,
      );
    const index = anchor
      ? peers.indexOf(anchor) + (p.afterId ? 1 : 0)
      : peers.length;
    const lower =
        peers[index - 1]?.boardOrder ?? (peers[index]?.boardOrder ?? 0) - 2,
      upper = peers[index]?.boardOrder ?? lower + 2;
    r.boardOrder = (lower + upper) / 2;
    if (!(r.boardOrder > lower && r.boardOrder < upper)) {
      const ordered = [...peers];
      ordered.splice(index, 0, r);
      ordered.forEach((item, i) => orderPatch.set(item.id, i + 1));
      r.boardOrder = index + 1;
    }
    event("Board reordered");
  }
  if (previous) {
    r.revision++;
    r.updatedAt = at;
  }
  const candidate = mixtapeReleaseSchema.parse(r) as MixtapeRelease;
  const orderedReleases = releases.map((x) =>
    orderPatch.has(x.id) && x.id !== r.id
      ? {
          ...x,
          boardOrder: orderPatch.get(x.id)!,
          revision: x.revision + 1,
          updatedAt: at,
        }
      : x,
  );
  const nextState = {
    ...s,
    mixtapeContributors: newContact ?? contributors,
    mixtapeReleases: previous
      ? orderedReleases.map((x) => (x.id === r.id ? candidate : x))
      : [...releases, candidate],
  };
  validateMixtapeReferences(candidate, nextState, fail);
  s.mixtapeContributors = nextState.mixtapeContributors;
  s.mixtapeReleases = nextState.mixtapeReleases;
  s.mixtapeSettings ??= defaultMixtapeSettings();
  s.schemaVersion = Math.max(s.schemaVersion ?? 1, 8);
  return response(r.id);
}
