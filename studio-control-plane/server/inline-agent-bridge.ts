import {
  InlineDocBuilder,
  InlineProgressPresenter,
  progressLabel,
  type InlineBlock,
  type InlineStepStatus,
} from "../shared/inline-blocks.js";
import type {
  InlineAgentSession,
  InlineChat,
  InlineMessage,
  InlineServerUpdate,
  InlineSyncBootstrapResult,
} from "../shared/inline-types.js";
import type {
  Assignment,
  Person,
  Project,
  StudioState,
} from "../shared/types.js";
import {
  assistantTools,
  type Dataset,
  type ToolContext,
} from "./assistant-tools.js";
import { visibleState } from "./domain.js";
import { personDisplayName } from "./team-profiles.js";

/**
 * In-thread `@helm` bridge.
 *
 * The bridge is deliberately model-free: it runs the same read tools the
 * assistant uses, deterministically summarizes their output, and streams the
 * real tool lookups into one Inline progress message. It never calls an external
 * provider and never reads outside `visibleState`, so it cannot reveal records
 * the author could not already open in Helm.
 */

const ASK_HELM_AGENT_ID = "ask-helm";
const ASK_HELM_BOT_NAME = "Helm";
const HELM_MENTION = /(^|[^\p{L}\p{N}_])@helm(?![\p{L}\p{N}_])/iu;
const STOP_WORDS = new Set([
  "about",
  "blocker",
  "blockers",
  "blocking",
  "check",
  "current",
  "doing",
  "from",
  "helm",
  "need",
  "open",
  "please",
  "project",
  "review",
  "status",
  "studio",
  "that",
  "their",
  "there",
  "these",
  "this",
  "what",
  "when",
  "where",
  "which",
  "with",
  "work",
]);

interface InlineAgentBridgeSend {
  chatId: number;
  agentId: string;
  botName: string;
  ownerPersonId: string;
  text: string;
  blocks?: InlineBlock[];
  countsAsUnread?: boolean;
}

interface InlineAgentBridgeEdit {
  chatId: number;
  agentId: string;
  msgId: number;
  text: string;
  blocks?: InlineBlock[];
}

interface InlineAgentBridgeState {
  chatId: number;
  agentId: string;
  botName: string;
  ownerPersonId: string;
  mode?: InlineAgentSession["mode"];
  outputMode?: InlineAgentSession["outputMode"];
  state?: InlineAgentSession["state"];
  statusMsgId?: number | null;
}

export interface InlineAgentBridgeEvent {
  message: InlineMessage;
  chat: InlineChat;
  actor: Person;
}

/**
 * Structural contract for Agent 2's store. Expressed here rather than imported so
 * the bridge stays independent of store internals; the optional lookup lets the
 * bridge honor an already-configured `active` mode when the store exposes it.
 */
export interface InlineAgentBridgeStore {
  onMessage(
    listener: (event: InlineAgentBridgeEvent) => void,
  ): void | (() => void);
  sendAgentMessage(input: InlineAgentBridgeSend): {
    message: InlineMessage;
    seq: number;
  };
  editAgentMessage(input: InlineAgentBridgeEdit): {
    message: InlineMessage;
    seq: number;
  };
  setAgentState(input: InlineAgentBridgeState): {
    session: InlineAgentSession;
    seq: number;
  };
  bootstrap?(actor: Person): InlineSyncBootstrapResult;
  onUpdate?(
    listener: (update: InlineServerUpdate) => void,
  ): void | (() => void);
  getAgentSession?(
    chatId: number,
    agentId: string,
  ): InlineAgentSession | undefined;
  agentSession?(
    chatId: number,
    agentId: string,
  ): InlineAgentSession | undefined;
}

export interface InlineAgentBridgeOptions {
  store: InlineAgentBridgeStore;
  read: () => StudioState;
  now: () => Date;
}

interface Step {
  label: string;
  status: InlineStepStatus;
}

interface ToolDefinitionLike {
  input: {
    safeParse(
      value: unknown,
    ): { success: true; data?: unknown } | { success: false };
  };
  run(context: ToolContext, input: unknown): unknown;
}

interface ProjectContextResult {
  project: Pick<
    Project,
    "name" | "purpose" | "description" | "status" | "health"
  >;
  readiness: {
    openAssignments: number;
    blockedAssignments: number;
    overdueAssignments: number;
    reviewsAwaitingActor: number;
    unmetObligations: number;
    unplannedDeliverables: number;
  };
  remainingEffort: {
    knownHours: number;
    unknownAssignments: number;
    complete: boolean;
  };
  blockers: {
    assignment: { id: string };
    text: string;
    maker: { id: string } | null;
  }[];
  overdue: { assignment: { id: string }; dueDate: string }[];
  limitations: string[];
}

function clip(value: string, limit: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= limit
    ? text
    : `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function firstName(person: Person): string {
  return personDisplayName(person).split(/\s+/)[0] || personDisplayName(person);
}

function projectOf(state: StudioState, chat: InlineChat): string | null {
  if (chat.projectId) return chat.projectId;
  if (!chat.entityId) return null;
  if (chat.entityType === "project")
    return state.projects.some((project) => project.id === chat.entityId)
      ? chat.entityId
      : null;
  if (chat.entityType === "assignment")
    return (
      state.assignments.find((task) => task.id === chat.entityId)?.projectId ??
      null
    );
  if (chat.entityType === "deliverable")
    return (
      state.deliverables.find((item) => item.id === chat.entityId)?.projectId ??
      null
    );
  return null;
}

function canReadChat(
  state: StudioState,
  actor: Person,
  chat: InlineChat,
): boolean {
  if (!chat.projectId) return actor.type !== "Contractor";
  if (actor.type === "Contractor")
    return Boolean(actor.projectIds?.includes(chat.projectId));
  return state.projects.some((project) => project.id === chat.projectId);
}

function searchTerm(text: string): string | null {
  const quoted =
    /"([^"]{2,80})"/.exec(text)?.[1] ??
    /\bsearch(?:\s+for)?\s+([^.,;!?\n]{2,80})/i.exec(text)?.[1];
  if (quoted) {
    const cleaned = clip(quoted, 80);
    return cleaned.length >= 2 ? cleaned : null;
  }
  const words = text
    .replace(HELM_MENTION, " ")
    .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word.toLowerCase()));
  return words.length === 1 ? words[0]! : null;
}

function elapsed(
  now: () => Date,
  startedAtSeconds: number,
  status: "running" | "done" | "failed",
): string {
  return progressLabel(startedAtSeconds, now().getTime() / 1000, status);
}

export function createInlineAgentBridge({
  store,
  read,
  now,
}: InlineAgentBridgeOptions): { close(): void } {
  const seen = new Set<string>();
  const working = new Set<number>();
  const presenters = new Set<InlineProgressPresenter>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const sessions = new Map<number, InlineAgentSession>();
  const sessionsChecked = new Set<number>();
  let closed = false;

  function remember(key: string): void {
    seen.add(key);
    if (seen.size <= 5000) return;
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }

  function sessionFor(
    chatId: number,
    actor: Person,
  ): InlineAgentSession | undefined {
    const lookup = store.getAgentSession ?? store.agentSession;
    if (lookup) {
      try {
        const session = lookup.call(store, chatId, ASK_HELM_AGENT_ID);
        if (session) sessions.set(chatId, session);
        return session;
      } catch {
        return undefined;
      }
    }
    if (sessions.has(chatId)) return sessions.get(chatId);
    if (sessionsChecked.has(chatId) || !store.bootstrap) return undefined;
    try {
      const snapshot = store.bootstrap(actor);
      for (const session of snapshot.agentSessions)
        sessions.set(session.chatId, session);
    } catch {
      return undefined;
    }
    sessionsChecked.add(chatId);
    return sessions.get(chatId);
  }

  function schedule(job: () => Promise<void>): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      void job().catch(() => undefined);
    }, 0);
    timer.unref?.();
    timers.add(timer);
  }

  function callTool(
    name: string,
    input: unknown,
    context: ToolContext,
  ): unknown {
    const definition = assistantTools.find(
      (item) => item.name === name,
    ) as unknown as ToolDefinitionLike | undefined;
    if (!definition) throw new Error(`Unknown assistant tool: ${name}`);
    const parsed = definition.input.safeParse(input);
    if (!parsed.success) throw new Error(`Invalid input for ${name}`);
    return definition.run(context, parsed.data);
  }

  async function respond(event: InlineAgentBridgeEvent): Promise<void> {
    const { message, chat, actor } = event;
    if (closed || !message || !chat || !actor) return;
    if (message.authorId.startsWith("agent:")) return;
    const key = `${chat.chatId}:${message.msgId}`;
    if (seen.has(key)) return;
    remember(key);

    const session = sessionFor(chat.chatId, actor);
    const mode = session?.mode ?? "mentioned_only";
    if (mode === "observer") return;
    const mentioned = HELM_MENTION.test(message.text ?? "");
    if (mode !== "active" && !mentioned) return;
    if (working.has(chat.chatId)) return;

    const raw = read();
    if (!canReadChat(raw, actor, chat)) return;

    const outputMode = session?.outputMode ?? "detailed";
    const ownerPersonId = session?.ownerPersonId ?? actor.id;
    const context: ToolContext = {
      state: visibleState(raw, actor),
      actor,
      datasets: [] as Dataset[],
    };
    const projectId = projectOf(context.state, chat);
    const term = searchTerm(message.text ?? "");
    const steps: Step[] = [
      { label: "Read studio snapshot", status: "pending" },
    ];
    if (projectId)
      steps.push({ label: "Read project context", status: "pending" });
    if (term)
      steps.push({
        label: `Searched records for “${clip(term, 40)}”`,
        status: "pending",
      });
    const startedAtSeconds = now().getTime() / 1000;
    const opener = `@${personDisplayName(actor)} is asking Helm…`;
    const progressDoc = (
      status: "running" | "done" | "failed",
      open: boolean,
    ) => {
      const builder = new InlineDocBuilder();
      builder.paragraph(opener);
      const children = new InlineDocBuilder();
      children.steps(
        steps.map((step) => ({ text: step.label, status: step.status })),
      );
      builder.progress(elapsed(now, startedAtSeconds, status), {
        initiallyOpen: open,
        startedAtSeconds,
        status,
        activityKind: "think",
        children,
      });
      return builder.finish();
    };
    const update = (): void => {
      if (!presenter) return;
      presenter.update(progressDoc("running", outputMode === "detailed"));
    };
    const runStep = async <T>(label: string, action: () => T): Promise<T> => {
      const step: Step = steps.find((item) => item.label === label) ?? {
        label,
        status: "pending",
      };
      if (!steps.includes(step)) steps.push(step);
      step.status = "running";
      update();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 0);
        timer.unref?.();
      });
      try {
        const result = action();
        step.status = "done";
        update();
        return result;
      } catch (error) {
        step.status = "failed";
        update();
        throw error;
      }
    };

    let presenter: InlineProgressPresenter | undefined;
    let progressMsgId: number | null = null;
    let finalText = "";
    let finalBlocks: InlineBlock[] | undefined;

    try {
      if (outputMode !== "final_only") {
        const initial = progressDoc("running", outputMode === "detailed");
        const posted = store.sendAgentMessage({
          chatId: chat.chatId,
          agentId: ASK_HELM_AGENT_ID,
          botName: ASK_HELM_BOT_NAME,
          ownerPersonId,
          text: initial.text,
          blocks: initial.blocks,
          countsAsUnread: false,
        });
        progressMsgId = posted.message.msgId;
        presenter = new InlineProgressPresenter({
          now: () => now().getTime(),
          onEdit: (edit) => {
            if (closed || progressMsgId === null) return;
            store.editAgentMessage({
              chatId: chat.chatId,
              agentId: ASK_HELM_AGENT_ID,
              msgId: progressMsgId,
              text: edit.text,
              blocks: edit.blocks,
            });
          },
          onError: () => undefined,
        });
        presenters.add(presenter);
      }
      store.setAgentState({
        chatId: chat.chatId,
        agentId: ASK_HELM_AGENT_ID,
        botName: ASK_HELM_BOT_NAME,
        ownerPersonId,
        mode,
        outputMode,
        state: "working",
        statusMsgId: progressMsgId,
      });

      await runStep("Read studio snapshot", () =>
        callTool("studio_snapshot", {}, context),
      );
      let projectResult: ProjectContextResult | undefined;
      if (projectId) {
        projectResult = (await runStep("Read project context", () =>
          callTool("project_context", { projectId, limit: 10 }, context),
        )) as ProjectContextResult;
      }
      if (term) {
        await runStep(`Searched records for “${clip(term, 40)}”`, () =>
          callTool("search_records", { query: term, limit: 8 }, context),
        );
      }

      const answer = projectId
        ? summarizeProject(context.state, actor, projectId, projectResult)
        : summarizeStudio(context.state, actor, projectResult);
      finalText = answer.text;
      finalBlocks = answer.blocks;

      if (closed) {
        try {
          store.setAgentState({
            chatId: chat.chatId,
            agentId: ASK_HELM_AGENT_ID,
            botName: ASK_HELM_BOT_NAME,
            ownerPersonId,
            mode,
            outputMode,
            state: "idle",
            statusMsgId: progressMsgId,
          });
        } catch {
          /* the store may already be closing */
        }
        return;
      }
      if (presenter) {
        await presenter.finish(progressDoc("done", false));
      }
      const sent = store.sendAgentMessage({
        chatId: chat.chatId,
        agentId: ASK_HELM_AGENT_ID,
        botName: ASK_HELM_BOT_NAME,
        ownerPersonId,
        text: finalText,
        blocks: finalBlocks,
        countsAsUnread: true,
      });
      store.setAgentState({
        chatId: chat.chatId,
        agentId: ASK_HELM_AGENT_ID,
        botName: ASK_HELM_BOT_NAME,
        ownerPersonId,
        mode,
        outputMode,
        state: "idle",
        statusMsgId: sent.message.msgId,
      });
    } catch {
      if (closed) return;
      try {
        if (presenter) {
          await presenter.finish(progressDoc("failed", false));
        } else if (progressMsgId !== null) {
          const failed = progressDoc("failed", false);
          store.editAgentMessage({
            chatId: chat.chatId,
            agentId: ASK_HELM_AGENT_ID,
            msgId: progressMsgId,
            text: failed.text,
            blocks: failed.blocks,
          });
        }
      } catch {
        /* the failure notice below still tells the thread what happened */
      }
      let statusMsgId: number | null = progressMsgId;
      try {
        const notice = new InlineDocBuilder();
        notice.paragraph(
          "Helm stopped before finishing. No studio records were changed.",
        );
        const document = notice.finish();
        statusMsgId = store.sendAgentMessage({
          chatId: chat.chatId,
          agentId: ASK_HELM_AGENT_ID,
          botName: ASK_HELM_BOT_NAME,
          ownerPersonId,
          text: document.text,
          blocks: document.blocks,
          countsAsUnread: true,
        }).message.msgId;
      } catch {
        /* keep the progress row as the status pointer */
      }
      try {
        store.setAgentState({
          chatId: chat.chatId,
          agentId: ASK_HELM_AGENT_ID,
          botName: ASK_HELM_BOT_NAME,
          ownerPersonId,
          mode,
          outputMode,
          state: "error",
          statusMsgId,
        });
      } catch {
        /* the next message will retry the state transition */
      }
    } finally {
      if (presenter) {
        presenter.dispose();
        presenters.delete(presenter);
      }
      working.delete(chat.chatId);
    }
  }

  const unsubscribe = store.onMessage((event) => {
    if (closed) return;
    // Never answer the agent's own messages, and never let a slow reply hold the
    // store's commit path. The per-chat working set makes later messages wait.
    if (event.message.authorId.startsWith("agent:")) return;
    schedule(() => respond(event));
  });
  const unsubscribeUpdate = store.onUpdate?.((update) => {
    if (
      update.kind === "agent_state" &&
      update.payload.agentId === ASK_HELM_AGENT_ID &&
      update.chatId !== null
    ) {
      sessions.set(update.chatId, update.payload);
      sessionsChecked.add(update.chatId);
    }
  });

  return {
    close(): void {
      closed = true;
      for (const presenter of presenters) presenter.dispose();
      presenters.clear();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (typeof unsubscribe === "function") unsubscribe();
      if (typeof unsubscribeUpdate === "function") unsubscribeUpdate();
    },
  };
}

interface AnswerDocument {
  text: string;
  blocks: InlineBlock[];
}

function assignmentMeta(task: Assignment, today: string): string {
  const due = task.dueDate
    ? `${task.dueDate < today ? "overdue " : ""}due ${task.dueDate}`
    : "no due date";
  return `${task.status} · ${due}`;
}

function summarizeProject(
  state: StudioState,
  actor: Person,
  projectId: string,
  context: ProjectContextResult | undefined,
): AnswerDocument {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return summarizeStudio(state, actor, undefined);
  const today = state.studio.today;
  const open = state.assignments.filter(
    (task) =>
      task.projectId === projectId && !task.abandoned && task.status !== "Done",
  );
  const blocked = open.filter((task) => task.blocker?.trim());
  const overdue = open.filter(
    (task) => task.dueDate !== null && task.dueDate < today,
  );
  const reviews = state.reviews.filter(
    (review) =>
      review.status === "Pending" &&
      review.reviewerId === actor.id &&
      review.projectId === projectId,
  );
  const readiness = context?.readiness;
  const unknownEffort =
    context?.remainingEffort.unknownAssignments ??
    open.filter((task) => task.remainingHours === null).length;

  const paragraphs: string[] = [];
  const purpose = project.purpose || project.description;
  paragraphs.push(
    `@${firstName(actor)} asked about ${project.name}.${purpose ? ` Purpose: ${clip(purpose, 150)}` : ""}`,
  );
  paragraphs.push(
    `${readiness?.openAssignments ?? open.length} open assignment${(readiness?.openAssignments ?? open.length) === 1 ? "" : "s"}, ` +
      `${readiness?.blockedAssignments ?? blocked.length} blocked, ${readiness?.overdueAssignments ?? overdue.length} overdue.` +
      (reviews.length
        ? ` ${reviews.length} review${reviews.length === 1 ? "" : "s"} waiting on you.`
        : ""),
  );
  const pressure = [
    ...blocked.map((task) => `${task.title} — ${clip(task.blocker, 90)}`),
    ...overdue.map((task) => `${task.title} — due ${task.dueDate}`),
  ];
  if (pressure.length > 0)
    paragraphs.push(`At risk: ${pressure.slice(0, 3).join("; ")}.`);
  const limits: string[] = [];
  if (unknownEffort > 0)
    limits.push(
      `${unknownEffort} open assignment${unknownEffort === 1 ? " has" : "s have"} no remaining-hours estimate`,
    );
  if (readiness?.unmetObligations)
    limits.push(
      `${readiness.unmetObligations} deliverable requirement${readiness.unmetObligations === 1 ? " is" : "s are"} unmet`,
    );
  if (readiness?.unplannedDeliverables)
    limits.push(
      `${readiness.unplannedDeliverables} undelivered deliverable${readiness.unplannedDeliverables === 1 ? " has" : "s have"} no open plan`,
    );
  if (limits.length === 0 && context)
    limits.push(
      "recorded evidence is bounded; no complete dependency schedule or capacity view is available",
    );
  if (limits.length > 0)
    paragraphs.push(`Limits: ${limits.slice(0, 2).join("; ")}.`);

  const next: string[] = [];
  if (blocked[0]) next.push(`Clear the blocker on ${blocked[0].title}.`);
  if (overdue[0])
    next.push(`Replan ${overdue[0].title}, due ${overdue[0].dueDate}.`);
  if (reviews[0])
    next.push(
      `Decide the pending review on ${state.assignments.find((task) => task.id === reviews[0]!.assignmentId)?.title ?? "the submitted work"}.`,
    );
  if (unknownEffort > 0)
    next.push(
      `Add remaining-hours estimates for ${unknownEffort} assignment${unknownEffort === 1 ? "" : "s"}.`,
    );
  if (next.length < 2 && project.forecastDate)
    next.push(`Confirm the ${project.forecastDate} forecast date.`);
  if (next.length < 2)
    next.push(
      `Confirm the next milestone with ${state.people.find((person) => person.id === project.deliveryOwnerId)?.name ?? "the delivery owner"}.`,
    );
  paragraphs.push(`Next: ${next.slice(0, 4).join(" ")}`);

  const builder = new InlineDocBuilder();
  for (const paragraph of paragraphs) builder.paragraph(paragraph);
  builder.helmRef({
    entityType: "project",
    entityId: project.id,
    label: project.name,
    meta: `${project.status} · ${project.health}`,
  });
  const refs = [...blocked, ...overdue, ...open]
    .filter(
      (task, index, all) =>
        all.findIndex((item) => item.id === task.id) === index,
    )
    .slice(0, 3);
  for (const task of refs)
    builder.helmRef({
      entityType: "assignment",
      entityId: task.id,
      label: task.title,
      meta: assignmentMeta(task, today),
    });
  builder.actions([
    {
      id: `open-project-${project.id}`,
      label: "Open project",
      style: "default",
      actionType: "open_route",
      targetId: `projects/${project.id}`,
    },
  ]);
  return builder.finish();
}

function summarizeStudio(
  state: StudioState,
  actor: Person,
  _context: ProjectContextResult | undefined,
): AnswerDocument {
  const today = state.studio.today;
  const open = state.assignments.filter(
    (task) => !task.abandoned && task.status !== "Done",
  );
  const mine = open.filter((task) => task.makerId === actor.id);
  const overdue = open.filter(
    (task) => task.dueDate !== null && task.dueDate < today,
  );
  const blocked = open.filter((task) => task.blocker?.trim());
  const reviews = state.reviews.filter(
    (review) => review.status === "Pending" && review.reviewerId === actor.id,
  );

  const paragraphs = [
    `Studio on ${today}: ${open.length} open assignment${open.length === 1 ? "" : "s"}, ${mine.length} assigned to ${firstName(actor)}, ${overdue.length} overdue, ${reviews.length} review${reviews.length === 1 ? "" : "s"} waiting on you.`,
  ];
  const pressure = [
    ...blocked.map((task) => `${task.title} — ${clip(task.blocker, 90)}`),
    ...overdue.map((task) => `${task.title} — due ${task.dueDate}`),
  ];
  if (pressure.length > 0)
    paragraphs.push(`At risk: ${pressure.slice(0, 3).join("; ")}.`);
  const next: string[] = [];
  if (overdue[0]) next.push(`Replan ${overdue[0].title}.`);
  if (blocked[0]) next.push(`Clear the blocker on ${blocked[0].title}.`);
  if (reviews[0])
    next.push(
      `Decide the review on ${state.assignments.find((task) => task.id === reviews[0]!.assignmentId)?.title ?? "the submitted work"}.`,
    );
  if (next.length === 0)
    next.push("No overdue or blocked work is recorded for you.");
  paragraphs.push(`Next: ${next.slice(0, 3).join(" ")}`);

  const builder = new InlineDocBuilder();
  for (const paragraph of paragraphs) builder.paragraph(paragraph);
  const relevant = [
    ...reviews.map((review) =>
      state.assignments.find((task) => task.id === review.assignmentId),
    ),
    ...overdue,
    ...blocked,
    ...mine,
  ]
    .filter((task): task is Assignment => Boolean(task))
    .filter(
      (task, index, all) =>
        all.findIndex((item) => item.id === task.id) === index,
    )
    .slice(0, 3);
  for (const task of relevant)
    builder.helmRef({
      entityType: "assignment",
      entityId: task.id,
      label: task.title,
      meta: assignmentMeta(task, today),
    });
  return builder.finish();
}
