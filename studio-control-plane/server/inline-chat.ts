import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  inlineActionInvokeParamsSchema,
  inlineAgentConfigureParamsSchema,
  inlineChatCreateParamsSchema,
  inlineChatHistoryParamsSchema,
  inlineChatSpawnSubthreadParamsSchema,
  inlineChatTypingParamsSchema,
  inlineChatUpdateInfoParamsSchema,
  inlineDialogSetStateParamsSchema,
  inlineMessageDeleteParamsSchema,
  inlineMessageEditParamsSchema,
  inlineMessageSendParamsSchema,
  inlineReactionToggleParamsSchema,
  inlineRpcMutationMethods,
  inlineRpcRequestSchema,
  inlineSyncDifferenceParamsSchema,
  type InlineRpcError,
  type InlineRpcResponse,
  type InlineRpcResult,
  type InlineServerUpdate,
} from "../shared/inline-types.js";
import type { Person, StudioState } from "../shared/types.js";
import { DomainError, domainErrorBody } from "./domain.js";
import {
  createInlineChatStore,
  type InlineAgentSender,
  type InlineChatStore,
} from "./inline-chat-store.js";
import type { AuthorizedStudioSnapshot } from "./studio-change.js";

const HEARTBEAT_MS = 25_000;
const MAX_STREAMS = 256;
/** Replay covers ordinary reconnects; older gaps come from `sync.difference`. */
const REPLAY_LIMIT = 1000;

const streamQuerySchema = z
  .object({
    sessionId: z.uuid(),
    sinceSeq: z.coerce
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .optional(),
  })
  .passthrough();

type LiveStream = {
  id: string;
  actor: Person;
  identity: string;
  request: Request;
  response?: Response;
  seenAt: number;
};

export interface MountInlineChatOptions {
  db: DatabaseSync;
  read: () => StudioState;
  readAuthorizedSnapshot: (req: Request) => Promise<AuthorizedStudioSnapshot>;
  now: () => Date;
  demo: boolean;
}

export function mountInlineChat(app: Express, options: MountInlineChatOptions) {
  const store = createInlineChatStore(options);
  const streams = new Map<string, LiveStream>();
  let closed = false,
    sweeping = false;

  function identityFor(
    req: Request,
    snapshot: AuthorizedStudioSnapshot,
  ): string {
    return (
      snapshot.session?.session.id ??
      createHash("sha256")
        .update(req.headers.cookie ?? "")
        .digest("hex")
    );
  }

  function removeStream(session: LiveStream): void {
    if (streams.get(session.id) !== session) return;
    streams.delete(session.id);
    const response = session.response;
    session.response = undefined;
    if (response && !response.destroyed && !response.writableEnded)
      response.end();
  }

  function send(session: LiveStream, event: string, data: unknown): boolean {
    const response = session.response;
    if (!response || response.destroyed || response.writableEnded) return false;
    // Never let a stalled tab grow an unbounded in-process buffer.
    if (response.writableLength > 256 * 1024) {
      removeStream(session);
      response.destroy();
      return false;
    }
    try {
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      removeStream(session);
      return false;
    }
    return true;
  }

  function updateVisibleTo(actor: Person, update: InlineServerUpdate): boolean {
    if (update.targetPersonId !== null && update.targetPersonId !== actor.id)
      return false;
    if (update.chatId === null) return update.targetPersonId !== null;
    return store.canSeeChat(actor, update.chatId);
  }

  const unsubscribe = store.onUpdate((update) => {
    if (streams.size === 0) return;
    const hasBlocks =
      (update.kind === "new_message" ||
        update.kind === "edit_message" ||
        update.kind === "reaction") &&
      !!update.payload.blocks?.length;
    // Redaction needs the raw studio state; read it once per broadcast, not per tab.
    const state = hasBlocks ? options.read() : undefined;
    for (const session of [...streams.values()]) {
      if (!updateVisibleTo(session.actor, update)) continue;
      send(
        session,
        "update",
        store.projectUpdate(session.actor, update, state),
      );
    }
  });

  async function sweep(): Promise<void> {
    if (sweeping || closed) return;
    sweeping = true;
    try {
      for (const session of [...streams.values()]) {
        if (streams.get(session.id) !== session) continue;
        try {
          const snapshot = await options.readAuthorizedSnapshot(
            session.request,
          );
          if (
            !snapshot.actor ||
            snapshot.actor.active === false ||
            snapshot.agent ||
            snapshot.actor.id !== session.actor.id ||
            identityFor(session.request, snapshot) !== session.identity
          ) {
            removeStream(session);
            continue;
          }
          session.actor = snapshot.actor;
          session.seenAt = options.now().getTime();
          send(session, "heartbeat", {
            serverTime: options.now().toISOString(),
          });
        } catch {
          removeStream(session);
        }
      }
    } finally {
      sweeping = false;
    }
  }

  const timer = setInterval(() => {
    void sweep();
  }, HEARTBEAT_MS);
  timer.unref();

  function handler(fn: (req: Request, res: Response) => Promise<void> | void) {
    return (req: Request, res: Response) => {
      void Promise.resolve()
        .then(() => fn(req, res))
        .catch((error) => {
          if (res.headersSent) {
            res.end();
            return;
          }
          if (error instanceof DomainError)
            res.status(error.status).json(domainErrorBody(error));
          else if (error instanceof z.ZodError)
            res
              .status(422)
              .json({
                error: "Check the Inline Chat request and try again.",
                code: "INLINE_REQUEST_INVALID",
              });
          else
            res
              .status(500)
              .json({
                error:
                  "Inline Chat could not complete this request. Try again.",
                code: "INLINE_RPC_FAILED",
              });
        });
    };
  }

  app.get(
    "/api/inline/stream",
    handler(async (req, res) => {
      if (closed)
        throw new DomainError(
          503,
          "Inline Chat is restarting.",
          "INLINE_RESTARTING",
        );
      // EventSource is a GET that registers a live tab; enforce the same origin
      // rules as a mutation and keep agent bearer tokens out of the browser stream.
      const fetchSite = req.get("Sec-Fetch-Site");
      const expectedOrigin = `${req.protocol}://${req.get("host")}`;
      if (
        fetchSite === "cross-site" ||
        fetchSite === "same-site" ||
        (req.headers.origin !== undefined &&
          req.headers.origin !== expectedOrigin)
      ) {
        throw new DomainError(
          403,
          "Origin is not permitted",
          "ORIGIN_NOT_PERMITTED",
        );
      }
      const parsed = streamQuerySchema.safeParse(req.query);
      if (!parsed.success)
        throw new DomainError(
          400,
          "Use a valid Inline Chat stream session.",
          "INLINE_STREAM_INVALID",
        );
      const snapshot = await options.readAuthorizedSnapshot(req);
      if (!snapshot.actor)
        throw new DomainError(
          401,
          "Sign in to use Inline Chat.",
          "AUTH_REQUIRED",
        );
      if (snapshot.agent)
        throw new DomainError(
          403,
          "Agent tokens poll sync.difference instead of opening the browser stream.",
          "INLINE_STREAM_BROWSER_ONLY",
        );
      if (snapshot.actor.active === false)
        throw new DomainError(
          403,
          "This account is inactive.",
          "INLINE_ACCOUNT_INACTIVE",
        );

      const { sessionId, sinceSeq = 0 } = parsed.data;
      let session = streams.get(sessionId);
      const identity = identityFor(req, snapshot);
      if (
        session &&
        (session.actor.id !== snapshot.actor.id ||
          session.identity !== identity)
      ) {
        throw new DomainError(
          409,
          "Open a new Inline Chat stream.",
          "INLINE_STREAM_CONFLICT",
        );
      }
      if (!session) {
        if (streams.size >= MAX_STREAMS)
          throw new DomainError(
            429,
            "Close another Helm tab to connect Inline Chat.",
            "INLINE_STREAM_LIMIT",
          );
        session = {
          id: sessionId,
          actor: snapshot.actor,
          identity,
          request: req,
          seenAt: options.now().getTime(),
        };
        streams.set(sessionId, session);
      }
      const previous = session.response;
      session.response = res;
      session.request = req;
      session.seenAt = options.now().getTime();
      if (previous && previous !== res) previous.end();

      res.status(200).set({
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
        if (streams.get(owned.id) === owned) streams.delete(owned.id);
      });

      for (const update of store.replayVisibleUpdates(
        snapshot.actor,
        sinceSeq,
        REPLAY_LIMIT,
      )) {
        if (!send(session, "update", update)) break;
      }
    }),
  );

  function parseParams<T>(schema: z.ZodType<T>, value: unknown): T {
    return schema.parse(value);
  }

  function agentSender(
    snapshot: AuthorizedStudioSnapshot,
  ): InlineAgentSender | undefined {
    return snapshot.agent
      ? { id: snapshot.agent.record.id, name: snapshot.agent.record.name }
      : undefined;
  }

  function dispatch(
    actor: Person,
    agent: InlineAgentSender | undefined,
    state: StudioState,
    method: string,
    params: unknown,
  ): unknown {
    switch (method) {
      case "sync.bootstrap":
        return store.bootstrap(actor);
      case "sync.difference":
        return store.difference(
          actor,
          parseParams(inlineSyncDifferenceParamsSchema, params),
        );
      case "chat.create":
        return store.createChat(
          actor,
          parseParams(inlineChatCreateParamsSchema, params),
        );
      case "chat.spawnSubthread":
        return store.spawnSubthread(
          actor,
          parseParams(inlineChatSpawnSubthreadParamsSchema, params),
        );
      case "chat.updateInfo":
        return store.updateInfo(
          actor,
          parseParams(inlineChatUpdateInfoParamsSchema, params),
        );
      case "chat.history":
        return store.history(
          actor,
          parseParams(inlineChatHistoryParamsSchema, params),
        );
      case "dialog.setState":
        return store.setDialogState(
          actor,
          parseParams(inlineDialogSetStateParamsSchema, params),
        );
      case "message.send":
        return store.sendMessage(
          actor,
          parseParams(inlineMessageSendParamsSchema, params),
          agent,
          state,
        );
      case "message.edit":
        return store.editMessage(
          actor,
          parseParams(inlineMessageEditParamsSchema, params),
          agent,
        );
      case "message.delete":
        return store.deleteMessages(
          actor,
          parseParams(inlineMessageDeleteParamsSchema, params),
          agent,
        );
      case "reaction.toggle":
        return store.toggleReaction(
          actor,
          parseParams(inlineReactionToggleParamsSchema, params),
        );
      case "action.invoke":
        return store.invokeAction(
          actor,
          parseParams(inlineActionInvokeParamsSchema, params),
        );
      case "agent.configure":
        return store.configureAgent(
          actor,
          parseParams(inlineAgentConfigureParamsSchema, params),
        );
      case "chat.typing": {
        const input = parseParams(inlineChatTypingParamsSchema, params);
        store.typing(actor, input.chatId);
        return { chatId: input.chatId };
      }
      default:
        throw new DomainError(
          404,
          "Unknown Inline Chat method.",
          "INLINE_METHOD_UNKNOWN",
        );
    }
  }

  app.post(
    "/api/inline/rpc",
    handler(async (req, res) => {
      if (closed)
        throw new DomainError(
          503,
          "Inline Chat is restarting.",
          "INLINE_RESTARTING",
        );
      const parsed = inlineRpcRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json({
            error:
              "Use a single Inline Chat call or a batch of at most twenty.",
            code: "INLINE_RPC_INVALID",
          });
        return;
      }
      const snapshot = await options.readAuthorizedSnapshot(req);
      if (!snapshot.actor)
        throw new DomainError(
          401,
          "Sign in to use Inline Chat.",
          "AUTH_REQUIRED",
        );
      if (snapshot.actor.active === false)
        throw new DomainError(
          403,
          "This account is inactive.",
          "INLINE_ACCOUNT_INACTIVE",
        );
      const actor = snapshot.actor;
      const agent = agentSender(snapshot);
      const calls = "calls" in parsed.data ? parsed.data.calls : [parsed.data];
      const results: InlineRpcResult[] = [];
      for (const call of calls) {
        try {
          if (
            agent &&
            inlineRpcMutationMethods.has(call.method) &&
            snapshot.agent?.record.scope !== "write"
          ) {
            const error: InlineRpcError = {
              message: "This agent token has read-only access",
              code: "AGENT_WRITE_REQUIRED",
              status: 403,
            };
            results.push({
              ...(call.id ? { id: call.id } : {}),
              ok: false,
              error,
            });
            continue;
          }
          results.push({
            ...(call.id ? { id: call.id } : {}),
            ok: true,
            result: dispatch(
              actor,
              agent,
              snapshot.state,
              call.method,
              call.params,
            ),
          });
        } catch (error) {
          if (error instanceof DomainError) {
            results.push({
              ...(call.id ? { id: call.id } : {}),
              ok: false,
              error: {
                message: error.message,
                ...(error.code ? { code: error.code } : {}),
                status: error.status,
              },
            });
          } else if (error instanceof z.ZodError) {
            const issue = error.issues[0];
            const detail = issue
              ? `${issue.path.join(".") || "params"}: ${issue.message}`
              : "Check the request.";
            results.push({
              ...(call.id ? { id: call.id } : {}),
              ok: false,
              error: {
                message: `Invalid ${call.method} parameters (${detail})`,
                code: "INLINE_INVALID_PARAMS",
                status: 422,
              },
            });
          } else {
            console.error(
              "Inline Chat RPC failed",
              error instanceof Error ? error.message : "Unknown error",
            );
            results.push({
              ...(call.id ? { id: call.id } : {}),
              ok: false,
              error: {
                message: "Inline Chat could not complete this request.",
                code: "INLINE_RPC_FAILED",
                status: 500,
              },
            });
          }
        }
      }
      const response: InlineRpcResponse = { results, seq: store.currentSeq() };
      res.json(response);
    }),
  );

  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    unsubscribe();
    for (const session of [...streams.values()]) removeStream(session);
    streams.clear();
    store.close();
  }

  return { close, store, streamSessions: streams };
}

export type InlineChatMount = ReturnType<typeof mountInlineChat>;
export type { InlineChatStore };
