import { z } from "zod";
import { INLINE_BLOCK_LIMIT, inlineBlockSchema } from "./inline-blocks.js";

/**
 * Shared Inline Chat data contract.
 *
 * All timestamps are ISO strings. Server tables store epoch milliseconds, but
 * nothing outside the store sees that representation. IDs are Helm person,
 * project, assignment, deliverable, proposal and agent identifiers; an Inline
 * chat has its own numeric `chatId` and per-chat `msgId`.
 */

export { INLINE_BLOCK_LIMIT } from "./inline-blocks.js";
export {
  inlineBlockSchema,
  inlineBlocksSchema,
  inlineTextRangeSchema,
} from "./inline-blocks.js";
export type { InlineBlock } from "./inline-blocks.js";

export const INLINE_TEXT_LIMIT = 8000;
export const INLINE_TITLE_LIMIT = 120;
export const INLINE_HISTORY_LIMIT = 200;
export const INLINE_RPC_BATCH_LIMIT = 20;

export type InlineChatKind = "thread" | "subthread" | "dm";
export type InlineEntityType =
  | "project"
  | "assignment"
  | "deliverable"
  | "proposal";
export type InlineDialogRole = "owner" | "member";
export type InlineFollowMode = "all" | "mentions" | "muted";
export type InlineAgentMode = "active" | "mentioned_only" | "observer";
export type InlineAgentOutputMode = "detailed" | "compact" | "final_only";
export type InlineAgentState = "idle" | "working" | "waiting_input" | "error";
export type InlineDeliveryStatus = "sending" | "sent" | "failed";

export const inlineChatKindSchema = z.enum(["thread", "subthread", "dm"]);
export const inlineEntityTypeSchema = z.enum([
  "project",
  "assignment",
  "deliverable",
  "proposal",
]);
export const inlineDialogRoleSchema = z.enum(["owner", "member"]);
export const inlineFollowModeSchema = z.enum(["all", "mentions", "muted"]);
export const inlineAgentModeSchema = z.enum([
  "active",
  "mentioned_only",
  "observer",
]);
export const inlineAgentOutputModeSchema = z.enum([
  "detailed",
  "compact",
  "final_only",
]);
export const inlineAgentStateSchema = z.enum([
  "idle",
  "working",
  "waiting_input",
  "error",
]);
export const inlineDeliveryStatusSchema = z.enum(["sending", "sent", "failed"]);

const inlineId = z.string().min(1).max(200);
const inlineTimestamp = z.string().min(1).max(64);
const inlineSeq = z.number().int().nonnegative();

/** Minimal person reference used for @mentions without importing the StudioState Person type. */
export interface InlinePersonRef {
  personId: string;
  name: string;
}

export const inlinePersonRefSchema = z
  .object({
    personId: inlineId,
    name: z.string().min(1).max(200),
  })
  .strict();

export interface InlineChat {
  chatId: number;
  threadNumber: number | null;
  kind: InlineChatKind;
  dmPairKey: string | null;
  title: string;
  emoji: string | null;
  isPublic: boolean;
  projectId: string | null;
  entityType: InlineEntityType | null;
  entityId: string | null;
  parentChatId: number | null;
  parentMsgId: number | null;
  createdBy: string;
  lastMsgId: number;
  lastActivityAt: string;
  pinnedMsgIds: number[];
  agentContext: Record<string, unknown> | null;
  archivedAt: string | null;
  createdAt: string;
}

export const inlineChatSchema: z.ZodType<InlineChat> = z
  .object({
    chatId: z.number().int().positive(),
    threadNumber: z.number().int().positive().nullable(),
    kind: inlineChatKindSchema,
    dmPairKey: z.string().min(1).max(500).nullable(),
    title: z.string().max(INLINE_TITLE_LIMIT),
    emoji: z.string().min(1).max(32).nullable(),
    isPublic: z.boolean(),
    projectId: inlineId.nullable(),
    entityType: inlineEntityTypeSchema.nullable(),
    entityId: inlineId.nullable(),
    parentChatId: z.number().int().positive().nullable(),
    parentMsgId: z.number().int().positive().nullable(),
    createdBy: inlineId,
    lastMsgId: z.number().int().nonnegative(),
    lastActivityAt: inlineTimestamp,
    pinnedMsgIds: z
      .array(z.number().int().positive())
      .max(INLINE_HISTORY_LIMIT),
    agentContext: z.record(z.string(), z.unknown()).nullable(),
    archivedAt: inlineTimestamp.nullable(),
    createdAt: inlineTimestamp,
  })
  .strict();

export interface InlineDialog {
  chatId: number;
  personId: string;
  role: InlineDialogRole;
  isOpen: boolean;
  needsAttention: boolean;
  unreadMark: boolean;
  readMaxId: number;
  unreadCount: number;
  mentionCount: number;
  followMode: InlineFollowMode;
  folderId: string | null;
  joinedAt: string;
  updatedAt: string;
}

export const inlineDialogSchema: z.ZodType<InlineDialog> = z
  .object({
    chatId: z.number().int().positive(),
    personId: inlineId,
    role: inlineDialogRoleSchema,
    isOpen: z.boolean(),
    needsAttention: z.boolean(),
    unreadMark: z.boolean(),
    readMaxId: z.number().int().nonnegative(),
    unreadCount: z.number().int().nonnegative(),
    mentionCount: z.number().int().nonnegative(),
    followMode: inlineFollowModeSchema,
    folderId: z.string().min(1).max(200).nullable(),
    joinedAt: inlineTimestamp,
    updatedAt: inlineTimestamp,
  })
  .strict();

export interface InlineMessage {
  chatId: number;
  /** Canonical monotonic per-chat id. Optimistic client rows use a negative temporary id. */
  msgId: number;
  clientMsgId: string;
  authorId: string;
  viaAgentId?: string | null;
  viaAgentName?: string | null;
  replyToMsgId?: number | null;
  replyQuote?: string | null;
  subthreadChatId?: number | null;
  text: string;
  blocks?: import("./inline-blocks.js").InlineBlock[] | null;
  reactions: Record<string, string[]>;
  countsAsUnread: boolean;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  /** Client-only outbox state. Never stored by the server. */
  status?: InlineDeliveryStatus;
  /** Client-only marker for a row that has not been acknowledged yet. */
  optimistic?: boolean;
}

export const inlineMessageSchema: z.ZodType<InlineMessage> = z
  .object({
    chatId: z.number().int().positive(),
    msgId: z.number().int(),
    clientMsgId: z.string().min(1).max(200),
    authorId: inlineId,
    viaAgentId: inlineId.nullable().optional(),
    viaAgentName: z.string().min(1).max(200).nullable().optional(),
    replyToMsgId: z.number().int().positive().nullable().optional(),
    replyQuote: z.string().max(2000).nullable().optional(),
    subthreadChatId: z.number().int().positive().nullable().optional(),
    text: z.string().max(INLINE_TEXT_LIMIT),
    blocks: z
      .array(inlineBlockSchema)
      .max(INLINE_BLOCK_LIMIT)
      .nullable()
      .optional(),
    reactions: z.record(z.string(), z.array(inlineId).max(500)),
    countsAsUnread: z.boolean(),
    createdAt: inlineTimestamp,
    editedAt: inlineTimestamp.nullable().optional(),
    deletedAt: inlineTimestamp.nullable().optional(),
    status: inlineDeliveryStatusSchema.optional(),
    optimistic: z.boolean().optional(),
  })
  .strict();

export interface InlineAgentSession {
  chatId: number;
  agentId: string;
  botName: string;
  ownerPersonId: string;
  mode: InlineAgentMode;
  outputMode: InlineAgentOutputMode;
  state: InlineAgentState;
  statusMsgId: number | null;
  workspaceLabel: string | null;
  revision: number;
  updatedAt: string;
}

export const inlineAgentSessionSchema: z.ZodType<InlineAgentSession> = z
  .object({
    chatId: z.number().int().positive(),
    agentId: inlineId,
    botName: z.string().min(1).max(200),
    ownerPersonId: inlineId,
    mode: inlineAgentModeSchema,
    outputMode: inlineAgentOutputModeSchema,
    state: inlineAgentStateSchema,
    statusMsgId: z.number().int().positive().nullable(),
    workspaceLabel: z.string().max(300).nullable(),
    revision: z.number().int().positive(),
    updatedAt: inlineTimestamp,
  })
  .strict();

export interface InlineParticipant {
  chatId: number;
  personId: string;
  name: string;
  initials: string;
  color: string;
  avatarUrl?: string;
  role: InlineDialogRole;
  kind: "person" | "agent";
  agentId?: string;
  agentName?: string;
  joinedAt: string;
}

export const inlineParticipantSchema: z.ZodType<InlineParticipant> = z
  .object({
    chatId: z.number().int().positive(),
    personId: inlineId,
    name: z.string().min(1).max(200),
    initials: z.string().max(8),
    color: z.string().min(1).max(40),
    avatarUrl: z.string().max(2000).optional(),
    role: inlineDialogRoleSchema,
    kind: z.enum(["person", "agent"]),
    agentId: inlineId.optional(),
    agentName: z.string().min(1).max(200).optional(),
    joinedAt: inlineTimestamp,
  })
  .strict();

export interface InlineDirectoryPerson extends InlinePersonRef {
  initials: string;
  color: string;
  avatarUrl?: string;
  title?: string;
  role?: string;
  type?: string;
  active?: boolean;
}

export const inlineDirectoryPersonSchema: z.ZodType<InlineDirectoryPerson> = z
  .object({
    personId: inlineId,
    name: z.string().min(1).max(200),
    initials: z.string().max(8),
    color: z.string().min(1).max(40),
    avatarUrl: z.string().max(2000).optional(),
    title: z.string().max(200).optional(),
    role: z.string().max(80).optional(),
    type: z.string().max(80).optional(),
    active: z.boolean().optional(),
  })
  .strict();

export interface InlineDirectoryAgent {
  agentId: string;
  name: string;
  ownerPersonId: string | null;
  kind: "internal" | "external";
  description?: string;
  available: boolean;
}

export const inlineDirectoryAgentSchema: z.ZodType<InlineDirectoryAgent> = z
  .object({
    agentId: inlineId,
    name: z.string().min(1).max(200),
    ownerPersonId: inlineId.nullable(),
    kind: z.enum(["internal", "external"]),
    description: z.string().max(500).optional(),
    available: z.boolean(),
  })
  .strict();

export interface InlineDirectoryProjectRef {
  projectId: string;
  name: string;
  clientName?: string;
  color?: string;
}

export const inlineDirectoryProjectSchema: z.ZodType<InlineDirectoryProjectRef> =
  z
    .object({
      projectId: inlineId,
      name: z.string().min(1).max(200),
      clientName: z.string().max(200).optional(),
      color: z.string().min(1).max(40).optional(),
    })
    .strict();

export interface InlineDirectory {
  people: InlineDirectoryPerson[];
  agents: InlineDirectoryAgent[];
  projects: InlineDirectoryProjectRef[];
}

export const inlineDirectorySchema: z.ZodType<InlineDirectory> = z
  .object({
    people: z.array(inlineDirectoryPersonSchema).max(5000),
    agents: z.array(inlineDirectoryAgentSchema).max(1000),
    projects: z.array(inlineDirectoryProjectSchema).max(5000),
  })
  .strict();

export const INLINE_SERVER_UPDATE_KINDS = [
  "new_message",
  "edit_message",
  "delete_messages",
  "reaction",
  "chat_info",
  "dialog_state",
  "agent_state",
  "typing",
  "chat_created",
] as const;

export type InlineServerUpdateKind =
  (typeof INLINE_SERVER_UPDATE_KINDS)[number];

export interface InlineDeleteMessagesPayload {
  chatId: number;
  msgIds: number[];
}
export interface InlineTypingPayload {
  chatId: number;
  personId: string;
  name: string;
}

export const inlineDeleteMessagesPayloadSchema: z.ZodType<InlineDeleteMessagesPayload> =
  z
    .object({
      chatId: z.number().int().positive(),
      msgIds: z
        .array(z.number().int().positive())
        .min(1)
        .max(INLINE_HISTORY_LIMIT),
    })
    .strict();

export const inlineTypingPayloadSchema: z.ZodType<InlineTypingPayload> = z
  .object({
    chatId: z.number().int().positive(),
    personId: inlineId,
    name: z.string().min(1).max(200),
  })
  .strict();

/**
 * One journal frame. `chatId` scopes the frame to chat participants;
 * `targetPersonId` scopes personal state such as a dialog to one person.
 * A frame with both set requires both checks to pass.
 */
export interface InlineServerUpdateEnvelope<
  K extends InlineServerUpdateKind,
  P,
> {
  seq: number;
  kind: K;
  chatId: number | null;
  targetPersonId: string | null;
  payload: P;
  createdAt: string;
}

export type InlineServerUpdate =
  | InlineServerUpdateEnvelope<"new_message", InlineMessage>
  | InlineServerUpdateEnvelope<"edit_message", InlineMessage>
  | InlineServerUpdateEnvelope<"delete_messages", InlineDeleteMessagesPayload>
  | InlineServerUpdateEnvelope<"reaction", InlineMessage>
  | InlineServerUpdateEnvelope<"chat_info", InlineChat>
  | InlineServerUpdateEnvelope<"dialog_state", InlineDialog>
  | InlineServerUpdateEnvelope<"agent_state", InlineAgentSession>
  | InlineServerUpdateEnvelope<"typing", InlineTypingPayload>
  | InlineServerUpdateEnvelope<"chat_created", InlineChat>;

const updateEnvelope = {
  seq: inlineSeq,
  chatId: z.number().int().positive().nullable(),
  targetPersonId: inlineId.nullable(),
  createdAt: inlineTimestamp,
};

export const inlineServerUpdateSchema: z.ZodType<InlineServerUpdate> =
  z.discriminatedUnion("kind", [
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("new_message"),
        payload: inlineMessageSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("edit_message"),
        payload: inlineMessageSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("delete_messages"),
        payload: inlineDeleteMessagesPayloadSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("reaction"),
        payload: inlineMessageSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("chat_info"),
        payload: inlineChatSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("dialog_state"),
        payload: inlineDialogSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("agent_state"),
        payload: inlineAgentSessionSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("typing"),
        payload: inlineTypingPayloadSchema,
      })
      .strict(),
    z
      .object({
        ...updateEnvelope,
        kind: z.literal("chat_created"),
        payload: inlineChatSchema,
      })
      .strict(),
  ]);

/* ------------------------------------------------------------------ *
 * RPC contract: POST /api/inline/rpc
 * ------------------------------------------------------------------ */

export const INLINE_RPC_METHODS = [
  "sync.bootstrap",
  "sync.difference",
  "chat.create",
  "chat.spawnSubthread",
  "chat.updateInfo",
  "chat.history",
  "dialog.setState",
  "message.send",
  "message.edit",
  "message.delete",
  "reaction.toggle",
  "action.invoke",
  "agent.configure",
  "chat.typing",
] as const;

export const inlineRpcMethodSchema = z.enum(INLINE_RPC_METHODS);
export type InlineRpcMethod = (typeof INLINE_RPC_METHODS)[number];

/** Mutations require an agent `write` scope. Reads are `sync.*` and `chat.history`. */
export const inlineRpcMutationMethods: ReadonlySet<string> =
  new Set<InlineRpcMethod>([
    "chat.create",
    "chat.spawnSubthread",
    "chat.updateInfo",
    "dialog.setState",
    "message.send",
    "message.edit",
    "message.delete",
    "reaction.toggle",
    "action.invoke",
    "agent.configure",
    "chat.typing",
  ]);

export const inlineSyncBootstrapParamsSchema = z.object({}).strict();
export type InlineSyncBootstrapParams = z.infer<
  typeof inlineSyncBootstrapParamsSchema
>;

export const inlineSyncDifferenceParamsSchema = z
  .object({
    sinceSeq: inlineSeq,
    limit: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
export type InlineSyncDifferenceParams = z.infer<
  typeof inlineSyncDifferenceParamsSchema
>;

const threadCreateSchema = z
  .object({
    kind: z.literal("thread").optional(),
    title: z.string().min(1).max(INLINE_TITLE_LIMIT),
    emoji: z.string().min(1).max(32).nullable().optional(),
    projectId: inlineId.nullable().optional(),
    entityType: inlineEntityTypeSchema.nullable().optional(),
    entityId: inlineId.nullable().optional(),
    isPublic: z.boolean().optional(),
    participantIds: z.array(inlineId).max(200).optional(),
    initialMessage: z.string().min(1).max(INLINE_TEXT_LIMIT).optional(),
  })
  .strict();

const dmCreateSchema = z
  .object({
    kind: z.literal("dm"),
    peerPersonId: inlineId,
  })
  .strict();

export const inlineChatCreateParamsSchema = z.union([
  threadCreateSchema,
  dmCreateSchema,
]);
export type InlineChatCreateParams = z.infer<
  typeof inlineChatCreateParamsSchema
>;

export const inlineChatSpawnSubthreadParamsSchema = z
  .object({
    parentChatId: z.number().int().positive(),
    parentMsgId: z.number().int().positive(),
    title: z.string().min(1).max(INLINE_TITLE_LIMIT).optional(),
  })
  .strict();
export type InlineChatSpawnSubthreadParams = z.infer<
  typeof inlineChatSpawnSubthreadParamsSchema
>;

export const inlineChatUpdateInfoParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    title: z.string().min(1).max(INLINE_TITLE_LIMIT).optional(),
    emoji: z.string().min(1).max(32).nullable().optional(),
    isPublic: z.boolean().optional(),
    projectId: inlineId.nullable().optional(),
    entityType: inlineEntityTypeSchema.nullable().optional(),
    entityId: inlineId.nullable().optional(),
    agentContext: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();
export type InlineChatUpdateInfoParams = z.infer<
  typeof inlineChatUpdateInfoParamsSchema
>;

export const inlineChatHistoryParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    beforeMsgId: z.number().int().positive().optional(),
    afterMsgId: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(INLINE_HISTORY_LIMIT),
  })
  .strict();
export type InlineChatHistoryParams = z.infer<
  typeof inlineChatHistoryParamsSchema
>;

export const inlineDialogSetStateParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    isOpen: z.boolean().optional(),
    unreadMark: z.boolean().optional(),
    followMode: inlineFollowModeSchema.optional(),
    readMaxId: z.number().int().nonnegative().optional(),
  })
  .strict();
export type InlineDialogSetStateParams = z.infer<
  typeof inlineDialogSetStateParamsSchema
>;

export const inlineMessageSendParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    clientMsgId: z.string().min(1).max(200),
    text: z.string().max(INLINE_TEXT_LIMIT),
    blocks: z.array(inlineBlockSchema).max(INLINE_BLOCK_LIMIT).optional(),
    replyToMsgId: z.number().int().positive().optional(),
    countsAsUnread: z.boolean().optional(),
  })
  .strict();
export type InlineMessageSendParams = z.infer<
  typeof inlineMessageSendParamsSchema
>;

export const inlineMessageEditParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    msgId: z.number().int().positive(),
    text: z.string().max(INLINE_TEXT_LIMIT),
    blocks: z.array(inlineBlockSchema).max(INLINE_BLOCK_LIMIT).optional(),
  })
  .strict();
export type InlineMessageEditParams = z.infer<
  typeof inlineMessageEditParamsSchema
>;

export const inlineMessageDeleteParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    msgIds: z
      .array(z.number().int().positive())
      .min(1)
      .max(INLINE_HISTORY_LIMIT),
  })
  .strict();
export type InlineMessageDeleteParams = z.infer<
  typeof inlineMessageDeleteParamsSchema
>;

export const inlineReactionToggleParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    msgId: z.number().int().positive(),
    emoji: z.string().min(1).max(32),
  })
  .strict();
export type InlineReactionToggleParams = z.infer<
  typeof inlineReactionToggleParamsSchema
>;

export const inlineActionInvokeParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    msgId: z.number().int().positive(),
    actionId: z.string().min(1).max(200),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type InlineActionInvokeParams = z.infer<
  typeof inlineActionInvokeParamsSchema
>;

export const inlineAgentConfigureParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
    agentId: inlineId,
    mode: inlineAgentModeSchema,
    outputMode: inlineAgentOutputModeSchema.optional(),
  })
  .strict();
export type InlineAgentConfigureParams = z.infer<
  typeof inlineAgentConfigureParamsSchema
>;

export const inlineChatTypingParamsSchema = z
  .object({
    chatId: z.number().int().positive(),
  })
  .strict();
export type InlineChatTypingParams = z.infer<
  typeof inlineChatTypingParamsSchema
>;

export const inlineSyncBootstrapResultSchema: z.ZodType<InlineSyncBootstrapResult> =
  z
    .object({
      seq: inlineSeq,
      chats: z.array(inlineChatSchema).max(5000),
      dialogs: z.array(inlineDialogSchema).max(5000),
      recentMessagesByChat: z.record(
        z.string(),
        z.array(inlineMessageSchema).max(INLINE_HISTORY_LIMIT),
      ),
      agentSessions: z.array(inlineAgentSessionSchema).max(5000),
      directory: inlineDirectorySchema,
    })
    .strict();

export const inlineSyncDifferenceResultSchema: z.ZodType<InlineSyncDifferenceResult> =
  z
    .object({
      seq: inlineSeq,
      updates: z.array(inlineServerUpdateSchema).max(1000),
      resetRequired: z.boolean().optional(),
    })
    .strict();

export const inlineChatCreateResultSchema: z.ZodType<InlineChatCreateResult> = z
  .object({
    chat: inlineChatSchema,
    dialog: inlineDialogSchema,
    message: inlineMessageSchema.nullable().optional(),
    seq: inlineSeq,
  })
  .strict();

export const inlineChatSpawnSubthreadResultSchema: z.ZodType<InlineChatSpawnSubthreadResult> =
  z
    .object({
      chat: inlineChatSchema,
      dialog: inlineDialogSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineChatUpdateInfoResultSchema: z.ZodType<InlineChatUpdateInfoResult> =
  z
    .object({
      chat: inlineChatSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineChatHistoryResultSchema: z.ZodType<InlineChatHistoryResult> =
  z
    .object({
      chatId: z.number().int().positive(),
      messages: z.array(inlineMessageSchema).max(INLINE_HISTORY_LIMIT),
      hasMore: z.boolean(),
    })
    .strict();

export const inlineDialogSetStateResultSchema: z.ZodType<InlineDialogSetStateResult> =
  z
    .object({
      dialog: inlineDialogSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineMessageSendResultSchema: z.ZodType<InlineMessageSendResult> =
  z
    .object({
      message: inlineMessageSchema,
      seq: inlineSeq,
      replayed: z.boolean().optional(),
    })
    .strict();

export const inlineMessageEditResultSchema: z.ZodType<InlineMessageEditResult> =
  z
    .object({
      message: inlineMessageSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineMessageDeleteResultSchema: z.ZodType<InlineMessageDeleteResult> =
  z
    .object({
      chatId: z.number().int().positive(),
      msgIds: z.array(z.number().int().positive()).max(INLINE_HISTORY_LIMIT),
      seq: inlineSeq,
    })
    .strict();

export const inlineReactionToggleResultSchema: z.ZodType<InlineReactionToggleResult> =
  z
    .object({
      message: inlineMessageSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineActionInvokeResultSchema: z.ZodType<InlineActionInvokeResult> =
  z
    .object({
      message: inlineMessageSchema.nullable(),
      result: z.unknown(),
      seq: inlineSeq,
    })
    .strict();

export const inlineAgentConfigureResultSchema: z.ZodType<InlineAgentConfigureResult> =
  z
    .object({
      session: inlineAgentSessionSchema,
      seq: inlineSeq,
    })
    .strict();

export const inlineChatTypingResultSchema: z.ZodType<InlineChatTypingResult> = z
  .object({
    chatId: z.number().int().positive(),
  })
  .strict();

export interface InlineSyncBootstrapResult {
  seq: number;
  chats: InlineChat[];
  dialogs: InlineDialog[];
  /** Keys are chat IDs serialized as decimal strings, matching JSON object keys. */
  recentMessagesByChat: Record<string, InlineMessage[]>;
  agentSessions: InlineAgentSession[];
  directory: InlineDirectory;
}

export interface InlineSyncDifferenceResult {
  seq: number;
  updates: InlineServerUpdate[];
  resetRequired?: boolean;
}

export interface InlineChatCreateResult {
  chat: InlineChat;
  dialog: InlineDialog;
  message?: InlineMessage | null;
  seq: number;
}

export interface InlineChatSpawnSubthreadResult {
  chat: InlineChat;
  dialog: InlineDialog;
  seq: number;
}
export interface InlineChatUpdateInfoResult {
  chat: InlineChat;
  seq: number;
}
export interface InlineChatHistoryResult {
  chatId: number;
  messages: InlineMessage[];
  hasMore: boolean;
}
export interface InlineDialogSetStateResult {
  dialog: InlineDialog;
  seq: number;
}
export interface InlineMessageSendResult {
  message: InlineMessage;
  seq: number;
  replayed?: boolean;
}
export interface InlineMessageEditResult {
  message: InlineMessage;
  seq: number;
}
export interface InlineMessageDeleteResult {
  chatId: number;
  msgIds: number[];
  seq: number;
}
export interface InlineReactionToggleResult {
  message: InlineMessage;
  seq: number;
}
export interface InlineActionInvokeResult {
  message: InlineMessage | null;
  result: unknown;
  seq: number;
}
export interface InlineAgentConfigureResult {
  session: InlineAgentSession;
  seq: number;
}
export interface InlineChatTypingResult {
  chatId: number;
}

export type InlineRpcParamsMap = {
  "sync.bootstrap": InlineSyncBootstrapParams;
  "sync.difference": InlineSyncDifferenceParams;
  "chat.create": InlineChatCreateParams;
  "chat.spawnSubthread": InlineChatSpawnSubthreadParams;
  "chat.updateInfo": InlineChatUpdateInfoParams;
  "chat.history": InlineChatHistoryParams;
  "dialog.setState": InlineDialogSetStateParams;
  "message.send": InlineMessageSendParams;
  "message.edit": InlineMessageEditParams;
  "message.delete": InlineMessageDeleteParams;
  "reaction.toggle": InlineReactionToggleParams;
  "action.invoke": InlineActionInvokeParams;
  "agent.configure": InlineAgentConfigureParams;
  "chat.typing": InlineChatTypingParams;
};

export type InlineRpcResultMap = {
  "sync.bootstrap": InlineSyncBootstrapResult;
  "sync.difference": InlineSyncDifferenceResult;
  "chat.create": InlineChatCreateResult;
  "chat.spawnSubthread": InlineChatSpawnSubthreadResult;
  "chat.updateInfo": InlineChatUpdateInfoResult;
  "chat.history": InlineChatHistoryResult;
  "dialog.setState": InlineDialogSetStateResult;
  "message.send": InlineMessageSendResult;
  "message.edit": InlineMessageEditResult;
  "message.delete": InlineMessageDeleteResult;
  "reaction.toggle": InlineReactionToggleResult;
  "action.invoke": InlineActionInvokeResult;
  "agent.configure": InlineAgentConfigureResult;
  "chat.typing": InlineChatTypingResult;
};

export const inlineRpcParamsSchemas: {
  readonly [M in InlineRpcMethod]: z.ZodType<InlineRpcParamsMap[M]>;
} = {
  "sync.bootstrap": inlineSyncBootstrapParamsSchema,
  "sync.difference": inlineSyncDifferenceParamsSchema,
  "chat.create": inlineChatCreateParamsSchema,
  "chat.spawnSubthread": inlineChatSpawnSubthreadParamsSchema,
  "chat.updateInfo": inlineChatUpdateInfoParamsSchema,
  "chat.history": inlineChatHistoryParamsSchema,
  "dialog.setState": inlineDialogSetStateParamsSchema,
  "message.send": inlineMessageSendParamsSchema,
  "message.edit": inlineMessageEditParamsSchema,
  "message.delete": inlineMessageDeleteParamsSchema,
  "reaction.toggle": inlineReactionToggleParamsSchema,
  "action.invoke": inlineActionInvokeParamsSchema,
  "agent.configure": inlineAgentConfigureParamsSchema,
  "chat.typing": inlineChatTypingParamsSchema,
};

export const inlineRpcResultSchemas: {
  readonly [M in InlineRpcMethod]: z.ZodType<InlineRpcResultMap[M]>;
} = {
  "sync.bootstrap": inlineSyncBootstrapResultSchema,
  "sync.difference": inlineSyncDifferenceResultSchema,
  "chat.create": inlineChatCreateResultSchema,
  "chat.spawnSubthread": inlineChatSpawnSubthreadResultSchema,
  "chat.updateInfo": inlineChatUpdateInfoResultSchema,
  "chat.history": inlineChatHistoryResultSchema,
  "dialog.setState": inlineDialogSetStateResultSchema,
  "message.send": inlineMessageSendResultSchema,
  "message.edit": inlineMessageEditResultSchema,
  "message.delete": inlineMessageDeleteResultSchema,
  "reaction.toggle": inlineReactionToggleResultSchema,
  "action.invoke": inlineActionInvokeResultSchema,
  "agent.configure": inlineAgentConfigureResultSchema,
  "chat.typing": inlineChatTypingResultSchema,
};

export interface InlineRpcCall {
  id?: string;
  method: InlineRpcMethod;
  params: unknown;
}

export const inlineRpcCallSchema: z.ZodType<InlineRpcCall> = z
  .object({
    id: z.string().min(1).max(120).optional(),
    method: inlineRpcMethodSchema,
    params: z.unknown(),
  })
  .strict();

/** One call or a batch. The batch form is the canonical wire shape. */
export type InlineRpcRequest = { calls: InlineRpcCall[] } | InlineRpcCall;

export const inlineRpcRequestSchema: z.ZodType<InlineRpcRequest> = z.union([
  z
    .object({
      calls: z.array(inlineRpcCallSchema).min(1).max(INLINE_RPC_BATCH_LIMIT),
    })
    .strict(),
  inlineRpcCallSchema,
]);

export interface InlineRpcError {
  message: string;
  code?: string;
  status?: number;
}

export type InlineRpcResult =
  | { id?: string; ok: true; result: unknown }
  | { id?: string; ok: false; error: InlineRpcError };

export interface InlineRpcResponse {
  results: InlineRpcResult[];
  seq: number;
}

export const inlineRpcErrorSchema: z.ZodType<InlineRpcError> = z
  .object({
    message: z.string().min(1).max(2000),
    code: z.string().min(1).max(100).optional(),
    status: z.number().int().min(400).max(599).optional(),
  })
  .strict();

export const inlineRpcCallResultSchema: z.ZodType<InlineRpcResult> =
  z.discriminatedUnion("ok", [
    z
      .object({
        id: z.string().min(1).max(120).optional(),
        ok: z.literal(true),
        result: z.unknown(),
      })
      .strict(),
    z
      .object({
        id: z.string().min(1).max(120).optional(),
        ok: z.literal(false),
        error: inlineRpcErrorSchema,
      })
      .strict(),
  ]);

export const inlineRpcResponseSchema: z.ZodType<InlineRpcResponse> = z
  .object({
    results: z.array(inlineRpcCallResultSchema).max(INLINE_RPC_BATCH_LIMIT),
    seq: inlineSeq,
  })
  .strict();

export function parseInlineRpcParams<M extends InlineRpcMethod>(
  method: M,
  params: unknown,
): InlineRpcParamsMap[M] {
  return inlineRpcParamsSchemas[method].parse(params);
}

export function parseInlineRpcResult<M extends InlineRpcMethod>(
  method: M,
  result: unknown,
): InlineRpcResultMap[M] {
  return inlineRpcResultSchemas[method].parse(result);
}

/** Stable key for the unique 1:1 DM row. Sorting makes `a,b` and `b,a` identical. */
export function dmPairKey(a: string, b: string): string {
  return a <= b ? `${a}:${b}` : `${b}:${a}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolves `@Name` mentions against a directory. Longer names win, and the
 * matched span is masked before shorter names are checked, so `@Maya Chen`
 * does not also mention a person named `Maya`. Duplicate display names are
 * inherently ambiguous and resolve to the first person in stable id order.
 */
export function inlineMentionedPersonIds(
  text: string,
  people: readonly InlinePersonRef[],
): string[] {
  const ordered = people
    .filter((person) => person.name.trim().length > 0)
    .slice()
    .sort((left, right) => {
      const length = right.name.trim().length - left.name.trim().length;
      return length !== 0
        ? length
        : left.personId < right.personId
          ? -1
          : left.personId > right.personId
            ? 1
            : 0;
    });
  let remaining = text;
  const mentioned: string[] = [];
  const seen = new Set<string>();
  for (const person of ordered) {
    if (seen.has(person.personId)) continue;
    const name = person.name.trim().replace(/\s+/g, " ");
    const pattern = new RegExp(
      `(^|[^\\p{L}\\p{N}_.+-])@${escapeRegExp(name).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}_])`,
      "iu",
    );
    const match = pattern.exec(remaining);
    if (!match) continue;
    mentioned.push(person.personId);
    seen.add(person.personId);
    remaining = `${remaining.slice(0, match.index)}${" ".repeat(match[0].length)}${remaining.slice(match.index + match[0].length)}`;
  }
  return mentioned;
}

/** Canonical deep link for a thread, subthread or DM. */
export function inlineChatRoute(
  chat: Pick<InlineChat, "chatId" | "threadNumber">,
): string {
  return chat.threadNumber === null
    ? `#/inline/c/${chat.chatId}`
    : `#/inline/t/${chat.threadNumber}`;
}
