import { createHash, createHmac, randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import { PRESENCE_TEST_TEAMMATE_ID } from "../shared/presence.js";
import type {
  PresenceAction,
  PresenceActionResponse,
  PresenceConfig,
  PresenceIceServer,
  PresenceMedia,
  PresenceNudgeEvent,
  PresenceRoom,
  PresenceSession,
  PresenceSnapshot,
  PresenceSignalEvent,
} from "../shared/presence.js";
import type {
  StudioChangeOwner,
  AuthorizedStudioSnapshot,
} from "./studio-change.js";
import { DomainError, domainErrorBody } from "./domain.js";
import { personAvatarUrl, personDisplayName } from "./team-profiles.js";

const HEARTBEAT_MS = 25_000,
  TTL_MS = 75_000,
  INVITE_MS = 45_000;
const RECONNECT_MS = 15_000,
  NUDGE_MS = 30_000;
const SIGNAL_MS = 30_000,
  MAX_SIGNALS = 128,
  MAX_SIGNAL_BYTES = 256 * 1024;
const TEST_INVITE_DELAY_MS = 5000;
const MAX_ROOM = 4,
  MAX_SESSIONS = 128,
  MAX_PERSON_SESSIONS = 4;
const id = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/);
const personId = z.string().min(1).max(200);
const media = z
  .object({ microphone: z.boolean(), camera: z.boolean(), screen: z.boolean() })
  .strict();
const position = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
  .strict()
  .nullable();
const candidate = z
  .object({
    candidate: z.string().max(4096).optional(),
    sdpMid: z.string().max(100).nullable().optional(),
    sdpMLineIndex: z.number().int().min(0).max(32).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  })
  .strict()
  .nullable();
const signalGeneration = z.number().int().min(0).max(1_000_000).optional();
const signal = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("offer"),
      sdp: z.string().min(1).max(65_536),
      generation: signalGeneration,
    })
    .strict(),
  z
    .object({
      type: z.literal("answer"),
      sdp: z.string().min(1).max(65_536),
      generation: signalGeneration,
    })
    .strict(),
  z
    .object({ type: z.literal("ice"), candidate, generation: signalGeneration })
    .strict(),
  z
    .object({
      type: z.literal("reset"),
      generation: signalGeneration,
      retry: z.boolean().optional(),
    })
    .strict(),
]);
const actionSchema = z.discriminatedUnion("action", [
  z
    .object({
      sessionId: id,
      action: z.literal("heartbeat"),
      active: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("update"),
      availability: z.enum(["available", "open", "away", "focus"]).optional(),
      status: z.string().trim().max(80).optional(),
      emoji: z.string().trim().max(24).optional(),
      active: z.boolean().optional(),
      media: media.optional(),
      present: z.boolean().optional(),
      position: position.optional(),
    })
    .strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("nudge"),
      targetPersonId: personId,
    })
    .strict(),
  z.object({ sessionId: id, action: z.literal("testInvite") }).strict(),
  z.object({ sessionId: id, action: z.literal("cancelTestInvite") }).strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("invite"),
      targetPersonIds: z
        .array(personId)
        .min(1)
        .max(MAX_ROOM - 1),
      roomId: id.optional(),
    })
    .strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("accept"),
      roomId: id,
      automatic: z.boolean().optional(),
      invitationId: id.optional(),
    })
    .strict(),
  z.object({ sessionId: id, action: z.literal("join"), roomId: id }).strict(),
  z
    .object({ sessionId: id, action: z.literal("decline"), roomId: id })
    .strict(),
  z.object({ sessionId: id, action: z.literal("leave"), roomId: id }).strict(),
  z.object({ sessionId: id, action: z.literal("disconnect") }).strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("signal"),
      roomId: id,
      toSessionId: id,
      signal,
      messageId: id.optional(),
    })
    .strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("signalAck"),
      roomId: id,
      fromSessionId: id,
      messageId: id,
    })
    .strict(),
  z
    .object({
      sessionId: id,
      action: z.literal("link"),
      roomId: id,
      url: z.string().max(2048),
      title: z.string().trim().max(120).optional(),
    })
    .strict(),
]);
const emptyMedia = (): PresenceMedia => ({
  microphone: false,
  camera: false,
  screen: false,
});
const eligible = (person: Person | null | undefined): person is Person =>
  !!person && person.active !== false && person.type === "Employee";
const validIceUrl = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 512) return false;
  const match = value.match(
    /^(?:stun|stuns|turn|turns):(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?(?:\?transport=(?:udp|tcp))?$/,
  );
  return (
    !!match &&
    (!match[1] || (Number(match[1]) > 0 && Number(match[1]) <= 65535))
  );
};

/** Only browser-usable ICE fields are returned; arbitrary provider config stays out. */
export function presenceIceServers(
  value: string | undefined,
): PresenceIceServer[] {
  if (!value) return [{ urls: "stun:stun.l.google.com:19302" }];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, 8).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const urls = (Array.isArray(record.urls) ? record.urls : [record.urls])
      .filter(validIceUrl)
      .slice(0, 4);
    if (!urls.length) return [];
    const result: PresenceIceServer = { urls };
    if (typeof record.username === "string" && record.username.length <= 512)
      result.username = record.username;
    if (
      typeof record.credential === "string" &&
      record.credential.length <= 1024
    )
      result.credential = record.credential;
    return [result];
  });
}

/** Coturn REST credentials; only the short-lived result may cross the API. */
function presenceTurnIssuer(env: NodeJS.ProcessEnv) {
  const secret = env.HELM_PRESENCE_TURN_SECRET;
  if (!secret || !/^[\x21-\x7e]{32,4096}$/.test(secret)) return null;
  let raw: unknown;
  try {
    const value = env.HELM_PRESENCE_TURN_URLS?.trim() ?? "";
    raw = value.startsWith("[") ? JSON.parse(value) : [value];
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const urls = [
    ...new Set(raw.filter(validIceUrl).filter((url) => /^turns?:/.test(url))),
  ].slice(0, 4);
  if (!urls.length) return null;
  const ttlValue = env.HELM_PRESENCE_TURN_TTL_SECONDS?.trim();
  const requestedTtl =
    ttlValue && /^\d+$/.test(ttlValue) ? Number(ttlValue) : 3600;
  const ttl = Number.isFinite(requestedTtl)
    ? Math.min(86400, Math.max(300, requestedTtl))
    : 3600;
  return (actorId: string, identity: string, now: Date) => {
    const expires = Math.floor(now.getTime() / 1000) + ttl;
    // The relay learns no account ID, email, browser cookie or login session ID.
    const subject = createHmac("sha256", secret)
      .update(JSON.stringify(["helm-presence", actorId, identity]))
      .digest("hex")
      .slice(0, 32);
    const username = `${expires}:${subject}`;
    const credential = createHmac("sha1", secret)
      .update(username)
      .digest("base64");
    return {
      server: { urls, username, credential } satisfies PresenceIceServer,
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  };
}

type LiveTestInvite = {
  room: PresenceRoom;
  revealAt: number;
  ready: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type LiveSession = PresenceSession & {
  signalProtocol: number;
  identity: string;
  request: Request;
  response?: Response;
  seenAt: number;
  positionOrder: number;
  disconnectedAt?: number;
  streamVersion: number;
  nudges: {
    event: PresenceNudgeEvent;
    expiresAt: number;
    deliveredVersion?: number;
  }[];
  testInvite?: LiveTestInvite;
  privateRevision: number;
  rateStart: number;
  rateCount: number;
  nudgeAt: Map<string, number>;
};
// Invitation authority and capacity belong to people; the wire format projects
// those invitations onto all of their currently connected, present tabs.
type LiveInvitation = { id: string; fromSessionId: string; expiresAt: number };
type LiveRoom = PresenceRoom & { invitations: Map<string, LiveInvitation> };
export function createPresence(options: {
  readAuthorizedSnapshot: StudioChangeOwner["readAuthorizedSnapshot"];
  allowedOrigin?: string;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
  schedule?: boolean;
}) {
  const now = options.now ?? (() => new Date());
  const epoch = randomUUID();
  const sessions = new Map<string, LiveSession>(),
    rooms = new Map<string, LiveRoom>();
  const signals = new Map<
    string,
    {
      event: PresenceSignalEvent;
      bytes: number;
      expiresAt: number;
      sentAt: number;
      streamVersion?: number;
    }
  >();
  const signalReceipts = new Map<
    string,
    { digest: string; expiresAt: number; from: string }
  >();
  let state: StudioState | undefined,
    closed = false,
    sweeping = false,
    revision = 0,
    positionOrder = 0;
  const env = options.env ?? process.env;
  const testUserId = env.HELM_PRESENCE_TEST_USER_ID;
  const staticIceServers = presenceIceServers(env.HELM_PRESENCE_ICE_SERVERS);
  const issueTurn = presenceTurnIssuer(env);
  const identityKey = (req: Request, snapshot: AuthorizedStudioSnapshot) =>
    snapshot.session?.session.id ??
    createHash("sha256")
      .update(req.headers.cookie ?? "")
      .digest("hex");
  async function authorize(req: Request) {
    const snapshot = await options.readAuthorizedSnapshot(req);
    if (!snapshot.actor)
      throw new DomainError(401, "Sign in to use Presence.", "AUTH_REQUIRED");
    if (snapshot.agent || !eligible(snapshot.actor))
      throw new DomainError(
        403,
        "Presence is available to active studio teammates.",
      );
    state = snapshot.state;
    return {
      actor: snapshot.actor,
      identity: identityKey(req, snapshot),
      testTeammateAvailable:
        !!testUserId && snapshot.session?.user.id === testUserId,
    };
  }
  function publicSession(session: LiveSession): PresenceSession {
    return {
      id: session.id,
      personId: session.personId,
      availability: session.availability,
      status: session.status,
      emoji: session.emoji,
      active: session.active,
      present: session.present,
      position: session.position ? { ...session.position } : null,
      media: { ...session.media },
      roomId: session.roomId,
      updatedAt: session.updatedAt,
    };
  }
  function snapshot(selfSessionId: string): PresenceSnapshot {
    const online = [...sessions.values()].filter((session) =>
      eligible(state?.people.find((person) => person.id === session.personId)),
    );
    const self = sessions.get(selfSessionId);
    const testInvite = self?.testInvite;
    const testRoom =
      testInvite?.ready &&
      (!testInvite.room.invitation ||
        testInvite.revealAt + INVITE_MS > now().getTime())
        ? testInvite.room
        : undefined;
    return {
      epoch,
      revision: revision + (self?.privateRevision ?? 0),
      selfSessionId,
      members: (state?.people ?? []).filter(eligible).map((person) => {
        const tabs = online
          .filter((session) => session.personId === person.id)
          .sort(
            (a, b) =>
              Number(!!b.roomId) - Number(!!a.roomId) ||
              Number(b.present) - Number(a.present) ||
              b.positionOrder - a.positionOrder ||
              Number(b.active) - Number(a.active) ||
              b.seenAt - a.seenAt,
          );
        const tab = tabs[0];
        const name = personDisplayName(person),
          initials =
            name === person.name
              ? person.initials
              : name
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((word) => Array.from(word)[0])
                  .join("")
                  .toUpperCase();
        return {
          id: person.id,
          name,
          initials,
          color: person.color,
          avatarUrl: personAvatarUrl(person),
          availability: tab
            ? tab.availability === "focus" ||
              tabs.some((item) => item.active && connected(item))
              ? tab.availability
              : "away"
            : "offline",
          status: tab?.status ?? "",
          emoji: tab?.emoji ?? "",
          sessionIds: tabs.map((tab) => tab.id),
          roomId: tab?.roomId ?? null,
          present: tab?.present ?? false,
          position: tab?.position ? { ...tab.position } : null,
        };
      }),
      sessions: online.map(publicSession),
      rooms: [...rooms.values()]
        .filter(
          (room) =>
            room.participantSessionIds.includes(selfSessionId) ||
            room.invitedSessionIds.includes(selfSessionId) ||
            room.participantSessionIds.length > 1,
        )
        .map<PresenceRoom>((room) => {
          const invited = room.invitedSessionIds.includes(selfSessionId);
          const invitation =
            invited && self ? room.invitations.get(self.personId) : undefined;
          return {
            id: room.id,
            createdBySessionId: room.createdBySessionId,
            participantSessionIds: [...room.participantSessionIds],
            invitedSessionIds:
              invited || room.participantSessionIds.includes(selfSessionId)
                ? [...room.invitedSessionIds]
                : [],
            createdAt: room.createdAt,
            ...(invitation
              ? {
                  invitation: {
                    ...invitation,
                    expiresAt: new Date(invitation.expiresAt).toISOString(),
                  },
                }
              : {}),
          };
        })
        .concat(testRoom ? [testRoom] : []),
      serverTime: now().toISOString(),
      ...(testInvite && !testInvite.ready
        ? { testInviteAt: new Date(testInvite.revealAt).toISOString() }
        : {}),
    };
  }
  function send(session: LiveSession, event: string, data: unknown) {
    const response = session.response;
    if (!response || response.destroyed || response.writableEnded) return false;
    // A stalled connection must not accumulate unbounded signaling or snapshots.
    if (response.writableLength > 256 * 1024) {
      response.destroy();
      return false;
    }
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  }
  const connected = (session: LiveSession) =>
    !!session.response &&
    !session.response.destroyed &&
    !session.response.writableEnded &&
    now().getTime() - session.seenAt <= TTL_MS;
  const resumable = (session: LiveSession) =>
    connected(session) ||
    (session.disconnectedAt !== undefined &&
      now().getTime() - session.disconnectedAt <= RECONNECT_MS &&
      now().getTime() - session.seenAt <= TTL_MS);
  function flushSignals(deliver = true) {
    const time = now().getTime();
    for (const [key, receipt] of signalReceipts)
      if (receipt.expiresAt <= time || !sessions.has(receipt.from))
        signalReceipts.delete(key);
    for (const [key, pending] of signals) {
      const { event } = pending,
        room = rooms.get(event.roomId),
        target = sessions.get(event.toSessionId);
      if (
        pending.expiresAt <= time ||
        !target ||
        !room?.participantSessionIds.includes(event.fromSessionId) ||
        !room.participantSessionIds.includes(event.toSessionId)
      ) {
        signals.delete(key);
        continue;
      }
      if (
        deliver &&
        (pending.streamVersion !== target.streamVersion ||
          time - pending.sentAt >= 2000) &&
        send(target, "signal", event)
      ) {
        pending.sentAt = time;
        pending.streamVersion = target.streamVersion;
      }
    }
  }
  const hasLiveCall = (personId: string) =>
    [...sessions.values()].some(
      (tab) => tab.personId === personId && tab.roomId,
    );
  const canReceiveTestInvite = (session: LiveSession) =>
    session.present &&
    session.availability !== "focus" &&
    resumable(session) &&
    !hasLiveCall(session.personId);
  function clearTestInvite(session: LiveSession, notify = false) {
    if (!session.testInvite) return false;
    clearTimeout(session.testInvite.timer);
    session.testInvite = undefined;
    session.privateRevision++;
    if (notify) send(session, "snapshot", snapshot(session.id));
    return true;
  }
  function publishTestInvite(session: LiveSession) {
    session.privateRevision++;
    send(session, "snapshot", snapshot(session.id));
  }
  function armTestInviteTimer(
    session: LiveSession,
    invite: LiveTestInvite,
    delay: number,
    authorized: () => void,
  ) {
    clearTimeout(invite.timer);
    invite.timer = setTimeout(() => {
      if (session.testInvite !== invite) return;
      void authorize(session.request)
        .then((who) => {
          if (session.testInvite !== invite) return;
          if (
            !who.testTeammateAvailable ||
            who.actor.id !== session.personId ||
            who.identity !== session.identity
          )
            clearTestInvite(session);
          else authorized();
        })
        .catch(() => {
          if (session.testInvite === invite) clearTestInvite(session);
        });
    }, delay);
    invite.timer.unref();
  }
  function refreshTestInvite(
    session: LiveSession,
    entitled: boolean,
    timerElapsed = false,
  ) {
    const invite = session.testInvite;
    if (!invite) return;
    const time = now().getTime();
    if (!entitled) {
      clearTestInvite(session);
      return;
    }
    if (
      !canReceiveTestInvite(session) ||
      (invite.room.invitation && time >= invite.revealAt + INVITE_MS)
    ) {
      clearTestInvite(session, true);
      return;
    }
    if (!invite.ready && (timerElapsed || time >= invite.revealAt)) {
      invite.ready = true;
      armTestInviteTimer(
        session,
        invite,
        Math.max(0, invite.revealAt + INVITE_MS - time),
        () => {
          if (invite.room.invitation) clearTestInvite(session, true);
        },
      );
      publishTestInvite(session);
    }
  }
  function scheduleTestInvite(session: LiveSession) {
    const revealAt = now().getTime() + TEST_INVITE_DELAY_MS;
    const room: PresenceRoom = {
      id: randomUUID(),
      createdBySessionId: PRESENCE_TEST_TEAMMATE_ID,
      participantSessionIds: [PRESENCE_TEST_TEAMMATE_ID],
      invitedSessionIds: [session.id],
      createdAt: new Date(revealAt).toISOString(),
      invitation: {
        id: randomUUID(),
        fromSessionId: PRESENCE_TEST_TEAMMATE_ID,
        expiresAt: new Date(revealAt + INVITE_MS).toISOString(),
      },
    };
    const invite: LiveTestInvite = { room, revealAt, ready: false };
    session.testInvite = invite;
    armTestInviteTimer(session, invite, TEST_INVITE_DELAY_MS, () =>
      refreshTestInvite(session, true, true),
    );
    publishTestInvite(session);
  }
  function clearPersonTestInvites(personId: string) {
    for (const tab of sessions.values())
      if (tab.personId === personId) clearTestInvite(tab);
  }
  const invitedTabs = (
    personId: string,
    reconnecting = false,
    protocol?: number,
  ) =>
    [...sessions.values()].filter(
      (session) =>
        session.personId === personId &&
        (protocol === undefined || session.signalProtocol === protocol) &&
        session.present &&
        session.availability !== "focus" &&
        !session.roomId &&
        (reconnecting ? resumable(session) : connected(session)) &&
        eligible(state?.people.find((person) => person.id === personId)),
    );
  function replayNudges(session: LiveSession) {
    session.nudges = session.nudges.filter(
      (nudge) => nudge.expiresAt > now().getTime(),
    );
    for (const nudge of session.nudges)
      if (
        nudge.deliveredVersion !== session.streamVersion &&
        send(session, "nudge", nudge.event)
      )
        nudge.deliveredVersion = session.streamVersion;
  }
  function syncInvitations(room: LiveRoom) {
    const previous = room.invitedSessionIds.join(",");
    let changed = false;
    const ids: string[] = [];
    for (const [personId, invitation] of room.invitations) {
      const tabs = invitedTabs(
        personId,
        true,
        sessions.get(room.participantSessionIds[0]!)?.signalProtocol,
      );
      if (invitation.expiresAt <= now().getTime() || !tabs.length) {
        room.invitations.delete(personId);
        changed = true;
      } else ids.push(...tabs.map((tab) => tab.id));
    }
    room.invitedSessionIds = ids;
    const onlyParticipant =
      room.participantSessionIds.length === 1
        ? sessions.get(room.participantSessionIds[0]!)
        : undefined;
    if (
      !room.participantSessionIds.length ||
      (room.participantSessionIds.length < 2 &&
        (!room.invitations.size ||
          !onlyParticipant ||
          !resumable(onlyParticipant)))
    ) {
      destroyRoom(room);
      changed = true;
    }
    return changed || previous !== ids.join(",");
  }
  function broadcast() {
    for (const room of [...rooms.values()]) syncInvitations(room);
    revision++;
    for (const session of sessions.values())
      send(session, "snapshot", snapshot(session.id));
    flushSignals();
  }
  function destroyRoom(room: LiveRoom) {
    rooms.delete(room.id);
    for (const id of room.participantSessionIds) {
      const session = sessions.get(id);
      if (session?.roomId === room.id) {
        session.roomId = null;
        session.media = emptyMedia();
      }
    }
  }
  function leaveRoom(sessionId: string, room: LiveRoom) {
    room.participantSessionIds = room.participantSessionIds.filter(
      (id) => id !== sessionId,
    );
    const session = sessions.get(sessionId);
    if (session?.roomId === room.id) {
      session.roomId = null;
      session.media = emptyMedia();
    }
    syncInvitations(room);
    if (rooms.has(room.id) && room.createdBySessionId === sessionId)
      room.createdBySessionId = room.participantSessionIds[0]!;
  }
  function remove(session: LiveSession) {
    sessions.delete(session.id);
    clearTestInvite(session);
    for (const room of [...rooms.values()])
      if (
        room.participantSessionIds.includes(session.id) ||
        room.invitedSessionIds.includes(session.id)
      )
        leaveRoom(session.id, room);
    session.response?.end();
    session.response = undefined;
  }
  async function sweep() {
    if (sweeping || closed) return;
    sweeping = true;
    let changed = false;
    try {
      for (const session of [...sessions.values()]) {
        if (!sessions.has(session.id)) continue;
        session.nudges = session.nudges.filter(
          (nudge) => nudge.expiresAt > now().getTime(),
        );
        if (now().getTime() - session.seenAt > TTL_MS) {
          remove(session);
          changed = true;
          continue;
        }
        try {
          const who = await authorize(session.request);
          if (
            who.actor.id !== session.personId ||
            who.identity !== session.identity
          ) {
            remove(session);
            changed = true;
            continue;
          }
          refreshTestInvite(session, who.testTeammateAvailable);
          send(session, "heartbeat", { serverTime: now().toISOString() });
        } catch {
          remove(session);
          changed = true;
        }
      }
      for (const room of [...rooms.values()])
        if (syncInvitations(room)) changed = true;
      if (changed) broadcast();
      flushSignals();
    } finally {
      sweeping = false;
    }
  }
  const timer =
    options.schedule === false
      ? undefined
      : setInterval(() => {
          void sweep();
        }, HEARTBEAT_MS);
  timer?.unref();
  const signalTimer =
    options.schedule === false
      ? undefined
      : setInterval(() => flushSignals(), 1000);
  signalTimer?.unref();
  function rateLimit(session: LiveSession) {
    const time = now().getTime();
    if (time - session.rateStart >= 60_000) {
      session.rateStart = time;
      session.rateCount = 0;
    }
    if (++session.rateCount > 360)
      throw new DomainError(429, "Presence is busy. Try again in a moment.");
  }
  function requireRoom(session: LiveSession, roomId: string, invited = false) {
    const room = rooms.get(roomId);
    if (room && syncInvitations(room)) broadcast();
    if (
      !room ||
      !rooms.has(roomId) ||
      !(
        room.participantSessionIds.includes(session.id) ||
        (invited && room.invitedSessionIds.includes(session.id))
      )
    )
      throw new DomainError(404, "This conversation is no longer available.");
    return room;
  }
  function acceptRoom(
    session: LiveSession,
    room: LiveRoom,
    invitation: boolean,
  ) {
    if (!session.present || !connected(session))
      throw new DomainError(
        409,
        "Enter Presence before joining a conversation.",
      );
    if (session.availability === "focus")
      throw new DomainError(409, "Leave Focus before joining a conversation.");
    if (
      room.participantSessionIds.length === 1 &&
      !connected(sessions.get(room.participantSessionIds[0]!)!)
    )
      throw new DomainError(
        409,
        "Your teammate is reconnecting. Try linking again in a moment.",
      );
    if (
      invitation &&
      (room.invitations.get(session.personId)?.expiresAt ?? 0) <=
        now().getTime()
    )
      throw new DomainError(409, "This invitation has expired.");
    if (hasLiveCall(session.personId))
      throw new DomainError(409, "Leave your current conversation first.");
    if (
      room.participantSessionIds.some(
        (id) => sessions.get(id)?.signalProtocol !== session.signalProtocol,
      )
    )
      throw new DomainError(
        409,
        "A teammate is using an older version of Presence. Reload Helm in both tabs before linking.",
      );
    const reservedForOthers = [...room.invitations.keys()].filter(
      (personId) => personId !== session.personId,
    ).length;
    if (
      room.participantSessionIds.length >= MAX_ROOM ||
      (!invitation &&
        room.participantSessionIds.length + reservedForOthers >= MAX_ROOM)
    )
      throw new DomainError(409, "This conversation is full.");
    room.invitations.delete(session.personId);
    room.participantSessionIds.push(session.id);
    session.roomId = room.id;
    clearPersonTestInvites(session.personId);
    for (const other of [...rooms.values()]) {
      other.invitations.delete(session.personId);
      syncInvitations(other);
    }
  }
  function requireAutomaticLink(
    session: LiveSession,
    automatic: boolean | undefined,
  ) {
    if (automatic && (session.availability !== "open" || !session.active))
      throw new DomainError(
        409,
        "Automatic linking requires an active Open to link tab.",
      );
  }
  function checkInvitationId(
    input: Extract<PresenceAction, { action: "accept" }>,
    invitationId: string | undefined,
  ) {
    if (
      (input.automatic || input.invitationId) &&
      (!input.invitationId || invitationId !== input.invitationId)
    )
      throw new DomainError(409, "This invitation is no longer available.");
  }
  function handler(fn: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response) => {
      void fn(req, res).catch((error) => {
        if (res.headersSent) {
          res.end();
          return;
        }
        if (error instanceof DomainError)
          res.status(error.status).json(domainErrorBody(error));
        else if (error instanceof z.ZodError)
          res
            .status(422)
            .json({ error: "Check the Presence request and try again." });
        else
          res
            .status(500)
            .json({ error: "Presence could not connect. Try again." });
      });
    };
  }
  function mount(app: Express) {
    app.get(
      "/api/presence/config",
      handler(async (req, res) => {
        const who = await authorize(req);
        const issued = issueTurn?.(who.actor.id, who.identity, now());
        const iceServers = issued
          ? [issued.server, ...staticIceServers]
          : staticIceServers;
        const config: PresenceConfig = {
          iceServers,
          heartbeatMs: HEARTBEAT_MS,
          ttlMs: TTL_MS,
          relayConfigured: iceServers.some((server) =>
            (Array.isArray(server.urls) ? server.urls : [server.urls]).some(
              (url) => /^turns?:/.test(url),
            ),
          ),
          ...(issued ? { iceServersExpiresAt: issued.expiresAt } : {}),
          ...(who.testTeammateAvailable ? { testTeammateAvailable: true } : {}),
        };
        res.set("Cache-Control", "private, no-store").json(config);
      }),
    );
    app.get(
      "/api/presence/events",
      handler(async (req, res) => {
        if (closed) throw new DomainError(503, "Presence is restarting.");
        // Opening this stream registers a tab, so treat it as a same-origin
        // mutation even though EventSource uses GET. Non-browser clients may omit
        // Fetch Metadata and Origin, but browser-supplied values must agree.
        const fetchSite = req.get("Sec-Fetch-Site");
        const expectedOrigin =
          options.allowedOrigin ?? `${req.protocol}://${req.get("host")}`;
        if (
          fetchSite === "cross-site" ||
          fetchSite === "same-site" ||
          (req.headers.origin !== undefined &&
            req.headers.origin !== expectedOrigin)
        )
          throw new DomainError(
            403,
            "Origin is not permitted",
            "ORIGIN_NOT_PERMITTED",
          );
        const sessionId = id.parse(req.query.sessionId),
          who = await authorize(req);
        const signalProtocol =
          req.query.protocol === undefined
            ? 1
            : z.coerce.number().int().min(1).max(2).parse(req.query.protocol);
        let session = sessions.get(sessionId);
        if (
          session &&
          (session.personId !== who.actor.id ||
            session.identity !== who.identity)
        )
          throw new DomainError(409, "Open a new Presence session.");
        if (session && session.signalProtocol !== signalProtocol)
          throw new DomainError(409, "Reload Helm to update Presence.");
        if (session && !resumable(session)) clearTestInvite(session);
        if (!session) {
          if (
            sessions.size >= MAX_SESSIONS ||
            [...sessions.values()].filter(
              (session) => session.personId === who.actor.id,
            ).length >= MAX_PERSON_SESSIONS
          )
            throw new DomainError(
              429,
              "Close another Helm tab to connect to Presence.",
            );
          const time = now().getTime();
          const previousTab = [...sessions.values()].find(
            (session) => session.personId === who.actor.id,
          );
          session = {
            signalProtocol,
            id: sessionId,
            personId: who.actor.id,
            identity: who.identity,
            request: req,
            availability: previousTab?.availability ?? "available",
            status: previousTab?.status ?? "",
            emoji: previousTab?.emoji ?? "",
            active: true,
            present: true,
            position: null,
            positionOrder: 0,
            media: emptyMedia(),
            roomId: null,
            updatedAt: now().toISOString(),
            seenAt: time,
            rateStart: time,
            rateCount: 0,
            nudgeAt: new Map(),
            streamVersion: 0,
            nudges: [],
            privateRevision: 0,
          };
          sessions.set(sessionId, session);
        }
        const previous = session.response;
        session.response = res;
        session.request = req;
        session.seenAt = now().getTime();
        session.disconnectedAt = undefined;
        session.streamVersion++;
        previous?.end();
        res
          .status(200)
          .set({
            "Content-Type": "text/event-stream",
            "Cache-Control": "private, no-store, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          });
        res.flushHeaders();
        res.write("retry: 3000\n\n");
        const owned = session;
        res.on("close", () => {
          if (owned.response !== res) return;
          owned.response = undefined;
          owned.disconnectedAt = now().getTime();
          owned.active = false;
          if (!closed) broadcast();
        });
        broadcast();
        replayNudges(session);
      }),
    );
    app.post(
      "/api/presence/actions",
      handler(async (req, res) => {
        if (closed) throw new DomainError(503, "Presence is restarting.");
        const input = actionSchema.parse(req.body) as PresenceAction,
          who = await authorize(req);
        const testNudge =
          input.action === "nudge" &&
          input.targetPersonId === PRESENCE_TEST_TEAMMATE_ID;
        const testAction =
          testNudge ||
          input.action === "testInvite" ||
          input.action === "cancelTestInvite";
        if (testAction && !who.testTeammateAvailable)
          throw new DomainError(
            403,
            "The test teammate is unavailable for your account.",
          );
        const session = sessions.get(input.sessionId);
        if (
          !session ||
          session.personId !== who.actor.id ||
          session.identity !== who.identity ||
          (testAction && !resumable(session))
        )
          throw new DomainError(
            409,
            "Reconnect to Presence and try again.",
            "PRESENCE_RECONNECT",
          );
        rateLimit(session);
        session.seenAt = now().getTime();
        const testRoom =
          "roomId" in input && session.testInvite?.room.id === input.roomId
            ? session.testInvite
            : undefined;
        let changed = false,
          roomId: string | undefined;
        if (input.action === "testInvite") {
          if (!canReceiveTestInvite(session))
            throw new DomainError(
              409,
              "Enter Presence and leave any current call before trying a test invitation.",
            );
          refreshTestInvite(session, true);
          if (session.testInvite?.ready && !session.testInvite.room.invitation)
            throw new DomainError(409, "Unlink from the test teammate first.");
          if (!session.testInvite) scheduleTestInvite(session);
        } else if (input.action === "cancelTestInvite") {
          if (session.testInvite?.ready && !session.testInvite.room.invitation)
            throw new DomainError(409, "Unlink from the test teammate first.");
          clearTestInvite(session, true);
        } else if (testRoom) {
          const invitation = testRoom.room.invitation;
          if (
            !who.testTeammateAvailable ||
            !testRoom.ready ||
            (invitation && now().getTime() >= testRoom.revealAt + INVITE_MS)
          )
            throw new DomainError(
              404,
              "This conversation is no longer available.",
            );
          if (input.action === "accept" && invitation) {
            requireAutomaticLink(session, input.automatic);
            checkInvitationId(input, invitation.id);
            if (!connected(session) || !canReceiveTestInvite(session))
              throw new DomainError(
                409,
                "Enter Presence and leave any current call before linking.",
              );
            clearTimeout(testRoom.timer);
            testRoom.timer = undefined;
            testRoom.room = {
              ...testRoom.room,
              participantSessionIds: [PRESENCE_TEST_TEAMMATE_ID, session.id],
              invitedSessionIds: [],
              invitation: undefined,
            };
            roomId = testRoom.room.id;
            publishTestInvite(session);
          } else if (
            (input.action === "decline" && invitation) ||
            (input.action === "leave" && !invitation)
          ) {
            clearTestInvite(session, true);
          } else
            throw new DomainError(
              404,
              "This conversation is no longer available.",
            );
        } else if (input.action === "heartbeat") {
          if (input.active !== undefined && session.active !== input.active) {
            session.active = input.active;
            changed = true;
          }
        } else if (input.action === "update") {
          if (
            input.media &&
            (input.media.microphone ||
              input.media.camera ||
              input.media.screen) &&
            (!session.roomId ||
              (rooms.get(session.roomId)?.participantSessionIds.length ?? 0) <
                2 ||
              input.present === false ||
              input.availability === "focus" ||
              session.availability === "focus")
          )
            throw new DomainError(
              409,
              "Wait for a teammate to join before sharing audio or video.",
            );
          for (const tab of sessions.values())
            if (tab.personId === session.personId) {
              for (const key of ["availability", "status", "emoji"] as const)
                if (input[key] !== undefined && tab[key] !== input[key]) {
                  Object.assign(tab, { [key]: input[key] });
                  tab.updatedAt = now().toISOString();
                  changed = true;
                }
              if (input.availability === "focus") {
                for (const room of [...rooms.values()])
                  if (
                    room.participantSessionIds.includes(tab.id) ||
                    room.invitedSessionIds.includes(tab.id)
                  ) {
                    leaveRoom(tab.id, room);
                    changed = true;
                  }
                if (clearTestInvite(tab)) changed = true;
                tab.media = emptyMedia();
              }
            }
          if (input.active !== undefined && session.active !== input.active) {
            session.active = input.active;
            changed = true;
          }
          if (
            input.present !== undefined &&
            session.present !== input.present
          ) {
            session.present = input.present;
            changed = true;
            if (!input.present) {
              for (const room of [...rooms.values()])
                if (
                  room.participantSessionIds.includes(session.id) ||
                  room.invitedSessionIds.includes(session.id)
                )
                  leaveRoom(session.id, room);
              clearTestInvite(session);
              session.media = emptyMedia();
            }
          }
          if (
            input.position !== undefined &&
            JSON.stringify(input.position) !== JSON.stringify(session.position)
          ) {
            session.position = input.position;
            session.positionOrder = ++positionOrder;
            changed = true;
          }
          if (
            input.media &&
            JSON.stringify(input.media) !== JSON.stringify(session.media)
          ) {
            session.media = input.media;
            changed = true;
          }
        } else if (input.action === "disconnect") {
          remove(session);
          changed = true;
        } else if (input.action === "nudge") {
          if (input.targetPersonId === session.personId)
            throw new DomainError(422, "Choose another teammate.");
          const targets = testNudge
            ? [session]
            : [...sessions.values()].filter(
                (target) =>
                  target.personId === input.targetPersonId &&
                  resumable(target) &&
                  eligible(
                    state?.people.find(
                      (person) => person.id === target.personId,
                    ),
                  ),
              );
          if (!targets.length)
            throw new DomainError(409, "This teammate is offline.");
          const last = session.nudgeAt.get(input.targetPersonId);
          if (last !== undefined && now().getTime() - last < 5000)
            throw new DomainError(
              429,
              "Give your teammate a moment before nudging again.",
            );
          session.nudgeAt.set(input.targetPersonId, now().getTime());
          const event: PresenceNudgeEvent = {
            id: randomUUID(),
            fromPersonId: testNudge
              ? PRESENCE_TEST_TEAMMATE_ID
              : session.personId,
            fromSessionId: testNudge ? PRESENCE_TEST_TEAMMATE_ID : session.id,
            createdAt: now().toISOString(),
          };
          for (const target of targets) {
            target.nudges = [
              ...target.nudges.filter(
                (nudge) => nudge.expiresAt > now().getTime(),
              ),
              { event, expiresAt: now().getTime() + NUDGE_MS },
            ].slice(-5);
            replayNudges(target);
          }
        } else if (input.action === "invite") {
          if (!session.present || !connected(session))
            throw new DomainError(
              409,
              "Enter Presence before starting a conversation.",
            );
          if (session.availability === "focus")
            throw new DomainError(
              409,
              "Leave Focus before starting a conversation.",
            );
          const current = input.roomId
            ? requireRoom(session, input.roomId)
            : undefined;
          if (!current && hasLiveCall(session.personId))
            throw new DomainError(
              409,
              "Leave your current conversation first.",
            );
          const requestedPeople = [...new Set(input.targetPersonIds)];
          const reciprocal =
            !current && requestedPeople.length === 1
              ? [...rooms.values()].find(
                  (room) =>
                    room.participantSessionIds.length === 1 &&
                    sessions.get(room.participantSessionIds[0]!)?.personId ===
                      requestedPeople[0] &&
                    connected(sessions.get(room.participantSessionIds[0]!)!) &&
                    (room.invitations.get(session.personId)?.expiresAt ?? 0) >
                      now().getTime(),
                )
              : undefined;
          if (reciprocal) {
            acceptRoom(session, reciprocal, true);
            roomId = reciprocal.id;
            changed = true;
          } else if (
            current &&
            requestedPeople.every((personId) =>
              current.invitations.has(personId),
            )
          ) {
            // Repeated clicks keep the pending invitation and its original expiry.
            roomId = current.id;
          } else {
            const presentPeople = new Set(
              [...(current?.participantSessionIds ?? [session.id])].map(
                (id) => sessions.get(id)?.personId,
              ),
            );
            for (const personId of current?.invitations.keys() ?? [])
              presentPeople.add(personId);
            const busyPeople = new Set(
              [...sessions.values()]
                .filter((tab) => tab.roomId || tab.availability === "focus")
                .map((tab) => tab.personId),
            );
            const targets = requestedPeople.filter(
              (personId) =>
                !presentPeople.has(personId) &&
                !busyPeople.has(personId) &&
                invitedTabs(personId).length > 0,
            );
            if (!targets.length)
              throw new DomainError(
                409,
                "These teammates are away from Presence, focusing, or already in a conversation.",
              );
            if (
              targets.some(
                (personId) =>
                  !invitedTabs(personId).some(
                    (tab) => tab.signalProtocol === session.signalProtocol,
                  ),
              )
            )
              throw new DomainError(
                409,
                "A teammate is using an older version of Presence. Reload Helm in both tabs before linking.",
              );
            const existing = new Set([...presentPeople, ...targets]);
            if (existing.size > MAX_ROOM)
              throw new DomainError(
                422,
                "A conversation can have up to four people.",
              );
            const room: LiveRoom = current ?? {
              id: randomUUID(),
              createdBySessionId: session.id,
              participantSessionIds: [session.id],
              invitedSessionIds: [],
              invitations: new Map(),
              createdAt: now().toISOString(),
            };
            const expiresAt = now().getTime() + INVITE_MS;
            for (const target of targets) {
              if (!room.invitations.has(target))
                room.invitations.set(target, {
                  id: randomUUID(),
                  fromSessionId: session.id,
                  expiresAt,
                });
            }
            rooms.set(room.id, room);
            session.roomId = room.id;
            clearPersonTestInvites(session.personId);
            roomId = room.id;
            changed = true;
          }
        } else if (input.action === "accept" || input.action === "join") {
          if (input.action === "accept")
            requireAutomaticLink(session, input.automatic);
          const room =
            input.action === "accept"
              ? requireRoom(session, input.roomId, true)
              : rooms.get(input.roomId);
          // A group is public only once two people have accepted. Ringing a single
          // teammate does not create a joinable conversation for the whole studio.
          if (
            !room ||
            (input.action === "join" && room.participantSessionIds.length < 2)
          )
            throw new DomainError(
              404,
              "This conversation is no longer available.",
            );
          if (input.action === "accept")
            checkInvitationId(
              input,
              room.invitations.get(session.personId)?.id,
            );
          acceptRoom(session, room, input.action === "accept");
          roomId = room.id;
          changed = true;
        } else if (input.action === "leave" || input.action === "decline") {
          const room = requireRoom(session, input.roomId, true);
          if (
            input.action === "decline" &&
            !room.invitedSessionIds.includes(session.id)
          )
            throw new DomainError(
              409,
              "You have already joined this conversation.",
            );
          if (room.participantSessionIds.includes(session.id))
            leaveRoom(session.id, room);
          else {
            room.invitations.delete(session.personId);
            syncInvitations(room);
          }
          changed = true;
        } else if (input.action === "signal") {
          const room = requireRoom(session, input.roomId),
            target = sessions.get(input.toSessionId);
          if (
            !target ||
            target.id === session.id ||
            !room.participantSessionIds.includes(target.id)
          )
            throw new DomainError(
              404,
              "This teammate is not in your conversation.",
            );
          const event: PresenceSignalEvent = {
            roomId: room.id,
            fromSessionId: session.id,
            toSessionId: target.id,
            signal: input.signal,
            ...(input.messageId ? { messageId: input.messageId } : {}),
          };
          if (!input.messageId) {
            if (!send(target, "signal", event))
              throw new DomainError(503, "Your teammate is reconnecting.");
          } else {
            flushSignals(false);
            const key = `${session.id}:${input.messageId}`,
              digest = createHash("sha256")
                .update(JSON.stringify(event))
                .digest("hex");
            const receipt = signalReceipts.get(key);
            if (receipt && receipt.digest !== digest)
              throw new DomainError(
                409,
                "This signal identifier has already been used.",
              );
            if (!receipt) {
              const pending = [...signals.values()].filter(
                (item) => item.event.toSessionId === target.id,
              );
              const bytes = Buffer.byteLength(JSON.stringify(event));
              if (
                pending.length >= MAX_SIGNALS ||
                pending.reduce((sum, item) => sum + item.bytes, 0) + bytes >
                  MAX_SIGNAL_BYTES ||
                [...signalReceipts.values()].filter(
                  (item) => item.from === session.id,
                ).length >= 360
              )
                throw new DomainError(
                  429,
                  "Signaling is busy. Try again shortly.",
                );
              signals.set(key, {
                event,
                bytes,
                expiresAt: now().getTime() + SIGNAL_MS,
                sentAt: 0,
              });
              signalReceipts.set(key, {
                digest,
                expiresAt: now().getTime() + SIGNAL_MS * 2,
                from: session.id,
              });
            }
            flushSignals();
          }
        } else if (input.action === "signalAck") {
          requireRoom(session, input.roomId);
          const key = `${input.fromSessionId}:${input.messageId}`,
            pending = signals.get(key);
          if (
            pending &&
            (pending.event.toSessionId !== session.id ||
              pending.event.roomId !== input.roomId)
          )
            throw new DomainError(
              403,
              "This signal belongs to another participant.",
            );
          signals.delete(key);
        } else if (input.action === "link") {
          const room = requireRoom(session, input.roomId);
          let url: URL;
          try {
            url = new URL(input.url);
          } catch {
            throw new DomainError(422, "Use a full web link.");
          }
          if (
            !["https:", "http:"].includes(url.protocol) ||
            url.username ||
            url.password
          )
            throw new DomainError(
              422,
              "Use an http or https link without credentials.",
            );
          const event = {
            id: randomUUID(),
            roomId: room.id,
            fromPersonId: session.personId,
            url: url.href,
            title: input.title || url.hostname,
            createdAt: now().toISOString(),
          };
          for (const peerId of room.participantSessionIds) {
            const peer = sessions.get(peerId);
            if (peer) send(peer, "link", event);
          }
        }
        if (changed) {
          session.updatedAt = now().toISOString();
          broadcast();
        }
        const response: PresenceActionResponse = {
          ok: true,
          ...(["signal", "signalAck"].includes(input.action)
            ? {}
            : { snapshot: snapshot(session.id) }),
          ...(roomId ? { roomId } : {}),
        };
        res.json(response);
      }),
    );
  }
  function close() {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    if (signalTimer) clearInterval(signalTimer);
    signals.clear();
    signalReceipts.clear();
    for (const session of [...sessions.values()]) remove(session);
    rooms.clear();
  }
  function notifyWorkspaceRevision(workspaceRevision: number) {
    if (closed) return;
    for (const session of sessions.values()) {
      if (session.response && !session.response.writableEnded)
        send(session, "workspace", { revision: workspaceRevision });
    }
  }
  const isFocused = (personId: string) =>
    !closed &&
    eligible(state?.people.find((person) => person.id === personId)) &&
    [...sessions.values()].some(
      (session) =>
        session.personId === personId &&
        session.present &&
        session.availability === "focus" &&
        now().getTime() - session.seenAt <= TTL_MS,
    );
  return { mount, close, sweep, isFocused, notifyWorkspaceRevision };
}
