import { z } from "zod";

/**
 * Structural block engine for Inline messages, ported from
 * `@inline-chat/agent-activity` with no runtime dependencies.
 *
 * Every text-carrying block stores a UTF-16 `{ offset, length }` range into the
 * message's plain-text fallback. JavaScript string indexes are UTF-16 code
 * units, not Unicode code points, so a range may never begin or end between a
 * high and a low surrogate. `validateInlineDocument` enforces that invariant.
 */

/** Ordinary agent progress edits are coalesced into this window. */
export const INLINE_PROGRESS_EDIT_MS = 1200;

/** Hard cap on blocks in one document, including nested disclosure children. */
export const INLINE_BLOCK_LIMIT = 200;

/** Deepest allowed disclosure nesting, counting the top-level blocks as 1. */
export const INLINE_BLOCK_MAX_DEPTH = 8;

export interface InlineTextRange {
  offset: number;
  length: number;
}

export const inlineTextRangeSchema = z
  .object({
    offset: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
  })
  .strict();

export type InlineStepStatus = "pending" | "running" | "done" | "failed";
export type InlineDiffChange = "added" | "modified" | "deleted" | "renamed";
export type InlineDisclosureKind = "default" | "progress";
export type InlineActivityKind =
  | "read"
  | "search"
  | "edit"
  | "command"
  | "think"
  | "unspecified";
export type InlineBlockStatus = "none" | "running" | "done" | "failed";
export type InlineReferenceEntityType =
  | "project"
  | "assignment"
  | "deliverable"
  | "proposal"
  | "change_set"
  | "agent_run";
export type InlineActionStyle = "primary" | "danger" | "default";
export type InlineActionType = "callback" | "approve_change_set" | "open_route";

export interface InlineParagraphBlock {
  type: "paragraph";
  text: InlineTextRange;
}
export interface InlineCodeBlock {
  type: "code";
  text: InlineTextRange;
  language?: string;
}
export interface InlineFooterBlock {
  type: "footer";
  text: InlineTextRange;
}
export interface InlineStepsBlock {
  type: "steps";
  items: { text: InlineTextRange; status: InlineStepStatus }[];
}
export interface InlineDiffBlock {
  type: "diff";
  path: InlineTextRange;
  text?: InlineTextRange;
  change: InlineDiffChange;
  additions?: number;
  deletions?: number;
}
export interface InlineDisclosureBlock {
  type: "disclosure";
  summary: InlineTextRange;
  meta?: InlineTextRange;
  kind: InlineDisclosureKind;
  initiallyOpen?: boolean;
  startedAtSeconds?: number;
  activityKind?: InlineActivityKind;
  status?: InlineBlockStatus;
  children: InlineBlock[];
}
export interface InlineHelmRefBlock {
  type: "helm_ref";
  entityType: InlineReferenceEntityType;
  entityId: string;
  label: string;
  meta?: string;
}
export interface InlineActionButton {
  id: string;
  label: string;
  style?: InlineActionStyle;
  actionType: InlineActionType;
  targetId: string;
  resolvedBy?: string;
  resolvedLabel?: string;
}
export interface InlineActionsBlock {
  type: "actions";
  buttons: InlineActionButton[];
}

export type InlineBlock =
  | InlineParagraphBlock
  | InlineCodeBlock
  | InlineFooterBlock
  | InlineStepsBlock
  | InlineDiffBlock
  | InlineDisclosureBlock
  | InlineHelmRefBlock
  | InlineActionsBlock;

const inlineStepStatusSchema = z.enum(["pending", "running", "done", "failed"]);
const inlineDiffChangeSchema = z.enum([
  "added",
  "modified",
  "deleted",
  "renamed",
]);
const inlineDisclosureKindSchema = z.enum(["default", "progress"]);
const inlineActivityKindSchema = z.enum([
  "read",
  "search",
  "edit",
  "command",
  "think",
  "unspecified",
]);
const inlineBlockStatusSchema = z.enum(["none", "running", "done", "failed"]);
const inlineReferenceEntityTypeSchema = z.enum([
  "project",
  "assignment",
  "deliverable",
  "proposal",
  "change_set",
  "agent_run",
]);
const inlineActionStyleSchema = z.enum(["primary", "danger", "default"]);
const inlineActionTypeSchema = z.enum([
  "callback",
  "approve_change_set",
  "open_route",
]);

export const inlineActionButtonSchema = z
  .object({
    id: z.string().min(1).max(200),
    label: z.string().min(1).max(200),
    style: inlineActionStyleSchema.optional(),
    actionType: inlineActionTypeSchema,
    targetId: z.string().min(1).max(400),
    resolvedBy: z.string().min(1).max(200).optional(),
    resolvedLabel: z.string().min(1).max(200).optional(),
  })
  .strict();

export const inlineBlockSchema: z.ZodType<InlineBlock> = z.lazy(() =>
  z.discriminatedUnion("type", [
    z
      .object({ type: z.literal("paragraph"), text: inlineTextRangeSchema })
      .strict(),
    z
      .object({
        type: z.literal("code"),
        text: inlineTextRangeSchema,
        language: z.string().min(1).max(40).optional(),
      })
      .strict(),
    z
      .object({ type: z.literal("footer"), text: inlineTextRangeSchema })
      .strict(),
    z
      .object({
        type: z.literal("steps"),
        items: z
          .array(
            z
              .object({
                text: inlineTextRangeSchema,
                status: inlineStepStatusSchema,
              })
              .strict(),
          )
          .max(INLINE_BLOCK_LIMIT),
      })
      .strict(),
    z
      .object({
        type: z.literal("diff"),
        path: inlineTextRangeSchema,
        text: inlineTextRangeSchema.optional(),
        change: inlineDiffChangeSchema,
        additions: z.number().int().nonnegative().optional(),
        deletions: z.number().int().nonnegative().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("disclosure"),
        summary: inlineTextRangeSchema,
        meta: inlineTextRangeSchema.optional(),
        kind: inlineDisclosureKindSchema,
        initiallyOpen: z.boolean().optional(),
        startedAtSeconds: z.number().finite().nonnegative().optional(),
        activityKind: inlineActivityKindSchema.optional(),
        status: inlineBlockStatusSchema.optional(),
        children: z.array(inlineBlockSchema).max(INLINE_BLOCK_LIMIT),
      })
      .strict(),
    z
      .object({
        type: z.literal("helm_ref"),
        entityType: inlineReferenceEntityTypeSchema,
        entityId: z.string().min(1).max(200),
        label: z.string().min(1).max(300),
        meta: z.string().max(300).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("actions"),
        buttons: z.array(inlineActionButtonSchema).max(20),
      })
      .strict(),
  ]),
);

export const inlineBlocksSchema = z
  .array(inlineBlockSchema)
  .max(INLINE_BLOCK_LIMIT);

function isHighSurrogate(code: number) {
  return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code: number) {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** True when `index` sits between the two UTF-16 units of one surrogate pair. */
function splitsSurrogatePair(text: string, index: number): boolean {
  return (
    index > 0 &&
    index < text.length &&
    isHighSurrogate(text.charCodeAt(index - 1)) &&
    isLowSurrogate(text.charCodeAt(index))
  );
}

function assertInlineRange(
  text: string,
  range: InlineTextRange,
  path: string,
): void {
  if (!Number.isInteger(range.offset) || range.offset < 0) {
    throw new Error(
      `${path}: offset must be a non-negative integer (received ${String(range.offset)})`,
    );
  }
  if (!Number.isInteger(range.length) || range.length < 0) {
    throw new Error(
      `${path}: length must be a non-negative integer (received ${String(range.length)})`,
    );
  }
  const end = range.offset + range.length;
  if (end > text.length) {
    throw new Error(
      `${path}: range ${range.offset}+${range.length} exceeds text length ${text.length}`,
    );
  }
  if (
    splitsSurrogatePair(text, range.offset) ||
    splitsSurrogatePair(text, end)
  ) {
    throw new Error(
      `${path}: range ${range.offset}+${range.length} splits a UTF-16 surrogate pair`,
    );
  }
}

function validateBlock(
  text: string,
  block: InlineBlock,
  path: string,
  depth: number,
  counter: { count: number },
): void {
  counter.count += 1;
  if (counter.count > INLINE_BLOCK_LIMIT)
    throw new Error(`Inline document exceeds ${INLINE_BLOCK_LIMIT} blocks`);
  if (depth > INLINE_BLOCK_MAX_DEPTH)
    throw new Error(
      `${path}: disclosure nesting exceeds ${INLINE_BLOCK_MAX_DEPTH} levels`,
    );
  switch (block.type) {
    case "paragraph":
    case "code":
    case "footer":
      assertInlineRange(text, block.text, `${path}.text`);
      return;
    case "steps":
      block.items.forEach((item, index) =>
        assertInlineRange(text, item.text, `${path}.items[${index}].text`),
      );
      return;
    case "diff":
      assertInlineRange(text, block.path, `${path}.path`);
      if (block.text) assertInlineRange(text, block.text, `${path}.text`);
      return;
    case "disclosure":
      assertInlineRange(text, block.summary, `${path}.summary`);
      if (block.meta) assertInlineRange(text, block.meta, `${path}.meta`);
      block.children.forEach((child, index) =>
        validateBlock(
          text,
          child,
          `${path}.children[${index}]`,
          depth + 1,
          counter,
        ),
      );
      return;
    case "helm_ref":
    case "actions":
      return;
  }
}

/**
 * Throws a precise error when any range escapes the document, is fractional or
 * negative, splits a surrogate pair, nests too deeply, or the document has too
 * many blocks. Call this before persisting or broadcasting a message.
 */
export function validateInlineDocument(
  text: string,
  blocks: InlineBlock[],
): void {
  if (blocks.length > INLINE_BLOCK_LIMIT)
    throw new Error(`Inline document exceeds ${INLINE_BLOCK_LIMIT} blocks`);
  const counter = { count: 0 };
  blocks.forEach((block, index) =>
    validateBlock(text, block, `blocks[${index}]`, 1, counter),
  );
}

/**
 * Render-time slice that never throws and never returns half a surrogate pair.
 * Out-of-bounds ranges are clamped; a range ending inside an emoji expands to
 * include the whole code point rather than emitting a replacement character.
 */
export function sliceInlineRange(text: string, range: InlineTextRange): string {
  const rawOffset = Number.isFinite(range.offset)
    ? Math.trunc(range.offset)
    : 0;
  const rawLength = Number.isFinite(range.length)
    ? Math.trunc(range.length)
    : 0;
  let start = Math.min(Math.max(rawOffset, 0), text.length);
  let end = Math.min(
    Math.max(start + Math.max(rawLength, 0), start),
    text.length,
  );
  if (end === start) return "";
  if (start > 0 && splitsSurrogatePair(text, start)) start -= 1;
  if (end < text.length && splitsSurrogatePair(text, end)) end += 1;
  return text.slice(start, end);
}

export interface InlineDocument {
  text: string;
  blocks: InlineBlock[];
}
export interface InlineStepInput {
  text: string;
  status: InlineStepStatus;
}
export interface InlineDiffInput {
  path: string;
  text?: string;
  change: InlineDiffChange;
  additions?: number;
  deletions?: number;
}
export interface InlineHelmRefInput {
  entityType: InlineReferenceEntityType;
  entityId: string;
  label: string;
  meta?: string;
}
export interface InlineDisclosureOptions {
  meta?: string;
  kind?: InlineDisclosureKind;
  initiallyOpen?: boolean;
  startedAtSeconds?: number;
  activityKind?: InlineActivityKind;
  status?: InlineBlockStatus;
}
export type InlineDisclosureChildren =
  | InlineBlock[]
  | InlineDocBuilder
  | ((builder: InlineDocBuilder) => void);
export interface InlineProgressOptions
  extends Omit<InlineDisclosureOptions, "kind"> {
  children?: InlineDisclosureChildren;
}

interface InlineDocSink {
  text: string;
}

function shiftRange(range: InlineTextRange, delta: number): InlineTextRange {
  return { offset: range.offset + delta, length: range.length };
}

function shiftBlock(block: InlineBlock, delta: number): InlineBlock {
  switch (block.type) {
    case "paragraph":
      return { ...block, text: shiftRange(block.text, delta) };
    case "code":
      return { ...block, text: shiftRange(block.text, delta) };
    case "footer":
      return { ...block, text: shiftRange(block.text, delta) };
    case "steps":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          text: shiftRange(item.text, delta),
        })),
      };
    case "diff":
      return {
        ...block,
        path: shiftRange(block.path, delta),
        ...(block.text ? { text: shiftRange(block.text, delta) } : {}),
      };
    case "disclosure":
      return {
        ...block,
        summary: shiftRange(block.summary, delta),
        ...(block.meta ? { meta: shiftRange(block.meta, delta) } : {}),
        children: block.children.map((child) => shiftBlock(child, delta)),
      };
    case "helm_ref":
      return { ...block };
    case "actions":
      return {
        ...block,
        buttons: block.buttons.map((button) => ({ ...button })),
      };
  }
}

function countDiffLines(text: string, prefix: "+" | "-"): number {
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    // Unified-diff file headers start with +++ / --- and are not changed lines.
    if (line.startsWith(`${prefix}${prefix}${prefix}`)) continue;
    count += 1;
  }
  return count;
}

/**
 * Deterministic document builder. Each call appends its source text to one
 * shared string and records a range in that string. Disclosure children share
 * the same sink, so nested ranges remain absolute and parent text stays in
 * reading order.
 */
export class InlineDocBuilder {
  private sink: InlineDocSink;
  private ownBlocks: InlineBlock[];

  constructor(initialText = "") {
    this.sink = { text: initialText };
    this.ownBlocks = [];
  }

  get text(): string {
    return this.sink.text;
  }
  get blocks(): InlineBlock[] {
    return this.ownBlocks.slice();
  }

  private fork(): InlineDocBuilder {
    const child = new InlineDocBuilder();
    child.sink = this.sink;
    return child;
  }

  private appendFragment(source: string): InlineTextRange {
    const offset = this.sink.text.length;
    this.sink.text += source;
    return { offset, length: source.length };
  }

  private ensureLineBreak(): void {
    if (this.sink.text.length > 0 && !this.sink.text.endsWith("\n"))
      this.sink.text += "\n";
  }

  private appendLine(source: string): InlineTextRange {
    this.ensureLineBreak();
    return this.appendFragment(source);
  }

  private appendBuilderText(source: string): number {
    if (source.length === 0) return this.sink.text.length;
    this.ensureLineBreak();
    return this.appendFragment(source).offset;
  }

  paragraph(text: string): this {
    this.ownBlocks.push({ type: "paragraph", text: this.appendLine(text) });
    return this;
  }

  code(text: string, language?: string): this {
    this.ownBlocks.push({
      type: "code",
      text: this.appendLine(text),
      ...(language ? { language } : {}),
    });
    return this;
  }

  footer(text: string): this {
    this.ownBlocks.push({ type: "footer", text: this.appendLine(text) });
    return this;
  }

  steps(items: InlineStepInput[]): this {
    this.ownBlocks.push({
      type: "steps",
      items: items.map((item) => ({
        text: this.appendLine(item.text),
        status: item.status,
      })),
    });
    return this;
  }

  diff(input: InlineDiffInput): this {
    const path = this.appendLine(input.path);
    let body: InlineTextRange | undefined;
    if (input.text !== undefined && input.text.length > 0) {
      this.ensureLineBreak();
      body = this.appendFragment(input.text);
    }
    const additions =
      input.additions ??
      (input.text !== undefined ? countDiffLines(input.text, "+") : undefined);
    const deletions =
      input.deletions ??
      (input.text !== undefined ? countDiffLines(input.text, "-") : undefined);
    this.ownBlocks.push({
      type: "diff",
      path,
      change: input.change,
      ...(body ? { text: body } : {}),
      ...(additions !== undefined ? { additions } : {}),
      ...(deletions !== undefined ? { deletions } : {}),
    });
    return this;
  }

  disclosure(
    summary: string,
    children: InlineDisclosureChildren = [],
    options: InlineDisclosureOptions = {},
  ): this {
    const summaryRange = this.appendLine(summary);
    let metaRange: InlineTextRange | undefined;
    if (options.meta !== undefined && options.meta.length > 0) {
      this.appendFragment(" · ");
      metaRange = this.appendFragment(options.meta);
    }
    let childBlocks: InlineBlock[];
    if (children instanceof InlineDocBuilder) {
      if (children.sink === this.sink) childBlocks = children.blocks;
      else {
        // Independent builder: append its text once, then shift every nested
        // range by the same delta so its document becomes a subdocument here.
        const delta = this.appendBuilderText(children.text);
        childBlocks = children.blocks.map((block) => shiftBlock(block, delta));
      }
    } else if (Array.isArray(children)) {
      // Raw blocks must already point into text that exists in this document.
      childBlocks = children;
    } else {
      const nested = this.fork();
      children(nested);
      childBlocks = nested.blocks;
    }
    this.ownBlocks.push({
      type: "disclosure",
      summary: summaryRange,
      kind: options.kind ?? "default",
      ...(metaRange ? { meta: metaRange } : {}),
      ...(options.initiallyOpen !== undefined
        ? { initiallyOpen: options.initiallyOpen }
        : {}),
      ...(options.startedAtSeconds !== undefined
        ? { startedAtSeconds: options.startedAtSeconds }
        : {}),
      ...(options.activityKind ? { activityKind: options.activityKind } : {}),
      ...(options.status ? { status: options.status } : {}),
      children: childBlocks,
    });
    return this;
  }

  progress(summary: string, options: InlineProgressOptions = {}): this {
    const { children, ...rest } = options;
    return this.disclosure(summary, children ?? [], {
      ...rest,
      kind: "progress",
    });
  }

  helmRef(ref: InlineHelmRefInput): this {
    this.appendLine(ref.meta ? `${ref.label} · ${ref.meta}` : ref.label);
    this.ownBlocks.push({
      type: "helm_ref",
      entityType: ref.entityType,
      entityId: ref.entityId,
      label: ref.label,
      ...(ref.meta !== undefined ? { meta: ref.meta } : {}),
    });
    return this;
  }

  actions(buttons: InlineActionButton[]): this {
    const summary = buttons.map((button) => `[${button.label}]`).join(" ");
    if (summary.length > 0) this.appendLine(summary);
    this.ownBlocks.push({
      type: "actions",
      buttons: buttons.map((button) => ({ ...button })),
    });
    return this;
  }

  finish(): InlineDocument {
    validateInlineDocument(this.sink.text, this.ownBlocks);
    return { text: this.sink.text, blocks: this.blocks };
  }
}

export type InlineProgressStatus = "running" | "done" | "failed";

function formatElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  if (minutes < 60)
    return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainderMinutes = minutes % 60;
  return remainderMinutes > 0 ? `${hours}h ${remainderMinutes}m` : `${hours}h`;
}

/** `Working · 0s` while running, `Worked for 2s` after a clean finish. */
export function progressLabel(
  startedAtSeconds: number,
  nowSeconds: number,
  status: InlineProgressStatus,
): string {
  const duration = formatElapsed(nowSeconds - startedAtSeconds);
  if (status === "running") return `Working · ${duration}`;
  if (status === "failed") return `Stopped after ${duration}`;
  return `Worked for ${duration}`;
}

const stepGlyphs: Record<InlineStepStatus, string> = {
  pending: "○",
  running: "→",
  done: "✓",
  failed: "✗",
};

function projectBlock(text: string, block: InlineBlock): string {
  switch (block.type) {
    case "paragraph":
    case "footer":
      return sliceInlineRange(text, block.text);
    case "code": {
      const fence = "```";
      return `${fence}${block.language ?? ""}\n${sliceInlineRange(text, block.text)}\n${fence}`;
    }
    case "steps":
      return block.items
        .map(
          (item) =>
            `${stepGlyphs[item.status]} ${sliceInlineRange(text, item.text)}`,
        )
        .join("\n");
    case "diff": {
      const stats =
        block.additions !== undefined || block.deletions !== undefined
          ? ` (+${block.additions ?? 0} −${block.deletions ?? 0})`
          : "";
      const body = block.text ? `\n${sliceInlineRange(text, block.text)}` : "";
      return `${sliceInlineRange(text, block.path)}${stats}${body}`;
    }
    case "disclosure": {
      const meta = block.meta ? ` · ${sliceInlineRange(text, block.meta)}` : "";
      const header = `${sliceInlineRange(text, block.summary)}${meta}`;
      const children = block.children
        .map((child) => projectBlock(text, child))
        .filter(Boolean);
      return children.length > 0
        ? `${header}\n${children
            .map((child) =>
              child
                .split("\n")
                .map((line) => `  ${line}`)
                .join("\n"),
            )
            .join("\n")}`
        : header;
    }
    case "helm_ref":
      return block.meta ? `${block.label} · ${block.meta}` : block.label;
    case "actions":
      return block.buttons.map((button) => `[${button.label}]`).join(" ");
  }
}

/** Plain-text projection of a structural document, for logs, exports and CLI output. */
export function projectInlineDocument(
  text: string,
  blocks: readonly InlineBlock[],
): string {
  if (blocks.length === 0) return text;
  return blocks
    .map((block) => projectBlock(text, block))
    .filter((part) => part.length > 0)
    .join("\n");
}

export interface InlineProgressRender {
  text: string;
  summary: string;
}

/** Renders a progress document at a point in time. Inject `now` for deterministic tests. */
export class InlineProgressRenderer {
  readonly startedAtSeconds: number;
  private readonly now: () => number;

  constructor(
    startedAtSeconds: number,
    now: () => number = () => Date.now() / 1000,
  ) {
    this.startedAtSeconds = startedAtSeconds;
    this.now = now;
  }

  render(
    text: string,
    blocks: readonly InlineBlock[],
    status: InlineProgressStatus = "running",
  ): InlineProgressRender {
    return {
      text: projectInlineDocument(text, blocks),
      summary: progressLabel(this.startedAtSeconds, this.now(), status),
    };
  }
}

export interface InlineProgressEdit {
  text: string;
  blocks: InlineBlock[];
}

export interface InlineProgressPresenterOptions {
  onEdit(edit: InlineProgressEdit): Promise<void> | void;
  onError?(error: unknown): void;
  now?(): number;
  setTimer?(callback: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  /** Automatic retries for the final edit. Defaults to 1. */
  maxRetries?: number;
}

interface PendingProgressEdit extends InlineProgressEdit {
  fingerprint: string;
}

function fingerprintEdit(edit: InlineProgressEdit): string {
  return JSON.stringify([edit.text, edit.blocks]);
}

/**
 * Coalesces agent progress edits so SQLite and the browser see at most one
 * edit per 1200 ms window. `start`, `urgent` and `finish` bypass the window.
 * The final edit retries once so a transient failure cannot leave a permanent
 * "Working…" row.
 */
export class InlineProgressPresenter {
  static readonly EDIT_INTERVAL_MS = INLINE_PROGRESS_EDIT_MS;
  readonly EDIT_INTERVAL_MS = INLINE_PROGRESS_EDIT_MS;

  private readonly onEdit: InlineProgressPresenterOptions["onEdit"];
  private readonly onError?: (error: unknown) => void;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly maxRetries: number;

  private latest: PendingProgressEdit | undefined;
  private lastSentFingerprint: string | undefined;
  private lastEditAt: number;
  private timer: unknown;
  private hasTimer = false;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: InlineProgressPresenterOptions) {
    this.onEdit = options.onEdit;
    this.onError = options.onError;
    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer =
      options.clearTimer ??
      ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.maxRetries = Math.max(0, Math.trunc(options.maxRetries ?? 1));
    this.lastEditAt = this.now() - INLINE_PROGRESS_EDIT_MS;
  }

  /** Sends the opening progress row immediately. */
  start(doc: InlineProgressEdit): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.cancelTimer();
    this.latest = this.snapshot(doc);
    return this.flushLatest();
  }

  /** Queues an ordinary edit; it lands at the end of the current 1200 ms window. */
  update(doc: InlineProgressEdit): void {
    if (this.disposed) return;
    const edit = this.snapshot(doc);
    if (this.latest?.fingerprint === edit.fingerprint) return;
    // A revert to the last sent document still replaces any pending edit; the
    // scheduled flush will deduplicate it without writing to the server.
    this.latest = edit;
    this.schedule();
  }

  /** Bypasses coalescing, for `waiting_input`, errors and end-of-run states. */
  urgent(doc: InlineProgressEdit): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.cancelTimer();
    this.latest = this.snapshot(doc);
    return this.flushLatest();
  }

  /** Urgent final edit with one automatic retry by default. */
  async finish(doc: InlineProgressEdit): Promise<void> {
    if (this.disposed) return;
    this.cancelTimer();
    this.latest = this.snapshot(doc);
    let failures = 0;
    while (true) {
      try {
        await this.flushLatest();
        return;
      } catch (error) {
        if (failures >= this.maxRetries) {
          this.reportError(error);
          throw error;
        }
        failures += 1;
      }
    }
  }

  async flush(): Promise<void> {
    this.cancelTimer();
    await this.flushLatest();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelTimer();
    this.latest = undefined;
  }

  private snapshot(edit: InlineProgressEdit): PendingProgressEdit {
    return {
      text: edit.text,
      blocks: edit.blocks,
      fingerprint: fingerprintEdit(edit),
    };
  }

  private schedule(): void {
    if (this.hasTimer || this.disposed) return;
    const elapsed = this.now() - this.lastEditAt;
    const delay =
      elapsed >= INLINE_PROGRESS_EDIT_MS
        ? 0
        : INLINE_PROGRESS_EDIT_MS - elapsed;
    this.hasTimer = true;
    this.timer = this.setTimer(
      () => {
        this.hasTimer = false;
        this.timer = undefined;
        void this.flushLatest().catch((error) => this.reportError(error));
      },
      Math.max(0, delay),
    );
  }

  private cancelTimer(): void {
    if (!this.hasTimer) return;
    this.clearTimer(this.timer);
    this.hasTimer = false;
    this.timer = undefined;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.catch(() => undefined).then(task);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async flushLatest(): Promise<void> {
    if (this.disposed) return;
    await this.enqueue(async () => {
      if (this.disposed) return;
      const pending = this.latest;
      if (!pending) return;
      if (pending.fingerprint === this.lastSentFingerprint) {
        if (this.latest === pending) this.latest = undefined;
        return;
      }
      await this.onEdit({ text: pending.text, blocks: pending.blocks });
      this.lastSentFingerprint = pending.fingerprint;
      this.lastEditAt = this.now();
      if (this.latest === pending) this.latest = undefined;
    });
  }

  private reportError(error: unknown): void {
    try {
      this.onError?.(error);
    } catch {
      /* an error reporter must not break the presenter */
    }
  }
}
