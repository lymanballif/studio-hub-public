import type { agentExpiry } from "./agent-access.js";
import type { SessionResponse } from "./types.js";

/** Account identity is separate from the studio roster and its permissions. */
export interface AuthSessionResponse extends SessionResponse {
  contractorExperience?: boolean;
  mode: "demo" | "studio";
  setupRequired: boolean;
  recoveryMode: "email" | "operator";
  user?: { id: string; email: string; name: string };
  authenticationMethod?: "session" | "agent";
  agent?: Pick<AgentTokenRecord, "id" | "name" | "scope" | "expiresAt"> &
    ReturnType<typeof agentExpiry>;
}
export interface AccessPerson {
  personId: string;
  hasAccount: boolean;
  pendingInvitation?: { id: string; expiresAt: string };
}
export interface AccessSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string;
  ipAddress: string;
  current: boolean;
}
export interface InvitationReceipt {
  id: string;
  personId: string;
  email: string;
  expiresAt: string;
  link: string;
  emailDelivery: "queued" | "manual";
}
export type AgentTokenScope = "read" | "write";
export interface AgentTokenRecord {
  id: string;
  name: string;
  scope: AgentTokenScope;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
export interface AgentTokenReceipt {
  token: string;
  record: AgentTokenRecord;
}
