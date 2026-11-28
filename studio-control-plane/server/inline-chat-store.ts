import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  InlineActionButton,
  InlineBlock,
  InlineReferenceEntityType,
} from "../shared/inline-blocks.js";
import {
  InlineDocBuilder,
  validateInlineDocument,
} from "../shared/inline-blocks.js";
import type {
  InlineActionInvokeParams,
  InlineActionInvokeResult,
  InlineAgentConfigureParams,
  InlineAgentConfigureResult,
  InlineAgentOutputMode,
  InlineAgentSession,
  InlineAgentState,
  InlineAgentMode,
  InlineChat,
  InlineChatCreateParams,
  InlineChatCreateResult,
  InlineChatHistoryParams,
  InlineChatHistoryResult,
  InlineChatSpawnSubthreadParams,
  InlineChatSpawnSubthreadResult,
  InlineChatUpdateInfoParams,
  InlineChatUpdateInfoResult,
  InlineDeleteMessagesPayload,
  InlineDialog,
  InlineDialogSetStateParams,
  InlineDialogSetStateResult,
  InlineDirectory,
  InlineDirectoryAgent,
  InlineDirectoryPerson,
  InlineDirectoryProjectRef,
  InlineMessage,
  InlineMessageDeleteParams,
  InlineMessageDeleteResult,
  InlineMessageEditParams,
  InlineMessageEditResult,
  InlineMessageSendParams,
  InlineMessageSendResult,
  InlinePersonRef,
  InlineReactionToggleParams,
  InlineReactionToggleResult,
  InlineServerUpdate,
  InlineServerUpdateKind,
  InlineSyncBootstrapResult,
  InlineSyncDifferenceParams,
  InlineSyncDifferenceResult,
  InlineTypingPayload,
} from "../shared/inline-types.js";
import {
  dmPairKey,
  INLINE_TEXT_LIMIT,
  inlineMentionedPersonIds,
} from "../shared/inline-types.js";
import { canAccessFinance } from "../shared/permissions.js";
import type { Person, StudioState } from "../shared/types.js";
import { canProject, DomainError, manages, visibleState } from "./domain.js";
import { personAvatarUrl, personDisplayName } from "./team-profiles.js";

/**
 * Durable storage for Inline Chat. Chat history never enters the workspace JSON
 * blob; every statement is prepared once so RPC writes stay inside the WAL
 * budget. All authority checks read the raw studio state and mirror
 * `visibleState` scoping through `canProject` plus dialog membership.
 */

const BOOTSTRAP_MESSAGE_LIMIT = 30;
const DEFAULT_DIFFERENCE_LIMIT = 500;

type ChatRow = {
  chat_id: number;
  thread_number: number | null;
  kind: "thread" | "subthread" | "dm";
  dm_pair_key: string | null;
  title: string;
  emoji: string | null;
  is_public: number;
  project_id: string | null;
  entity_type: string | null;
  entity_id: string | null;
  parent_chat_id: number | null;
  parent_msg_id: number | null;
  created_by: string;
  last_msg_id: number;
  last_activity_at: number;
  pinned_msg_ids: string;
  agent_context: string | null;
  archived_at: number | null;
  created_at: number;
};
type DialogRow = {
  chat_id: number;
  person_id: string;
  role: "owner" | "member";
  is_open: number;
  needs_attention: number;
  unread_mark: number;
  read_max_id: number;
  unread_count: number;
  mention_count: number;
  follow_mode: "all" | "mentions" | "muted";
  folder_id: string | null;
  joined_at: number;
  updated_at: number;
};
type MessageRow = {
  chat_id: number;
  msg_id: number;
  client_msg_id: string;
  author_id: string;
  via_agent_id: string | null;
  via_agent_name: string | null;
  reply_to_msg_id: number | null;
  reply_quote: string | null;
  subthread_chat_id: number | null;
  text: string;
  blocks_json: string | null;
  reactions_json: string;
  counts_as_unread: number;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
};
type AgentSessionRow = {
  chat_id: number;
  agent_id: string;
  bot_name: string;
  owner_person_id: string;
  mode: InlineAgentMode;
  output_mode: InlineAgentOutputMode;
  state: InlineAgentState;
  status_msg_id: number | null;
  workspace_label: string | null;
  revision: number;
  updated_at: number;
};
type UpdateRow = {
  seq: number;
  chat_id: number | null;
  target_person_id: string | null;
  kind: string;
  payload_json: string;
  created_at: number;
};

export interface InlineAgentSender {
  id: string;
  name: string;
}
export interface InlineMessageEvent {
  message: InlineMessage;
  chat: InlineChat;
  actor: Person;
}
export interface InlineAgentMessageInput {
  chatId: number;
  agentId: string;
  botName: string;
  ownerPersonId: string;
  text: string;
  blocks?: InlineBlock[];
  countsAsUnread?: boolean;
}
export interface InlineAgentEditInput {
  chatId: number;
  agentId: string;
  msgId: number;
  text: string;
  blocks?: InlineBlock[];
}
export interface InlineAgentStateInput {
  chatId: number;
  agentId: string;
  botName: string;
  ownerPersonId: string;
  mode?: InlineAgentMode;
  outputMode?: InlineAgentOutputMode;
  state?: InlineAgentState;
  statusMsgId?: number | null;
}
export interface InlineChatStoreOptions {
  db: DatabaseSync;
  read: () => StudioState;
  now: () => Date;
  demo: boolean;
}
export type InlineUpdateListener = (update: InlineServerUpdate) => void;

const iso = (ms: number) => new Date(ms).toISOString();
const int = (value: number | bigint) => Number(value);

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function parseBlocks(value: string | null): InlineBlock[] | null {
  const parsed = parseJson<unknown>(value);
  return Array.isArray(parsed) ? (parsed as InlineBlock[]) : null;
}

function parseReactions(value: string): Record<string, string[]> {
  const parsed = parseJson<Record<string, string[]>>(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed;
}

function excerpt(text: string, limit = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "Subthread";
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
}

/** `@everyone` is a broadcast mention that never names a person row. */
const everyoneMention = /(^|[^\p{L}\p{N}_.+-])@everyone(?![\p{L}\p{N}_])/iu;

export function createInlineChatStore(options: InlineChatStoreOptions) {
  const { db, read, now, demo } = options;

  db.exec(`
CREATE TABLE IF NOT EXISTS helm_inline_chats (
  chat_id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_number INTEGER UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('thread', 'subthread', 'dm')),
  dm_pair_key TEXT UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  emoji TEXT,
  is_public INTEGER NOT NULL DEFAULT 1,
  project_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  parent_chat_id INTEGER REFERENCES helm_inline_chats(chat_id),
  parent_msg_id INTEGER,
  created_by TEXT NOT NULL,
  last_msg_id INTEGER NOT NULL DEFAULT 0,
  last_activity_at INTEGER NOT NULL,
  pinned_msg_ids TEXT NOT NULL DEFAULT '[]',
  agent_context TEXT,
  archived_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS helm_inline_chats_project ON helm_inline_chats(project_id, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS helm_inline_chats_entity ON helm_inline_chats(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS helm_inline_chats_parent ON helm_inline_chats(parent_chat_id, parent_msg_id);

CREATE TABLE IF NOT EXISTS helm_inline_dialogs (
  chat_id INTEGER NOT NULL REFERENCES helm_inline_chats(chat_id) ON DELETE CASCADE,
  person_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  is_open INTEGER NOT NULL DEFAULT 1,
  needs_attention INTEGER NOT NULL DEFAULT 0,
  unread_mark INTEGER NOT NULL DEFAULT 0,
  read_max_id INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  mention_count INTEGER NOT NULL DEFAULT 0,
  follow_mode TEXT NOT NULL DEFAULT 'all',
  folder_id TEXT,
  joined_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, person_id)
);
CREATE INDEX IF NOT EXISTS helm_inline_dialogs_person ON helm_inline_dialogs(person_id, is_open, needs_attention, updated_at DESC);

CREATE TABLE IF NOT EXISTS helm_inline_agent_sessions (
  chat_id INTEGER NOT NULL REFERENCES helm_inline_chats(chat_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  owner_person_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'mentioned_only' CHECK(mode IN ('active', 'mentioned_only', 'observer')),
  output_mode TEXT NOT NULL DEFAULT 'detailed' CHECK(output_mode IN ('detailed', 'compact', 'final_only')),
  state TEXT NOT NULL DEFAULT 'idle' CHECK(state IN ('idle', 'working', 'waiting_input', 'error')),
  status_msg_id INTEGER,
  workspace_label TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, agent_id)
);

CREATE TABLE IF NOT EXISTS helm_inline_messages (
  chat_id INTEGER NOT NULL REFERENCES helm_inline_chats(chat_id) ON DELETE CASCADE,
  msg_id INTEGER NOT NULL,
  client_msg_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  via_agent_id TEXT,
  via_agent_name TEXT,
  reply_to_msg_id INTEGER,
  reply_quote TEXT,
  subthread_chat_id INTEGER,
  text TEXT NOT NULL,
  blocks_json TEXT,
  reactions_json TEXT NOT NULL DEFAULT '{}',
  counts_as_unread INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  PRIMARY KEY (chat_id, msg_id),
  UNIQUE (chat_id, author_id, client_msg_id)
);
CREATE INDEX IF NOT EXISTS helm_inline_messages_created ON helm_inline_messages(chat_id, created_at DESC);

CREATE TABLE IF NOT EXISTS helm_inline_updates (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER,
  target_person_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS helm_inline_updates_seq ON helm_inline_updates(seq, chat_id, target_person_id);
`);

  const q = {
    chatById: db.prepare("SELECT * FROM helm_inline_chats WHERE chat_id=?"),
    chatByDmKey: db.prepare(
      "SELECT * FROM helm_inline_chats WHERE dm_pair_key=?",
    ),
    chatByParent: db.prepare(
      "SELECT * FROM helm_inline_chats WHERE parent_chat_id=? AND parent_msg_id=?",
    ),
    allChats: db.prepare("SELECT * FROM helm_inline_chats ORDER BY chat_id"),
    nextThreadNumber: db.prepare(
      "SELECT COALESCE(MAX(thread_number),0)+1 AS n FROM helm_inline_chats",
    ),
    insertChat: db.prepare(`INSERT INTO helm_inline_chats
      (thread_number,kind,dm_pair_key,title,emoji,is_public,project_id,entity_type,entity_id,parent_chat_id,parent_msg_id,
       created_by,last_msg_id,last_activity_at,pinned_msg_ids,agent_context,archived_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    updateChatActivity: db.prepare(
      "UPDATE helm_inline_chats SET last_msg_id=?, last_activity_at=? WHERE chat_id=?",
    ),
    updateChatInfo: db.prepare(
      `UPDATE helm_inline_chats SET title=?, emoji=?, is_public=?, project_id=?, entity_type=?, entity_id=?, agent_context=? WHERE chat_id=?`,
    ),
    countChats: db.prepare("SELECT COUNT(*) AS n FROM helm_inline_chats"),

    dialogByKey: db.prepare(
      "SELECT * FROM helm_inline_dialogs WHERE chat_id=? AND person_id=?",
    ),
    dialogsByPerson: db.prepare(
      "SELECT * FROM helm_inline_dialogs WHERE person_id=? ORDER BY chat_id",
    ),
    dialogsByChat: db.prepare(
      "SELECT * FROM helm_inline_dialogs WHERE chat_id=? ORDER BY person_id",
    ),
    insertDialog: db.prepare(`INSERT INTO helm_inline_dialogs
      (chat_id,person_id,role,is_open,needs_attention,unread_mark,read_max_id,unread_count,mention_count,follow_mode,folder_id,joined_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    openDialogForSender: db.prepare(`INSERT INTO helm_inline_dialogs
      (chat_id,person_id,role,is_open,needs_attention,unread_mark,read_max_id,unread_count,mention_count,follow_mode,folder_id,joined_at,updated_at)
      VALUES (?,?,'member',1,0,0,?,0,0,'all',NULL,?,?)
      ON CONFLICT(chat_id,person_id) DO UPDATE SET
        is_open=1, needs_attention=0, read_max_id=excluded.read_max_id, unread_count=0, mention_count=0, updated_at=excluded.updated_at`),
    openDialog: db.prepare(
      "UPDATE helm_inline_dialogs SET is_open=1, updated_at=? WHERE chat_id=? AND person_id=?",
    ),
    bumpOtherDialog: db.prepare(`UPDATE helm_inline_dialogs SET
      unread_count=unread_count+?, mention_count=mention_count+?, needs_attention=CASE WHEN ?=1 THEN 1 ELSE needs_attention END,
      is_open=CASE WHEN ?=1 THEN 1 ELSE is_open END, updated_at=? WHERE chat_id=? AND person_id=?`),
    setDialogState: db.prepare(`UPDATE helm_inline_dialogs SET
      is_open=?, needs_attention=?, unread_mark=?, read_max_id=?, unread_count=?, mention_count=?, follow_mode=?, updated_at=?
      WHERE chat_id=? AND person_id=?`),
    markDialogsRead: db.prepare(
      `UPDATE helm_inline_dialogs SET read_max_id=?, unread_count=0, mention_count=0, needs_attention=0, unread_mark=0 WHERE chat_id=?`,
    ),

    messageByClient: db.prepare(
      "SELECT * FROM helm_inline_messages WHERE chat_id=? AND author_id=? AND client_msg_id=?",
    ),
    messageById: db.prepare(
      "SELECT * FROM helm_inline_messages WHERE chat_id=? AND msg_id=?",
    ),
    messagesTail: db.prepare(
      "SELECT * FROM helm_inline_messages WHERE chat_id=? ORDER BY msg_id DESC LIMIT ?",
    ),
    messagesBefore: db.prepare(
      "SELECT * FROM helm_inline_messages WHERE chat_id=? AND msg_id<? ORDER BY msg_id DESC LIMIT ?",
    ),
    messagesAfter: db.prepare(
      "SELECT * FROM helm_inline_messages WHERE chat_id=? AND msg_id>? ORDER BY msg_id ASC LIMIT ?",
    ),
    insertMessage: db.prepare(`INSERT INTO helm_inline_messages
      (chat_id,msg_id,client_msg_id,author_id,via_agent_id,via_agent_name,reply_to_msg_id,reply_quote,subthread_chat_id,text,blocks_json,reactions_json,counts_as_unread,created_at,edited_at,deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    updateMessageEdit: db.prepare(
      "UPDATE helm_inline_messages SET text=?, blocks_json=?, edited_at=? WHERE chat_id=? AND msg_id=?",
    ),
    updateMessageDelete: db.prepare(
      "UPDATE helm_inline_messages SET text='', blocks_json=NULL, reactions_json='{}', deleted_at=? WHERE chat_id=? AND msg_id=?",
    ),
    updateMessageReactions: db.prepare(
      "UPDATE helm_inline_messages SET reactions_json=? WHERE chat_id=? AND msg_id=?",
    ),
    updateMessageSubthread: db.prepare(
      "UPDATE helm_inline_messages SET subthread_chat_id=? WHERE chat_id=? AND msg_id=?",
    ),

    agentSessionByKey: db.prepare(
      "SELECT * FROM helm_inline_agent_sessions WHERE chat_id=? AND agent_id=?",
    ),
    allAgentSessions: db.prepare(
      "SELECT * FROM helm_inline_agent_sessions ORDER BY chat_id, agent_id",
    ),
    insertAgentSession: db.prepare(`INSERT INTO helm_inline_agent_sessions
      (chat_id,agent_id,bot_name,owner_person_id,mode,output_mode,state,status_msg_id,workspace_label,revision,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
    updateAgentSession: db.prepare(`UPDATE helm_inline_agent_sessions SET
      bot_name=?, owner_person_id=?, mode=?, output_mode=?, state=?, status_msg_id=?, workspace_label=?, revision=?, updated_at=?
      WHERE chat_id=? AND agent_id=?`),

    insertUpdate: db.prepare(
      "INSERT INTO helm_inline_updates (chat_id,target_person_id,kind,payload_json,created_at) VALUES (?,?,?,?,?)",
    ),
    updatesAfter: db.prepare(
      "SELECT * FROM helm_inline_updates WHERE seq>? ORDER BY seq ASC LIMIT ?",
    ),
    maxSeq: db.prepare(
      "SELECT COALESCE(MAX(seq),0) AS seq FROM helm_inline_updates",
    ),
    updateSeqForMessage: db.prepare(
      "SELECT seq FROM helm_inline_updates WHERE chat_id=? AND kind='new_message' AND json_extract(payload_json,'$.msgId')=? ORDER BY seq ASC LIMIT 1",
    ),
  };

  const updateListeners = new Set<InlineUpdateListener>();
  const messageListeners = new Set<(event: InlineMessageEvent) => void>();

  function chatRow(row: ChatRow | undefined): ChatRow {
    if (!row)
      throw new DomainError(
        404,
        "This conversation is not available.",
        "INLINE_CHAT_NOT_FOUND",
      );
    return row;
  }
  function getChat(chatId: number): ChatRow | undefined {
    return q.chatById.get(chatId) as ChatRow | undefined;
  }
  function dialogRow(chatId: number, personId: string): DialogRow | undefined {
    return q.dialogByKey.get(chatId, personId) as DialogRow | undefined;
  }
  function isParticipant(chatId: number, personId: string): boolean {
    return !!dialogRow(chatId, personId);
  }
  function currentSeq(): number {
    return int((q.maxSeq.get() as { seq: number | bigint }).seq);
  }

  function toChat(row: ChatRow): InlineChat {
    const pinned = parseJson<unknown>(row.pinned_msg_ids);
    return {
      chatId: row.chat_id,
      threadNumber: row.thread_number,
      kind: row.kind,
      dmPairKey: row.dm_pair_key,
      title: row.title,
      emoji: row.emoji,
      isPublic: row.is_public === 1,
      projectId: row.project_id,
      entityType: row.entity_type as InlineChat["entityType"],
      entityId: row.entity_id,
      parentChatId: row.parent_chat_id,
      parentMsgId: row.parent_msg_id,
      createdBy: row.created_by,
      lastMsgId: row.last_msg_id,
      lastActivityAt: iso(row.last_activity_at),
      pinnedMsgIds: Array.isArray(pinned)
        ? pinned.filter((id): id is number => typeof id === "number")
        : [],
      agentContext: parseJson<Record<string, unknown>>(row.agent_context),
      archivedAt: row.archived_at === null ? null : iso(row.archived_at),
      createdAt: iso(row.created_at),
    };
  }
  function toDialog(row: DialogRow): InlineDialog {
    return {
      chatId: row.chat_id,
      personId: row.person_id,
      role: row.role,
      isOpen: row.is_open === 1,
      needsAttention: row.needs_attention === 1,
      unreadMark: row.unread_mark === 1,
      readMaxId: row.read_max_id,
      unreadCount: row.unread_count,
      mentionCount: row.mention_count,
      followMode: row.follow_mode,
      folderId: row.folder_id,
      joinedAt: iso(row.joined_at),
      updatedAt: iso(row.updated_at),
    };
  }
  function toAgentSession(row: AgentSessionRow): InlineAgentSession {
    return {
      chatId: row.chat_id,
      agentId: row.agent_id,
      botName: row.bot_name,
      ownerPersonId: row.owner_person_id,
      mode: row.mode,
      outputMode: row.output_mode,
      state: row.state,
      statusMsgId: row.status_msg_id,
      workspaceLabel: row.workspace_label,
      revision: row.revision,
      updatedAt: iso(row.updated_at),
    };
  }

  function canReadReference(
    state: StudioState,
    actor: Person,
    entityType: InlineReferenceEntityType,
    entityId: string,
  ): boolean {
    if (
      actor.type === "Contractor" &&
      (entityType === "change_set" || entityType === "agent_run")
    )
      return false;
    switch (entityType) {
      case "project":
        return (
          state.projects.some((project) => project.id === entityId) &&
          canProject(actor, entityId)
        );
      case "assignment": {
        const assignment = state.assignments.find(
          (item) => item.id === entityId,
        );
        return !!assignment && canProject(actor, assignment.projectId);
      }
      case "deliverable": {
        const deliverable = state.deliverables.find(
          (item) => item.id === entityId,
        );
        return !!deliverable && canProject(actor, deliverable.projectId);
      }
      case "proposal":
        return (
          canAccessFinance(actor) &&
          (state.proposals ?? []).some((proposal) => proposal.id === entityId)
        );
      case "change_set":
        return actor.type !== "Contractor";
      case "agent_run":
        return actor.type !== "Contractor";
    }
  }

  function redactBlocksInPlace(
    state: StudioState,
    actor: Person,
    blocks: InlineBlock[],
  ): void {
    for (const block of blocks) {
      if (block.type === "helm_ref") {
        if (!canReadReference(state, actor, block.entityType, block.entityId)) {
          block.label = "Private record";
          delete block.meta;
        }
      } else if (block.type === "disclosure")
        redactBlocksInPlace(state, actor, block.children);
    }
  }

  function toMessage(
    row: MessageRow,
    state: StudioState | null,
    actor: Person | null,
  ): InlineMessage {
    const deleted = row.deleted_at !== null;
    let blocks = deleted ? null : parseBlocks(row.blocks_json);
    if (blocks && state && actor) {
      blocks = structuredClone(blocks);
      redactBlocksInPlace(state, actor, blocks);
    }
    return {
      chatId: row.chat_id,
      msgId: row.msg_id,
      clientMsgId: row.client_msg_id,
      authorId: row.author_id,
      viaAgentId: row.via_agent_id,
      viaAgentName: row.via_agent_name,
      replyToMsgId: row.reply_to_msg_id,
      replyQuote: row.reply_quote,
      subthreadChatId: row.subthread_chat_id,
      text: deleted ? "" : row.text,
      blocks,
      reactions: deleted ? {} : parseReactions(row.reactions_json),
      countsAsUnread: row.counts_as_unread === 1,
      createdAt: iso(row.created_at),
      editedAt: row.edited_at === null ? null : iso(row.edited_at),
      deletedAt: row.deleted_at === null ? null : iso(row.deleted_at),
    };
  }

  /** Mirrors visibleState scoping for chats, without cloning the whole studio. */
  function canSeeChatRow(actor: Person, chat: ChatRow): boolean {
    if (actor.active === false) return false;
    const participant = isParticipant(chat.chat_id, actor.id);
    if (chat.kind === "dm") return participant;
    if (chat.project_id !== null) {
      if (!canProject(actor, chat.project_id)) return false;
      return chat.is_public === 1 || participant;
    }
    if (actor.type === "Contractor") return false;
    return chat.is_public === 1 || participant;
  }
  function canSeeChat(actor: Person, chatId: number | InlineChat): boolean {
    const row =
      typeof chatId === "number" ? getChat(chatId) : getChat(chatId.chatId);
    return !!row && canSeeChatRow(actor, row);
  }
  function assertVisibleChat(actor: Person, chatId: number): ChatRow {
    const row = chatRow(getChat(chatId));
    if (canSeeChatRow(actor, row)) return row;
    if (
      row.kind !== "dm" &&
      row.project_id !== null &&
      !canProject(actor, row.project_id)
    ) {
      throw new DomainError(
        403,
        "You do not have access to this project thread.",
        "INLINE_PROJECT_FORBIDDEN",
      );
    }
    if (
      row.kind !== "dm" &&
      row.project_id === null &&
      actor.type === "Contractor"
    ) {
      throw new DomainError(
        403,
        "Contractors cannot open studio-wide threads.",
        "INLINE_STUDIO_THREAD_FORBIDDEN",
      );
    }
    throw new DomainError(
      404,
      "This conversation is not available.",
      "INLINE_CHAT_NOT_FOUND",
    );
  }

  function updateFromRow(row: UpdateRow): InlineServerUpdate {
    return {
      seq: row.seq,
      kind: row.kind as InlineServerUpdateKind,
      chatId: row.chat_id,
      targetPersonId: row.target_person_id,
      payload: JSON.parse(row.payload_json),
      createdAt: iso(row.created_at),
    } as InlineServerUpdate;
  }

  function updateHasBlocks(update: InlineServerUpdate): boolean {
    return (
      (update.kind === "new_message" ||
        update.kind === "edit_message" ||
        update.kind === "reaction") &&
      !!update.payload.blocks?.length
    );
  }

  function visibleUpdate(
    actor: Person,
    update: InlineServerUpdate,
    cache = new Map<number, boolean>(),
  ): boolean {
    if (update.targetPersonId !== null && update.targetPersonId !== actor.id)
      return false;
    if (update.chatId === null) return update.targetPersonId !== null;
    let visible = cache.get(update.chatId);
    if (visible === undefined) {
      visible = canSeeChat(actor, update.chatId);
      cache.set(update.chatId, visible);
    }
    return visible;
  }

  function appendUpdate(
    out: InlineServerUpdate[],
    chatId: number | null,
    targetPersonId: string | null,
    kind: InlineServerUpdateKind,
    payload: unknown,
    at: number,
  ): InlineServerUpdate {
    const info = q.insertUpdate.run(
      chatId,
      targetPersonId,
      kind,
      JSON.stringify(payload),
      at,
    );
    const update = {
      seq: int(info.lastInsertRowid),
      kind,
      chatId,
      targetPersonId,
      payload,
      createdAt: iso(at),
    } as InlineServerUpdate;
    out.push(update);
    return update;
  }

  function publish(
    updates: InlineServerUpdate[],
    events: InlineMessageEvent[] = [],
  ): void {
    for (const update of updates)
      for (const listener of updateListeners) {
        try {
          listener(update);
        } catch {
          /* a broken stream must not fail the commit */
        }
      }
    for (const event of events)
      for (const listener of messageListeners) {
        try {
          listener(event);
        } catch {
          /* the agent bridge owns its own retries */
        }
      }
  }

  /** One synchronous WAL transaction; listeners only ever see committed state. */
  function commit<T>(
    work: (out: InlineServerUpdate[], events: InlineMessageEvent[]) => T,
  ): T {
    db.exec("BEGIN IMMEDIATE");
    const out: InlineServerUpdate[] = [],
      events: InlineMessageEvent[] = [];
    let result: T;
    try {
      result = work(out, events);
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* the original error wins */
      }
      throw error;
    }
    publish(out, events);
    return result;
  }

  function visiblePeople(state: StudioState, actor: Person): Person[] {
    if (actor.type === "Contractor") {
      const permitted = new Set(actor.projectIds);
      const sharedIds = new Set<string>();
      for (const project of state.projects)
        if (permitted.has(project.id))
          for (const personId of project.memberIds) sharedIds.add(personId);
      return state.people.filter(
        (person) =>
          person.active !== false &&
          (person.id === actor.id ||
            sharedIds.has(person.id) ||
            person.projectIds.some((id) => permitted.has(id))),
      );
    }
    return state.people.filter((person) => person.active !== false);
  }

  function directoryFor(state: StudioState, actor: Person): InlineDirectory {
    const scoped = visibleState(state, actor);
    const people: InlineDirectoryPerson[] = scoped.people
      .filter((person) => person.active !== false)
      .map((person) => {
        const name = personDisplayName(person);
        const initials =
          name === person.name
            ? person.initials
            : name
                .split(/\s+/)
                .slice(0, 2)
                .map((word) => Array.from(word)[0] ?? "")
                .join("")
                .toUpperCase();
        const avatarUrl = personAvatarUrl(person);
        return {
          personId: person.id,
          name,
          initials,
          color: person.color,
          ...(avatarUrl ? { avatarUrl } : {}),
          ...(person.title ? { title: person.title } : {}),
          role: person.role,
          type: person.type,
          active: person.active !== false,
        };
      });
    const agents: InlineDirectoryAgent[] = [
      {
        agentId: "ask-helm",
        name: "Ask Helm",
        ownerPersonId: null,
        kind: "internal",
        description: "Helm’s built-in studio assistant.",
        available: true,
      },
    ];
    const seen = new Set(["ask-helm"]);
    for (const row of q.allAgentSessions.all() as unknown as AgentSessionRow[]) {
      if (seen.has(row.agent_id)) continue;
      const chat = getChat(row.chat_id);
      if (!chat || !canSeeChatRow(actor, chat)) continue;
      seen.add(row.agent_id);
      agents.push({
        agentId: row.agent_id,
        name: row.bot_name,
        ownerPersonId: row.owner_person_id,
        kind: "external",
        description: "Connected studio agent.",
        available: true,
      });
    }
    const projects: InlineDirectoryProjectRef[] = scoped.projects.map(
      (project) => {
        const client = scoped.organizations.find(
          (organization) => organization.id === project.clientId,
        );
        return {
          projectId: project.id,
          name: project.name,
          ...(client ? { clientName: client.name } : {}),
          color: project.color,
        };
      },
    );
    return { people, agents, projects };
  }

  function assertActive(actor: Person): void {
    if (actor.active === false)
      throw new DomainError(
        403,
        "This account is inactive.",
        "INLINE_ACCOUNT_INACTIVE",
      );
  }

  function participantAllowed(
    state: StudioState,
    actor: Person,
    person: Person,
    projectId: string | null,
  ): boolean {
    if (person.active === false) return false;
    if (actor.type !== "Contractor") return true;
    if (projectId === null) return false;
    const project = state.projects.find((item) => item.id === projectId);
    return (
      person.projectIds.includes(projectId) ||
      !!project?.memberIds.includes(person.id)
    );
  }

  function resolveProject(
    state: StudioState,
    actor: Person,
    projectId: string | null,
  ): void {
    if (projectId === null) return;
    const project = state.projects.find((item) => item.id === projectId);
    if (!project)
      throw new DomainError(
        422,
        "Choose a project that exists.",
        "INLINE_PROJECT_UNKNOWN",
      );
    if (!canProject(actor, projectId))
      throw new DomainError(
        403,
        "You do not have access to that project.",
        "INLINE_PROJECT_FORBIDDEN",
      );
  }

  /**
   * Validates and normalizes the entity link. Assignment and deliverable links
   * derive their project so the chat can never drift from the record's scope.
   */
  function resolveEntityLink(
    state: StudioState,
    actor: Person,
    projectId: string | null,
    entityType: InlineChat["entityType"],
    entityId: string | null,
  ): {
    projectId: string | null;
    entityType: InlineChat["entityType"];
    entityId: string | null;
  } {
    if (entityType === null) {
      if (entityId !== null)
        throw new DomainError(
          422,
          "Choose an entity type for that link.",
          "INLINE_ENTITY_MISMATCH",
        );
      resolveProject(state, actor, projectId);
      return { projectId, entityType: null, entityId: null };
    }
    if (!entityId)
      throw new DomainError(
        422,
        "Choose a record to link.",
        "INLINE_ENTITY_MISMATCH",
      );
    let resolvedProject = projectId;
    switch (entityType) {
      case "project": {
        const project = state.projects.find((item) => item.id === entityId);
        if (!project)
          throw new DomainError(
            422,
            "Choose a project that exists.",
            "INLINE_ENTITY_MISMATCH",
          );
        if (projectId !== null && projectId !== entityId)
          throw new DomainError(
            422,
            "The linked project does not match this conversation.",
            "INLINE_ENTITY_MISMATCH",
          );
        resolvedProject = entityId;
        break;
      }
      case "assignment": {
        const assignment = state.assignments.find(
          (item) => item.id === entityId,
        );
        if (!assignment)
          throw new DomainError(
            422,
            "Choose an assignment that exists.",
            "INLINE_ENTITY_MISMATCH",
          );
        if (projectId !== null && projectId !== assignment.projectId)
          throw new DomainError(
            422,
            "The assignment belongs to another project.",
            "INLINE_ENTITY_MISMATCH",
          );
        resolvedProject = assignment.projectId;
        break;
      }
      case "deliverable": {
        const deliverable = state.deliverables.find(
          (item) => item.id === entityId,
        );
        if (!deliverable)
          throw new DomainError(
            422,
            "Choose a deliverable that exists.",
            "INLINE_ENTITY_MISMATCH",
          );
        if (projectId !== null && projectId !== deliverable.projectId)
          throw new DomainError(
            422,
            "The deliverable belongs to another project.",
            "INLINE_ENTITY_MISMATCH",
          );
        resolvedProject = deliverable.projectId;
        break;
      }
      case "proposal": {
        if (!canAccessFinance(actor))
          throw new DomainError(
            403,
            "Proposals require financial access.",
            "INLINE_FINANCE_REQUIRED",
          );
        if (
          !(state.proposals ?? []).some((proposal) => proposal.id === entityId)
        )
          throw new DomainError(
            422,
            "Choose a proposal that exists.",
            "INLINE_ENTITY_MISMATCH",
          );
        break;
      }
    }
    resolveProject(state, actor, resolvedProject);
    return { projectId: resolvedProject, entityType, entityId };
  }

  function validateBlocks(
    text: string,
    blocks: InlineBlock[] | undefined | null,
  ): string | null {
    if (text.length > INLINE_TEXT_LIMIT)
      throw new DomainError(
        422,
        "This message is too long.",
        "INLINE_TEXT_TOO_LONG",
      );
    const list = blocks ?? [];
    try {
      validateInlineDocument(text, list);
    } catch (error) {
      throw new DomainError(
        422,
        error instanceof Error
          ? error.message
          : "Check the message formatting and try again.",
        "INLINE_BLOCKS_INVALID",
      );
    }
    return list.length > 0 ? JSON.stringify(list) : null;
  }

  function mentionedPeople(
    state: StudioState,
    actor: Person,
    text: string,
  ): Set<string> {
    const refs: InlinePersonRef[] = visiblePeople(state, actor).map(
      (person) => ({ personId: person.id, name: personDisplayName(person) }),
    );
    const matched = new Set(inlineMentionedPersonIds(text, refs));
    if (everyoneMention.test(text))
      for (const ref of refs) matched.add(ref.personId);
    return matched;
  }

  interface MessageInsertInput {
    chat: ChatRow;
    state: StudioState;
    authorId: string;
    senderPersonId: string;
    clientMsgId: string;
    text: string;
    blocks: InlineBlock[] | undefined;
    countsAsUnread: boolean;
    replyToMsgId?: number | null;
    viaAgentId?: string | null;
    viaAgentName?: string | null;
    at: number;
    emitEvent: (
      message: InlineMessage,
      chat: InlineChat,
      actor: Person,
    ) => void;
  }

  function insertMessageTx(
    out: InlineServerUpdate[],
    input: MessageInsertInput,
  ): InlineMessage {
    const { chat, state, at } = input;
    const blocksJson = validateBlocks(input.text, input.blocks);
    let replyQuote: string | null = null;
    if (input.replyToMsgId !== undefined && input.replyToMsgId !== null) {
      const reply = q.messageById.get(chat.chat_id, input.replyToMsgId) as
        | MessageRow
        | undefined;
      if (!reply)
        throw new DomainError(
          404,
          "The message you replied to is not available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      replyQuote = reply.deleted_at !== null ? null : reply.text.slice(0, 2000);
    }
    const msgId = chat.last_msg_id + 1;
    q.insertMessage.run(
      chat.chat_id,
      msgId,
      input.clientMsgId,
      input.authorId,
      input.viaAgentId ?? null,
      input.viaAgentName ?? null,
      input.replyToMsgId ?? null,
      replyQuote,
      null,
      input.text,
      blocksJson,
      "{}",
      input.countsAsUnread ? 1 : 0,
      at,
      null,
      null,
    );
    q.updateChatActivity.run(msgId, at, chat.chat_id);
    chat.last_msg_id = msgId;
    chat.last_activity_at = at;

    q.openDialogForSender.run(
      chat.chat_id,
      input.senderPersonId,
      msgId,
      at,
      at,
    );
    const sender = state.people.find(
      (person) => person.id === input.senderPersonId,
    );
    // Ordinary messages need no directory scan; mention resolution is the only
    // place the send path walks studio people.
    const mentions =
      sender && input.text.includes("@")
        ? mentionedPeople(state, sender, input.text)
        : new Set<string>();
    mentions.delete(input.senderPersonId);
    const mentionedIds: string[] = [];
    for (const participant of q.dialogsByChat.all(
      chat.chat_id,
    ) as unknown as DialogRow[]) {
      if (participant.person_id === input.senderPersonId) continue;
      const mentioned = mentions.has(participant.person_id) ? 1 : 0;
      const needsAttention = mentioned === 1 || chat.kind === "dm" ? 1 : 0;
      const openForDm = chat.kind === "dm" ? 1 : 0;
      q.bumpOtherDialog.run(
        input.countsAsUnread ? 1 : 0,
        mentioned,
        needsAttention,
        openForDm,
        at,
        chat.chat_id,
        participant.person_id,
      );
      if (mentioned) mentionedIds.push(participant.person_id);
    }

    const row = q.messageById.get(chat.chat_id, msgId) as MessageRow;
    const message = toMessage(row, null, null);
    appendUpdate(out, chat.chat_id, null, "new_message", message, at);
    // Ordinary unread counts are derived by each client. A mention must ship the
    // authoritative dialog so the Attention tray appears without a resync.
    if (mentionedIds.length > 0)
      appendDialogStates(out, chat, mentionedIds, at);
    if (sender) input.emitEvent(message, toChat(chat), sender);
    return message;
  }

  function appendDialogStates(
    out: InlineServerUpdate[],
    chat: ChatRow,
    personIds: string[],
    at: number,
  ): void {
    for (const personId of personIds) {
      const row = dialogRow(chat.chat_id, personId);
      if (row)
        appendUpdate(
          out,
          chat.chat_id,
          personId,
          "dialog_state",
          toDialog(row),
          at,
        );
    }
  }

  function ensureDialogOpen(
    chat: ChatRow,
    personId: string,
    role: "owner" | "member",
    at: number,
  ): void {
    if (dialogRow(chat.chat_id, personId))
      q.openDialog.run(at, chat.chat_id, personId);
    else
      q.insertDialog.run(
        chat.chat_id,
        personId,
        role,
        1,
        0,
        0,
        0,
        0,
        0,
        "all",
        null,
        at,
        at,
      );
  }

  function assertAgentIdentity(agentId: string, botName: string): void {
    if (
      !agentId ||
      agentId.length > 200 ||
      !botName.trim() ||
      botName.length > 200
    ) {
      throw new DomainError(
        422,
        "Use a valid agent identity.",
        "INLINE_AGENT_INVALID",
      );
    }
  }

  function assertMessageAuthor(
    row: MessageRow,
    actor: Person,
    agent?: InlineAgentSender,
  ): void {
    if (row.author_id === actor.id) return;
    if (agent && row.author_id === `agent:${agent.id}`) return;
    throw new DomainError(
      403,
      "Only the author can change this message.",
      "INLINE_MESSAGE_AUTHOR_REQUIRED",
    );
  }

  function editMessageTx(
    out: InlineServerUpdate[],
    chat: ChatRow,
    row: MessageRow,
    text: string,
    blocks: InlineBlock[] | undefined,
    at: number,
  ): InlineMessage {
    if (row.deleted_at !== null)
      throw new DomainError(
        409,
        "This message was deleted.",
        "INLINE_MESSAGE_DELETED",
      );
    const blocksJson = validateBlocks(text, blocks);
    q.updateMessageEdit.run(text, blocksJson, at, chat.chat_id, row.msg_id);
    const updated = q.messageById.get(chat.chat_id, row.msg_id) as MessageRow;
    const message = toMessage(updated, null, null);
    appendUpdate(out, chat.chat_id, null, "edit_message", message, at);
    return message;
  }

  /* ------------------------------------------------------------------ *
   * Reads
   * ------------------------------------------------------------------ */

  function bootstrap(actor: Person): InlineSyncBootstrapResult {
    assertActive(actor);
    const state = read();
    const visibleRows = (q.allChats.all() as unknown as ChatRow[]).filter(
      (row) => canSeeChatRow(actor, row),
    );
    const chats = visibleRows.map(toChat);
    const visibleIds = new Set(visibleRows.map((row) => row.chat_id));
    const dialogs = (q.dialogsByPerson.all(actor.id) as unknown as DialogRow[])
      .filter((row) => visibleIds.has(row.chat_id))
      .map(toDialog);
    const recentMessagesByChat: Record<string, InlineMessage[]> = {};
    for (const chat of chats) {
      const rows = (
        q.messagesTail.all(
          chat.chatId,
          BOOTSTRAP_MESSAGE_LIMIT,
        ) as unknown as MessageRow[]
      ).reverse();
      recentMessagesByChat[String(chat.chatId)] = rows.map((row) =>
        toMessage(row, state, actor),
      );
    }
    const agentSessions = (
      q.allAgentSessions.all() as unknown as AgentSessionRow[]
    )
      .filter((row) => visibleIds.has(row.chat_id))
      .map(toAgentSession);
    return {
      seq: currentSeq(),
      chats,
      dialogs,
      recentMessagesByChat,
      agentSessions,
      directory: directoryFor(state, actor),
    };
  }

  function listVisible(
    actor: Person,
    sinceSeq: number,
    limit: number,
  ): InlineServerUpdate[] {
    const selected: InlineServerUpdate[] = [];
    const cache = new Map<number, boolean>();
    let cursor = sinceSeq;
    while (selected.length < limit) {
      const rows = q.updatesAfter.all(
        cursor,
        limit - selected.length,
      ) as unknown as UpdateRow[];
      if (!rows.length) break;
      cursor = rows[rows.length - 1]!.seq;
      for (const row of rows) {
        if (selected.length >= limit) break;
        const update = updateFromRow(row);
        if (visibleUpdate(actor, update, cache)) selected.push(update);
      }
    }
    return selected;
  }

  function difference(
    actor: Person,
    params: InlineSyncDifferenceParams,
  ): InlineSyncDifferenceResult {
    assertActive(actor);
    const seq = currentSeq();
    if (params.sinceSeq > seq) return { seq, updates: [], resetRequired: true };
    const limit = Math.min(
      1000,
      Math.max(1, params.limit ?? DEFAULT_DIFFERENCE_LIMIT),
    );
    const updates = listVisible(actor, params.sinceSeq, limit);
    const state = updates.some(updateHasBlocks) ? read() : undefined;
    return {
      seq,
      updates: updates.map((update) => projectUpdate(actor, update, state)),
    };
  }

  function replayVisibleUpdates(
    actor: Person,
    sinceSeq: number,
    limit = 1000,
  ): InlineServerUpdate[] {
    assertActive(actor);
    const updates = listVisible(
      actor,
      Math.max(0, sinceSeq),
      Math.min(1000, Math.max(1, limit)),
    );
    const state = updates.some(updateHasBlocks) ? read() : undefined;
    return updates.map((update) => projectUpdate(actor, update, state));
  }

  function history(
    actor: Person,
    params: InlineChatHistoryParams,
  ): InlineChatHistoryResult {
    assertActive(actor);
    const chat = assertVisibleChat(actor, params.chatId);
    const state = read();
    let rows: MessageRow[];
    if (params.afterMsgId !== undefined) {
      rows = q.messagesAfter.all(
        chat.chat_id,
        params.afterMsgId,
        params.limit + 1,
      ) as unknown as MessageRow[];
      const hasMore = rows.length > params.limit;
      if (hasMore) rows = rows.slice(0, params.limit);
      return {
        chatId: chat.chat_id,
        messages: rows.map((row) => toMessage(row, state, actor)),
        hasMore,
      };
    }
    if (params.beforeMsgId !== undefined) {
      rows = q.messagesBefore.all(
        chat.chat_id,
        params.beforeMsgId,
        params.limit + 1,
      ) as unknown as MessageRow[];
      const hasMore = rows.length > params.limit;
      if (hasMore) rows = rows.slice(0, params.limit);
      return {
        chatId: chat.chat_id,
        messages: rows.reverse().map((row) => toMessage(row, state, actor)),
        hasMore,
      };
    }
    rows = q.messagesTail.all(
      chat.chat_id,
      params.limit + 1,
    ) as unknown as MessageRow[];
    const hasMore = rows.length > params.limit;
    if (hasMore) rows = rows.slice(0, params.limit);
    return {
      chatId: chat.chat_id,
      messages: rows.reverse().map((row) => toMessage(row, state, actor)),
      hasMore,
    };
  }

  /* ------------------------------------------------------------------ *
   * Chat lifecycle
   * ------------------------------------------------------------------ */

  function createChat(
    actor: Person,
    params: InlineChatCreateParams,
  ): InlineChatCreateResult {
    assertActive(actor);
    const state = read();
    if ("peerPersonId" in params)
      return createDm(actor, state, params.peerPersonId);
    return commit((out, events) => {
      const title = params.title.trim();
      if (!title)
        throw new DomainError(
          422,
          "Give this thread a title.",
          "INLINE_TITLE_REQUIRED",
        );
      const requestedProject = params.projectId ?? null;
      if (requestedProject === null && actor.type === "Contractor")
        throw new DomainError(
          403,
          "Contractors can only create project threads.",
          "INLINE_STUDIO_THREAD_FORBIDDEN",
        );
      const link = resolveEntityLink(
        state,
        actor,
        requestedProject,
        params.entityType ?? null,
        params.entityId ?? null,
      );
      const participantIds = [...new Set(params.participantIds ?? [])].filter(
        (id) => id !== actor.id,
      );
      for (const personId of participantIds) {
        const person = state.people.find((item) => item.id === personId);
        if (!person)
          throw new DomainError(
            422,
            "Choose a teammate who exists.",
            "INLINE_PARTICIPANT_UNKNOWN",
          );
        if (!participantAllowed(state, actor, person, link.projectId))
          throw new DomainError(
            403,
            "A participant does not have access to this thread.",
            "INLINE_PARTICIPANT_FORBIDDEN",
          );
        if (
          person.type === "Contractor" &&
          (link.projectId === null || !canProject(person, link.projectId))
        ) {
          throw new DomainError(
            403,
            "External collaborators can only join threads for their projects.",
            "INLINE_PARTICIPANT_FORBIDDEN",
          );
        }
      }
      const at = now().getTime();
      const threadNumber = int(
        (q.nextThreadNumber.get() as { n: number | bigint }).n,
      );
      const info = q.insertChat.run(
        threadNumber,
        "thread",
        null,
        title,
        params.emoji ?? null,
        params.isPublic === false ? 0 : 1,
        link.projectId,
        link.entityType,
        link.entityId,
        null,
        null,
        actor.id,
        0,
        at,
        "[]",
        null,
        null,
        at,
      );
      const chat = chatRow(
        q.chatById.get(int(info.lastInsertRowid)) as ChatRow | undefined,
      );
      const joined = [actor.id, ...participantIds];
      for (const personId of joined) {
        q.insertDialog.run(
          chat.chat_id,
          personId,
          personId === actor.id ? "owner" : "member",
          1,
          0,
          0,
          0,
          0,
          0,
          "all",
          null,
          at,
          at,
        );
      }
      appendUpdate(out, chat.chat_id, null, "chat_created", toChat(chat), at);
      appendDialogStates(out, chat, joined, at);
      let message: InlineMessage | null = null;
      if (params.initialMessage) {
        const created = insertMessageTx(out, {
          chat,
          state,
          authorId: actor.id,
          senderPersonId: actor.id,
          clientMsgId: randomUUID(),
          text: params.initialMessage,
          blocks: undefined,
          countsAsUnread: true,
          at,
          emitEvent: (eventMessage, eventChat, eventActor) =>
            events.push({
              message: eventMessage,
              chat: eventChat,
              actor: eventActor,
            }),
        });
        message = toMessage(
          q.messageById.get(chat.chat_id, created.msgId) as MessageRow,
          state,
          actor,
        );
      }
      const seq = out.length ? out[out.length - 1]!.seq : currentSeq();
      return {
        chat: toChat(chat),
        dialog: toDialog(dialogRow(chat.chat_id, actor.id)!),
        message,
        seq,
      };
    });
  }

  function createDm(
    actor: Person,
    state: StudioState,
    peerPersonId: string,
  ): InlineChatCreateResult {
    if (peerPersonId === actor.id)
      throw new DomainError(
        422,
        "Choose a teammate for this direct message.",
        "INLINE_DM_SELF",
      );
    const peer = state.people.find(
      (person) => person.id === peerPersonId && person.active !== false,
    );
    if (!peer)
      throw new DomainError(
        404,
        "This teammate is not available.",
        "INLINE_PEER_NOT_FOUND",
      );
    if (actor.type === "Contractor" || peer.type === "Contractor") {
      const actorProjects = new Set(
        actor.type === "Contractor"
          ? actor.projectIds
          : state.projects
              .filter(
                (project) =>
                  project.memberIds.includes(actor.id) ||
                  actor.projectIds.includes(project.id),
              )
              .map((project) => project.id),
      );
      const shared = state.projects.some(
        (project) =>
          actorProjects.has(project.id) &&
          (project.memberIds.includes(peer.id) ||
            peer.projectIds.includes(project.id)),
      );
      if (!shared)
        throw new DomainError(
          403,
          "You can only message teammates who share a project with you.",
          "INLINE_DM_FORBIDDEN",
        );
    }
    return commit((out) => {
      const at = now().getTime();
      const pairKey = dmPairKey(actor.id, peer.id);
      let chat = q.chatByDmKey.get(pairKey) as ChatRow | undefined;
      if (!chat) {
        const info = q.insertChat.run(
          null,
          "dm",
          pairKey,
          "",
          null,
          0,
          null,
          null,
          null,
          null,
          null,
          actor.id,
          0,
          at,
          "[]",
          null,
          null,
          at,
        );
        chat = chatRow(
          q.chatById.get(int(info.lastInsertRowid)) as ChatRow | undefined,
        );
        q.insertDialog.run(
          chat.chat_id,
          actor.id,
          "owner",
          1,
          0,
          0,
          0,
          0,
          0,
          "all",
          null,
          at,
          at,
        );
        q.insertDialog.run(
          chat.chat_id,
          peer.id,
          "member",
          1,
          0,
          0,
          0,
          0,
          0,
          "all",
          null,
          at,
          at,
        );
        appendUpdate(out, chat.chat_id, null, "chat_created", toChat(chat), at);
      } else {
        ensureDialogOpen(chat, actor.id, "owner", at);
        ensureDialogOpen(chat, peer.id, "member", at);
      }
      appendDialogStates(out, chat, [actor.id, peer.id], at);
      return {
        chat: toChat(chat),
        dialog: toDialog(dialogRow(chat.chat_id, actor.id)!),
        message: null,
        seq: out.length ? out[out.length - 1]!.seq : currentSeq(),
      };
    });
  }

  function spawnSubthread(
    actor: Person,
    params: InlineChatSpawnSubthreadParams,
  ): InlineChatSpawnSubthreadResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const at = now().getTime();
      const parent = assertVisibleChat(actor, params.parentChatId);
      const parentMessage = q.messageById.get(
        parent.chat_id,
        params.parentMsgId,
      ) as MessageRow | undefined;
      if (!parentMessage)
        throw new DomainError(
          404,
          "The parent message is not available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      if (parentMessage.deleted_at !== null)
        throw new DomainError(
          409,
          "Start a subthread from a message that still exists.",
          "INLINE_MESSAGE_DELETED",
        );
      const existing = q.chatByParent.get(
        parent.chat_id,
        parentMessage.msg_id,
      ) as ChatRow | undefined;
      if (existing) {
        if (dialogRow(existing.chat_id, actor.id))
          q.openDialog.run(at, existing.chat_id, actor.id);
        else
          q.insertDialog.run(
            existing.chat_id,
            actor.id,
            "member",
            1,
            0,
            0,
            0,
            0,
            0,
            "all",
            null,
            at,
            at,
          );
        const dialog = dialogRow(existing.chat_id, actor.id)!;
        appendUpdate(
          out,
          existing.chat_id,
          actor.id,
          "dialog_state",
          toDialog(dialog),
          at,
        );
        return {
          chat: toChat(existing),
          dialog: toDialog(dialog),
          seq: out[out.length - 1]!.seq,
        };
      }
      const threadNumber = int(
        (q.nextThreadNumber.get() as { n: number | bigint }).n,
      );
      const title = params.title?.trim() || excerpt(parentMessage.text);
      const info = q.insertChat.run(
        threadNumber,
        "subthread",
        null,
        title,
        null,
        parent.is_public,
        parent.project_id,
        parent.entity_type,
        parent.entity_id,
        parent.chat_id,
        parentMessage.msg_id,
        actor.id,
        0,
        at,
        "[]",
        null,
        null,
        at,
      );
      const chat = chatRow(
        q.chatById.get(int(info.lastInsertRowid)) as ChatRow | undefined,
      );
      const parentAuthor = parentMessage.author_id.startsWith("agent:")
        ? null
        : state.people.find((person) => person.id === parentMessage.author_id);
      const participants = [actor.id];
      if (
        parentAuthor &&
        parentAuthor.id !== actor.id &&
        parentAuthor.active !== false &&
        participantAllowed(state, actor, parentAuthor, chat.project_id)
      )
        participants.push(parentAuthor.id);
      for (const personId of participants)
        q.insertDialog.run(
          chat.chat_id,
          personId,
          personId === actor.id ? "owner" : "member",
          1,
          0,
          0,
          0,
          0,
          0,
          "all",
          null,
          at,
          at,
        );
      appendUpdate(out, chat.chat_id, null, "chat_created", toChat(chat), at);
      appendDialogStates(out, chat, participants, at);
      q.updateMessageSubthread.run(
        chat.chat_id,
        parent.chat_id,
        parentMessage.msg_id,
      );
      const updatedParent = q.messageById.get(
        parent.chat_id,
        parentMessage.msg_id,
      ) as MessageRow;
      appendUpdate(
        out,
        parent.chat_id,
        null,
        "edit_message",
        toMessage(updatedParent, null, null),
        at,
      );
      return {
        chat: toChat(chat),
        dialog: toDialog(dialogRow(chat.chat_id, actor.id)!),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function updateInfo(
    actor: Person,
    params: InlineChatUpdateInfoParams,
  ): InlineChatUpdateInfoResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      if (chat.created_by !== actor.id && !manages(actor))
        throw new DomainError(
          403,
          "Only the creator or studio operations can change this thread.",
          "INLINE_CHAT_EDIT_FORBIDDEN",
        );
      const nextProject =
        params.projectId !== undefined ? params.projectId : chat.project_id;
      const nextType =
        params.entityType !== undefined
          ? params.entityType
          : (chat.entity_type as InlineChat["entityType"]);
      const nextEntity =
        params.entityId !== undefined ? params.entityId : chat.entity_id;
      if (nextProject === null && actor.type === "Contractor")
        throw new DomainError(
          403,
          "Contractors can only manage project threads.",
          "INLINE_STUDIO_THREAD_FORBIDDEN",
        );
      const link = resolveEntityLink(
        state,
        actor,
        nextProject,
        nextType,
        nextEntity,
      );
      const at = now().getTime();
      const title = params.title?.trim() ?? chat.title;
      if (!title)
        throw new DomainError(
          422,
          "Give this thread a title.",
          "INLINE_TITLE_REQUIRED",
        );
      q.updateChatInfo.run(
        title,
        params.emoji !== undefined ? params.emoji : chat.emoji,
        (params.isPublic ?? chat.is_public === 1) ? 1 : 0,
        link.projectId,
        link.entityType,
        link.entityId,
        params.agentContext !== undefined
          ? params.agentContext === null
            ? null
            : JSON.stringify(params.agentContext)
          : chat.agent_context,
        chat.chat_id,
      );
      const updated = chatRow(
        q.chatById.get(chat.chat_id) as ChatRow | undefined,
      );
      appendUpdate(out, chat.chat_id, null, "chat_info", toChat(updated), at);
      return { chat: toChat(updated), seq: out[out.length - 1]!.seq };
    });
  }

  /* ------------------------------------------------------------------ *
   * Messages
   * ------------------------------------------------------------------ */

  function sendMessage(
    actor: Person,
    params: InlineMessageSendParams,
    agent?: InlineAgentSender,
    stateOverride?: StudioState,
  ): InlineMessageSendResult {
    assertActive(actor);
    // The RPC handler already holds the authorized raw state for this request;
    // reusing it keeps a 20-call batch from re-parsing the workspace 20 times.
    const state = stateOverride ?? read();
    return commit((out, events) => {
      const chat = assertVisibleChat(actor, params.chatId);
      const participant = isParticipant(chat.chat_id, actor.id);
      if ((chat.kind === "dm" || chat.is_public === 0) && !participant)
        throw new DomainError(
          403,
          "You are not a participant in this conversation.",
          "INLINE_CHAT_FORBIDDEN",
        );
      const authorId = actor.id;
      const existing = q.messageByClient.get(
        chat.chat_id,
        authorId,
        params.clientMsgId,
      ) as MessageRow | undefined;
      if (existing) {
        const seqRow = q.updateSeqForMessage.get(
          chat.chat_id,
          existing.msg_id,
        ) as { seq: number } | undefined;
        return {
          message: toMessage(existing, state, actor),
          seq: seqRow?.seq ?? currentSeq(),
          replayed: true,
        };
      }
      const at = now().getTime();
      const message = insertMessageTx(out, {
        chat,
        state,
        authorId,
        senderPersonId: actor.id,
        clientMsgId: params.clientMsgId,
        text: params.text,
        blocks: params.blocks,
        countsAsUnread: params.countsAsUnread !== false,
        replyToMsgId: params.replyToMsgId ?? null,
        viaAgentId: agent?.id ?? null,
        viaAgentName: agent?.name ?? null,
        at,
        emitEvent: (created, createdChat, eventActor) =>
          events.push({
            message: created,
            chat: createdChat,
            actor: eventActor,
          }),
      });
      return {
        message: toMessage(
          q.messageById.get(chat.chat_id, message.msgId) as MessageRow,
          state,
          actor,
        ),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function editMessage(
    actor: Person,
    params: InlineMessageEditParams,
    agent?: InlineAgentSender,
  ): InlineMessageEditResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      const row = q.messageById.get(chat.chat_id, params.msgId) as
        | MessageRow
        | undefined;
      if (!row)
        throw new DomainError(
          404,
          "The message is not available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      assertMessageAuthor(row, actor, agent);
      const at = now().getTime();
      const message = editMessageTx(
        out,
        chat,
        row,
        params.text,
        params.blocks,
        at,
      );
      return {
        message: toMessage(
          q.messageById.get(chat.chat_id, message.msgId) as MessageRow,
          state,
          actor,
        ),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function deleteMessages(
    actor: Person,
    params: InlineMessageDeleteParams,
    agent?: InlineAgentSender,
  ): InlineMessageDeleteResult {
    assertActive(actor);
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      const rows: MessageRow[] = [];
      for (const msgId of [...new Set(params.msgIds)]) {
        const row = q.messageById.get(chat.chat_id, msgId) as
          | MessageRow
          | undefined;
        if (!row)
          throw new DomainError(
            404,
            "The message is not available.",
            "INLINE_MESSAGE_NOT_FOUND",
          );
        assertMessageAuthor(row, actor, agent);
        rows.push(row);
      }
      const at = now().getTime();
      for (const row of rows)
        q.updateMessageDelete.run(at, chat.chat_id, row.msg_id);
      const payload: InlineDeleteMessagesPayload = {
        chatId: chat.chat_id,
        msgIds: rows.map((row) => row.msg_id),
      };
      appendUpdate(out, chat.chat_id, null, "delete_messages", payload, at);
      return {
        chatId: chat.chat_id,
        msgIds: payload.msgIds,
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function toggleReaction(
    actor: Person,
    params: InlineReactionToggleParams,
  ): InlineReactionToggleResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      const row = q.messageById.get(chat.chat_id, params.msgId) as
        | MessageRow
        | undefined;
      if (!row)
        throw new DomainError(
          404,
          "The message is not available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      if (row.deleted_at !== null)
        throw new DomainError(
          409,
          "This message was deleted.",
          "INLINE_MESSAGE_DELETED",
        );
      const reactions = parseReactions(row.reactions_json);
      const bucket = new Set(reactions[params.emoji] ?? []);
      if (bucket.has(actor.id)) bucket.delete(actor.id);
      else bucket.add(actor.id);
      if (bucket.size) reactions[params.emoji] = [...bucket];
      else delete reactions[params.emoji];
      q.updateMessageReactions.run(
        JSON.stringify(reactions),
        chat.chat_id,
        row.msg_id,
      );
      const at = now().getTime();
      const message = toMessage(
        q.messageById.get(chat.chat_id, row.msg_id) as MessageRow,
        null,
        null,
      );
      appendUpdate(out, chat.chat_id, null, "reaction", message, at);
      return {
        message: toMessage(
          q.messageById.get(chat.chat_id, row.msg_id) as MessageRow,
          state,
          actor,
        ),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Dialogs and agents
   * ------------------------------------------------------------------ */

  function setDialogState(
    actor: Person,
    params: InlineDialogSetStateParams,
  ): InlineDialogSetStateResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      let row = dialogRow(chat.chat_id, actor.id);
      if (!row) {
        if (chat.kind === "dm" || chat.is_public === 0)
          throw new DomainError(
            403,
            "You are not a participant in this conversation.",
            "INLINE_CHAT_FORBIDDEN",
          );
        const at = now().getTime();
        q.insertDialog.run(
          chat.chat_id,
          actor.id,
          "member",
          1,
          0,
          0,
          0,
          0,
          0,
          "all",
          null,
          at,
          at,
        );
        row = dialogRow(chat.chat_id, actor.id)!;
      }
      const at = now().getTime();
      const readMaxId =
        params.readMaxId === undefined
          ? row.read_max_id
          : Math.max(0, Math.min(params.readMaxId, chat.last_msg_id));
      const reachedEnd = readMaxId >= chat.last_msg_id;
      const isOpen = params.isOpen ?? row.is_open === 1;
      const needsAttention =
        reachedEnd || params.isOpen === true ? 0 : row.needs_attention;
      const unreadMark = reachedEnd
        ? 0
        : params.unreadMark === undefined
          ? row.unread_mark
          : params.unreadMark
            ? 1
            : 0;
      q.setDialogState.run(
        isOpen ? 1 : 0,
        needsAttention,
        unreadMark,
        readMaxId,
        reachedEnd ? 0 : row.unread_count,
        reachedEnd ? 0 : row.mention_count,
        params.followMode ?? row.follow_mode,
        at,
        chat.chat_id,
        actor.id,
      );
      const updated = dialogRow(chat.chat_id, actor.id)!;
      appendUpdate(
        out,
        chat.chat_id,
        actor.id,
        "dialog_state",
        toDialog(updated),
        at,
      );
      return { dialog: toDialog(updated), seq: out[out.length - 1]!.seq };
    });
  }

  function upsertAgentSession(
    chat: ChatRow,
    agentId: string,
    botName: string,
    ownerPersonId: string,
    mode: InlineAgentMode,
    outputMode: InlineAgentOutputMode,
    state: InlineAgentState,
    statusMsgId: number | null,
    at: number,
  ): AgentSessionRow {
    const existing = q.agentSessionByKey.get(chat.chat_id, agentId) as
      | AgentSessionRow
      | undefined;
    if (existing) {
      q.updateAgentSession.run(
        botName,
        ownerPersonId,
        mode,
        outputMode,
        state,
        statusMsgId,
        existing.workspace_label,
        existing.revision + 1,
        at,
        chat.chat_id,
        agentId,
      );
    } else {
      q.insertAgentSession.run(
        chat.chat_id,
        agentId,
        botName,
        ownerPersonId,
        mode,
        outputMode,
        state,
        statusMsgId,
        null,
        1,
        at,
      );
    }
    return q.agentSessionByKey.get(chat.chat_id, agentId) as AgentSessionRow;
  }

  function configureAgent(
    actor: Person,
    params: InlineAgentConfigureParams,
  ): InlineAgentConfigureResult {
    assertActive(actor);
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      if (!isParticipant(chat.chat_id, actor.id))
        throw new DomainError(
          403,
          "Join this thread before configuring its agents.",
          "INLINE_CHAT_FORBIDDEN",
        );
      const existing = q.agentSessionByKey.get(chat.chat_id, params.agentId) as
        | AgentSessionRow
        | undefined;
      const at = now().getTime();
      const botName =
        existing?.bot_name ??
        (params.agentId === "ask-helm" ? "Ask Helm" : params.agentId);
      const row = upsertAgentSession(
        chat,
        params.agentId,
        botName,
        actor.id,
        params.mode,
        params.outputMode ?? existing?.output_mode ?? "detailed",
        existing?.state ?? "idle",
        existing?.status_msg_id ?? null,
        at,
      );
      appendUpdate(
        out,
        chat.chat_id,
        null,
        "agent_state",
        toAgentSession(row),
        at,
      );
      return { session: toAgentSession(row), seq: out[out.length - 1]!.seq };
    });
  }

  /* ------------------------------------------------------------------ *
   * Actions and typing
   * ------------------------------------------------------------------ */

  function invokeAction(
    actor: Person,
    params: InlineActionInvokeParams,
  ): InlineActionInvokeResult {
    assertActive(actor);
    const state = read();
    return commit((out) => {
      const chat = assertVisibleChat(actor, params.chatId);
      const row = q.messageById.get(chat.chat_id, params.msgId) as
        | MessageRow
        | undefined;
      if (!row || row.deleted_at !== null)
        throw new DomainError(
          404,
          "This action is no longer available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      const blocks = parseBlocks(row.blocks_json) ?? [];
      let button: InlineActionButton | undefined;
      for (const block of blocks)
        if (block.type === "actions")
          button =
            block.buttons.find((item) => item.id === params.actionId) ?? button;
      if (!button)
        throw new DomainError(
          404,
          "This action is no longer available.",
          "INLINE_ACTION_NOT_FOUND",
        );
      if (button.resolvedBy && button.resolvedBy !== actor.id)
        throw new DomainError(
          409,
          "Someone already completed this action.",
          "INLINE_ACTION_RESOLVED",
        );
      let result: unknown = { accepted: true };
      if (button.actionType === "open_route")
        result = { route: button.targetId };
      else if (button.actionType === "approve_change_set")
        result = { requiresBrowserReview: true, changeSetId: button.targetId };
      const seq = out.length ? out[out.length - 1]!.seq : currentSeq();
      if (button.resolvedBy === actor.id)
        return { message: toMessage(row, state, actor), result, seq };
      button.resolvedBy = actor.id;
      button.resolvedLabel = personDisplayName(actor);
      const at = now().getTime();
      q.updateMessageEdit.run(
        row.text,
        JSON.stringify(blocks),
        at,
        chat.chat_id,
        row.msg_id,
      );
      const updated = q.messageById.get(chat.chat_id, row.msg_id) as MessageRow;
      const message = toMessage(updated, null, null);
      appendUpdate(out, chat.chat_id, null, "edit_message", message, at);
      return {
        message: toMessage(updated, state, actor),
        result,
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function typing(actor: Person, chatId: number): InlineServerUpdate {
    assertActive(actor);
    const chat = assertVisibleChat(actor, chatId);
    const payload: InlineTypingPayload = {
      chatId: chat.chat_id,
      personId: actor.id,
      name: personDisplayName(actor),
    };
    const update = {
      seq: currentSeq(),
      kind: "typing",
      chatId: chat.chat_id,
      targetPersonId: null,
      payload,
      createdAt: now().toISOString(),
    } as InlineServerUpdate;
    publish([update]);
    return update;
  }

  /* ------------------------------------------------------------------ *
   * Agent bridge surface (Agent 4)
   * ------------------------------------------------------------------ */

  function sendAgentMessage(
    input: InlineAgentMessageInput,
  ): InlineMessageSendResult {
    assertAgentIdentity(input.agentId, input.botName);
    const state = read();
    const owner = state.people.find(
      (person) => person.id === input.ownerPersonId && person.active !== false,
    );
    if (!owner)
      throw new DomainError(
        404,
        "The agent owner is not available.",
        "INLINE_PEER_NOT_FOUND",
      );
    return commit((out, events) => {
      const chat = assertVisibleChat(owner, input.chatId);
      if (chat.kind === "dm" && !isParticipant(chat.chat_id, owner.id))
        throw new DomainError(
          403,
          "The owner is not a participant in this conversation.",
          "INLINE_CHAT_FORBIDDEN",
        );
      const at = now().getTime();
      const message = insertMessageTx(out, {
        chat,
        state,
        authorId: `agent:${input.agentId}`,
        senderPersonId: owner.id,
        clientMsgId: randomUUID(),
        text: input.text,
        blocks: input.blocks,
        countsAsUnread: input.countsAsUnread !== false,
        at,
        viaAgentId: input.agentId,
        viaAgentName: input.botName,
        emitEvent: (created, createdChat, eventActor) =>
          events.push({
            message: created,
            chat: createdChat,
            actor: eventActor,
          }),
      });
      return {
        message: toMessage(
          q.messageById.get(chat.chat_id, message.msgId) as MessageRow,
          state,
          owner,
        ),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  function getAgentSession(
    chatId: number,
    agentId: string,
  ): InlineAgentSession | undefined {
    const row = q.agentSessionByKey.get(chatId, agentId) as
      | AgentSessionRow
      | undefined;
    return row ? toAgentSession(row) : undefined;
  }

  function editAgentMessage(
    input: InlineAgentEditInput,
  ): InlineMessageEditResult {
    const state = read();
    const session = q.agentSessionByKey.get(input.chatId, input.agentId) as
      | AgentSessionRow
      | undefined;
    const owner = state.people.find(
      (person) =>
        person.id === session?.owner_person_id && person.active !== false,
    );
    if (!owner)
      throw new DomainError(
        403,
        "The agent is not configured in this conversation.",
        "INLINE_AGENT_NOT_CONFIGURED",
      );
    return commit((out) => {
      const chat = assertVisibleChat(owner, input.chatId);
      const row = q.messageById.get(chat.chat_id, input.msgId) as
        | MessageRow
        | undefined;
      if (!row)
        throw new DomainError(
          404,
          "The message is not available.",
          "INLINE_MESSAGE_NOT_FOUND",
        );
      if (row.author_id !== `agent:${input.agentId}`)
        throw new DomainError(
          403,
          "Only the agent that wrote this message can edit it.",
          "INLINE_MESSAGE_AUTHOR_REQUIRED",
        );
      const at = now().getTime();
      const message = editMessageTx(
        out,
        chat,
        row,
        input.text,
        input.blocks,
        at,
      );
      return {
        message: toMessage(
          q.messageById.get(chat.chat_id, message.msgId) as MessageRow,
          state,
          owner,
        ),
        seq: out[out.length - 1]!.seq,
      };
    });
  }

  /** Returns the session itself plus its sequence, satisfying both bridge shapes. */
  function setAgentState(
    input: InlineAgentStateInput,
  ): InlineAgentSession & { session: InlineAgentSession; seq: number } {
    assertAgentIdentity(input.agentId, input.botName);
    const state = read();
    const owner = state.people.find(
      (person) => person.id === input.ownerPersonId && person.active !== false,
    );
    if (!owner)
      throw new DomainError(
        404,
        "The agent owner is not available.",
        "INLINE_PEER_NOT_FOUND",
      );
    return commit((out) => {
      const chat = assertVisibleChat(owner, input.chatId);
      const existing = q.agentSessionByKey.get(chat.chat_id, input.agentId) as
        | AgentSessionRow
        | undefined;
      const at = now().getTime();
      const row = upsertAgentSession(
        chat,
        input.agentId,
        input.botName,
        input.ownerPersonId,
        input.mode ?? existing?.mode ?? "mentioned_only",
        input.outputMode ?? existing?.output_mode ?? "detailed",
        input.state ?? existing?.state ?? "idle",
        input.statusMsgId !== undefined
          ? input.statusMsgId
          : (existing?.status_msg_id ?? null),
        at,
      );
      appendUpdate(
        out,
        chat.chat_id,
        null,
        "agent_state",
        toAgentSession(row),
        at,
      );
      const session = toAgentSession(row);
      return { ...session, session, seq: out[out.length - 1]!.seq };
    });
  }

  /* ------------------------------------------------------------------ *
   * Fanout projection
   * ------------------------------------------------------------------ */

  function projectUpdate(
    actor: Person,
    update: InlineServerUpdate,
    stateOverride?: StudioState,
  ): InlineServerUpdate {
    if (
      update.kind !== "new_message" &&
      update.kind !== "edit_message" &&
      update.kind !== "reaction"
    )
      return update;
    const message = update.payload;
    if (!message.blocks || message.blocks.length === 0) return update;
    const state = stateOverride ?? read();
    const blocks = structuredClone(message.blocks);
    redactBlocksInPlace(state, actor, blocks);
    return { ...update, payload: { ...message, blocks } } as InlineServerUpdate;
  }

  /* ------------------------------------------------------------------ *
   * Demo seed
   * ------------------------------------------------------------------ */

  function seedDemo(): void {
    if (!demo || int((q.countChats.get() as { n: number | bigint }).n) > 0)
      return;
    const state = read();
    const maya = state.people.find((person) => person.id === "p-maya");
    const bower = state.projects.find((project) => project.id === "pr-bower");
    if (!maya || !bower) return;
    const internal = state.people.filter(
      (person) => person.active !== false && person.type !== "Contractor",
    );
    const bowerMembers = bower.memberIds.filter((personId) =>
      state.people.some(
        (person) => person.id === personId && person.active !== false,
      ),
    );
    const nowMs = now().getTime();

    commit((out) => {
      const createSeedThread = (
        title: string,
        participants: string[],
        projectId: string | null,
        entityType: InlineChat["entityType"],
        entityId: string | null,
        at: number,
      ) => {
        const threadNumber = int(
          (q.nextThreadNumber.get() as { n: number | bigint }).n,
        );
        const info = q.insertChat.run(
          threadNumber,
          "thread",
          null,
          title,
          null,
          1,
          projectId,
          entityType,
          entityId,
          null,
          null,
          maya.id,
          0,
          at,
          "[]",
          null,
          null,
          at,
        );
        const chat = chatRow(
          q.chatById.get(int(info.lastInsertRowid)) as ChatRow | undefined,
        );
        for (const personId of participants)
          q.insertDialog.run(
            chat.chat_id,
            personId,
            personId === maya.id ? "owner" : "member",
            1,
            0,
            0,
            0,
            0,
            0,
            "all",
            null,
            at,
            at,
          );
        appendUpdate(out, chat.chat_id, null, "chat_created", toChat(chat), at);
        return chat;
      };
      const addSeedMessage = (
        chat: ChatRow,
        authorId: string,
        text: string,
        blocks: InlineBlock[] | undefined,
        via: { id: string; name: string } | null,
        at: number,
      ) => {
        const msgId = chat.last_msg_id + 1;
        const blocksJson =
          blocks && blocks.length ? JSON.stringify(blocks) : null;
        q.insertMessage.run(
          chat.chat_id,
          msgId,
          `demo-${chat.chat_id}-${msgId}`,
          authorId,
          via?.id ?? null,
          via?.name ?? null,
          null,
          null,
          null,
          text,
          blocksJson,
          "{}",
          1,
          at,
          null,
          null,
        );
        q.updateChatActivity.run(msgId, at, chat.chat_id);
        chat.last_msg_id = msgId;
        chat.last_activity_at = at;
        appendUpdate(
          out,
          chat.chat_id,
          null,
          "new_message",
          toMessage(
            q.messageById.get(chat.chat_id, msgId) as MessageRow,
            null,
            null,
          ),
          at,
        );
        return msgId;
      };

      const townHall = createSeedThread(
        "Studio Town Hall",
        internal.map((person) => person.id),
        null,
        null,
        null,
        nowMs - 6 * 3_600_000,
      );
      addSeedMessage(
        townHall,
        "p-maya",
        "Synthetic demo · Welcome to the studio town hall. Share what you are shipping this week and where a second pair of eyes would help.",
        undefined,
        null,
        nowMs - 6 * 3_600_000,
      );
      addSeedMessage(
        townHall,
        "p-jules",
        "Demo note: weekly stand-up notes live here. Branch a subthread when a decision needs its own room.",
        undefined,
        null,
        nowMs - 5 * 3_600_000 + 50_000,
      );
      addSeedMessage(
        townHall,
        "p-alex",
        "Motion review for Common Ground is Thursday. Add anything you want the room to look at.",
        undefined,
        null,
        nowMs - 5 * 3_600_000 + 100_000,
      );

      const bowerChat = createSeedThread(
        "Bower — Delivery & Agent Coordination",
        bowerMembers,
        bower.id,
        "project",
        bower.id,
        nowMs - 4 * 3_600_000,
      );
      addSeedMessage(
        bowerChat,
        "p-jules",
        "Synthetic demo · Bower packaging review is queued for Friday. Keep material approvals in this thread.",
        undefined,
        null,
        nowMs - 4 * 3_600_000,
      );
      addSeedMessage(
        bowerChat,
        "p-maya",
        "Please pull the two paper-stock options into the shared deck before the client call.",
        undefined,
        null,
        nowMs - 3 * 3_600_000 - 3_000_000,
      );
      const builder = new InlineDocBuilder();
      builder.progress("Working · demo agent pass", {
        meta: "Synthetic demo",
        initiallyOpen: true,
        status: "done",
        activityKind: "command",
        startedAtSeconds: Math.floor((nowMs - 3 * 3_600_000) / 1000) - 42,
        children: (children) =>
          children.steps([
            { text: "Read the packaging brief", status: "done" },
            { text: "Compared two paper stocks", status: "done" },
            { text: "Prepared the review summary", status: "done" },
          ]),
      });
      builder.diff({
        path: "packaging/bower-spec.md",
        change: "modified",
        text: "@@ synthetic demo @@\n+ Use the heavier uncoated stock for the outer sleeve.\n- Placeholder stock pending approval.",
      });
      builder.code(
        'export const bowerDemo = { status: "synthetic", stock: "uncoated-heavy" };\n',
        "ts",
      );
      builder.helmRef({
        entityType: "assignment",
        entityId: "as-bower-1",
        label: "Develop the packaging material study",
        meta: "Bower · synthetic demo",
      });
      builder.actions([
        {
          id: "demo-review",
          label: "Review change set",
          style: "primary",
          actionType: "approve_change_set",
          targetId: "cs-demo-bower",
        },
        {
          id: "demo-open",
          label: "Open assignment",
          actionType: "open_route",
          targetId: "#/projects/pr-bower",
        },
      ]);
      const agentDoc = builder.finish();
      const codexMsgId = addSeedMessage(
        bowerChat,
        "agent:codex-demo",
        agentDoc.text,
        agentDoc.blocks,
        { id: "codex-demo", name: "Codex" },
        nowMs - 3 * 3_600_000 - 2_000_000,
      );
      addSeedMessage(
        bowerChat,
        "p-alex",
        "The material study looks close. @Maya Chen can you confirm the sleeve stock in the demo?",
        undefined,
        null,
        nowMs - 3 * 3_600_000 - 1_000_000,
      );
      const at = nowMs - 3 * 3_600_000 - 1_000_000;
      const askHelm = upsertAgentSession(
        bowerChat,
        "ask-helm",
        "Ask Helm",
        "p-maya",
        "mentioned_only",
        "detailed",
        "idle",
        null,
        at,
      );
      appendUpdate(
        out,
        bowerChat.chat_id,
        null,
        "agent_state",
        toAgentSession(askHelm),
        at,
      );
      const codex = upsertAgentSession(
        bowerChat,
        "codex-demo",
        "Codex",
        "p-alex",
        "observer",
        "compact",
        "idle",
        codexMsgId,
        at,
      );
      appendUpdate(
        out,
        bowerChat.chat_id,
        null,
        "agent_state",
        toAgentSession(codex),
        at,
      );

      const design = createSeedThread(
        "Design Systems & Polish",
        internal.map((person) => person.id),
        null,
        null,
        null,
        nowMs - 2 * 3_600_000,
      );
      addSeedMessage(
        design,
        "p-sam",
        "Synthetic demo · collecting small interface fixes here so they do not get lost.",
        undefined,
        null,
        nowMs - 2 * 3_600_000,
      );
      addSeedMessage(
        design,
        "p-alex",
        "Post the exact viewport and theme when something feels off.",
        undefined,
        null,
        nowMs - 1 * 3_600_000 - 1_800_000,
      );
      addSeedMessage(
        design,
        "p-ellis",
        "Keep every example fictional; no production data in the demo seed.",
        undefined,
        null,
        nowMs - 1 * 3_600_000 - 1_200_000,
      );
      addSeedMessage(
        design,
        "p-maya",
        "Sounds good — I will drop the updated bubble spacing notes here once we review.",
        undefined,
        null,
        nowMs - 1 * 3_600_000 - 600_000,
      );

      // Seed 1:1 Direct Messages so DMs are immediately visible in the sidebar.
      const createSeedDm = (
        personA: string,
        personB: string,
        at: number,
      ): ChatRow => {
        const pairKey = [personA, personB].sort().join(":");
        const info = q.insertChat.run(
          null,
          "dm",
          pairKey,
          "",
          null,
          0,
          null,
          null,
          null,
          null,
          null,
          personA,
          0,
          at,
          "[]",
          null,
          null,
          at,
        );
        const chat = chatRow(
          q.chatById.get(int(info.lastInsertRowid)) as ChatRow | undefined,
        );
        for (const memberId of [personA, personB]) {
          q.insertDialog.run(
            chat.chat_id,
            memberId,
            memberId === personA ? "owner" : "member",
            1,
            0,
            0,
            0,
            0,
            0,
            "all",
            null,
            at,
            at,
          );
        }
        appendUpdate(out, chat.chat_id, null, "chat_created", toChat(chat), at);
        return chat;
      };
      const seededChats: ChatRow[] = [townHall, bowerChat, design];
      if (
        internal.some((p) => p.id === "p-maya") &&
        internal.some((p) => p.id === "p-jules")
      ) {
        const dmJules = createSeedDm(
          "p-maya",
          "p-jules",
          nowMs - 3 * 3_600_000,
        );
        addSeedMessage(
          dmJules,
          "p-jules",
          "Hey Maya — quick check before the client sync: are we keeping the 236px Inline pane?",
          undefined,
          null,
          nowMs - 3 * 3_600_000,
        );
        addSeedMessage(
          dmJules,
          "p-maya",
          "Yes! Keeping the 56px rail + 236px Inline pane and matching Inline’s chat bubbles.",
          undefined,
          null,
          nowMs - 3 * 3_600_000 + 180_000,
        );
        seededChats.push(dmJules);
      }
      if (
        internal.some((p) => p.id === "p-maya") &&
        internal.some((p) => p.id === "p-ellis")
      ) {
        const dmEllis = createSeedDm(
          "p-maya",
          "p-ellis",
          nowMs - 5 * 3_600_000,
        );
        addSeedMessage(
          dmEllis,
          "p-ellis",
          "Dropped the Codex agent into #2 Bower so we can test progress blocks live.",
          undefined,
          null,
          nowMs - 5 * 3_600_000,
        );
        seededChats.push(dmEllis);
      }
      for (const chat of seededChats)
        q.markDialogsRead.run(chat.last_msg_id, chat.chat_id);
    });
  }

  seedDemo();

  return {
    bootstrap,
    difference,
    replayVisibleUpdates,
    history,
    createChat,
    spawnSubthread,
    updateInfo,
    setDialogState,
    sendMessage,
    editMessage,
    deleteMessages,
    toggleReaction,
    invokeAction,
    configureAgent,
    typing,
    sendAgentMessage,
    editAgentMessage,
    setAgentState,
    getAgentSession,
    onMessage(listener: (event: InlineMessageEvent) => void) {
      messageListeners.add(listener);
      return () => {
        messageListeners.delete(listener);
      };
    },
    onUpdate(listener: InlineUpdateListener) {
      updateListeners.add(listener);
      return () => {
        updateListeners.delete(listener);
      };
    },
    projectUpdate,
    canSeeChat,
    canSeeChatRow,
    currentSeq,
    getChat,
    read,
    close() {
      updateListeners.clear();
      messageListeners.clear();
    },
  };
}

export type InlineChatStore = ReturnType<typeof createInlineChatStore>;
