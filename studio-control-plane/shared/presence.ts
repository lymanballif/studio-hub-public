/** Ephemeral collaboration data. Never persisted in the studio workspace. */
export const PRESENCE_TEST_TEAMMATE_ID = "presence-test-teammate";
export type PresenceAvailability = "available" | "open" | "away" | "focus";
export interface PresenceMedia {
  microphone: boolean;
  camera: boolean;
  screen: boolean;
}
export interface PresencePosition {
  x: number;
  y: number;
}
export interface PresenceSession {
  id: string;
  personId: string;
  availability: PresenceAvailability;
  status: string;
  emoji: string;
  active: boolean;
  present: boolean;
  position: PresencePosition | null;
  media: PresenceMedia;
  roomId: string | null;
  updatedAt: string;
}
export interface PresenceMember {
  id: string;
  name: string;
  initials: string;
  color: string;
  avatarUrl?: string;
  availability: PresenceAvailability | "offline";
  status: string;
  emoji: string;
  sessionIds: string[];
  roomId: string | null;
  present: boolean;
  position: PresencePosition | null;
}
export interface PresenceRoom {
  id: string;
  createdBySessionId: string;
  participantSessionIds: string[];
  invitedSessionIds: string[];
  createdAt: string;
  invitation?: { id: string; fromSessionId: string; expiresAt: string };
}
export interface PresenceSnapshot {
  epoch: string;
  revision: number;
  selfSessionId: string;
  members: PresenceMember[];
  sessions: PresenceSession[];
  rooms: PresenceRoom[];
  serverTime: string;
  testInviteAt?: string;
}
export type PresenceSignal = (
  | { type: "offer" | "answer"; sdp: string }
  | {
      type: "ice";
      candidate: {
        candidate?: string;
        sdpMid?: string | null;
        sdpMLineIndex?: number | null;
        usernameFragment?: string | null;
      } | null;
    }
  | { type: "reset"; retry?: boolean }
) & { generation?: number };
export interface PresenceSignalEvent {
  roomId: string;
  fromSessionId: string;
  toSessionId: string;
  signal: PresenceSignal;
  messageId?: string;
}
export interface PresenceNudgeEvent {
  id: string;
  fromPersonId: string;
  fromSessionId: string;
  createdAt: string;
}
export interface PresenceLinkEvent {
  id: string;
  roomId: string;
  fromPersonId: string;
  url: string;
  title: string;
  createdAt: string;
}
export interface PresenceIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}
export interface PresenceConfig {
  iceServers: PresenceIceServer[];
  heartbeatMs: number;
  ttlMs: number;
  relayConfigured: boolean;
  iceServersExpiresAt?: string;
  testTeammateAvailable?: true;
}
export type PresenceAction = { sessionId: string } & (
  | { action: "heartbeat"; active?: boolean }
  | {
      action: "update";
      availability?: PresenceAvailability;
      status?: string;
      emoji?: string;
      active?: boolean;
      media?: PresenceMedia;
      present?: boolean;
      position?: PresencePosition | null;
    }
  | { action: "nudge"; targetPersonId: string }
  | { action: "testInvite" | "cancelTestInvite" }
  | { action: "invite"; targetPersonIds: string[]; roomId?: string }
  | {
      action: "accept";
      roomId: string;
      automatic?: boolean;
      invitationId?: string;
    }
  | { action: "join" | "decline" | "leave"; roomId: string }
  | { action: "disconnect" }
  | {
      action: "signal";
      roomId: string;
      toSessionId: string;
      signal: PresenceSignal;
      messageId?: string;
    }
  | {
      action: "signalAck";
      roomId: string;
      fromSessionId: string;
      messageId: string;
    }
  | { action: "link"; roomId: string; url: string; title?: string }
);
export interface PresenceActionResponse {
  ok: true;
  snapshot?: PresenceSnapshot;
  roomId?: string;
}
