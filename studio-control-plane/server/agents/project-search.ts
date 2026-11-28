import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Person, StudioState } from "../../shared/types.js";
import type { OntologyRecord } from "../../shared/ontology.js";
import { canProject, DomainError, visibleState } from "../domain.js";
import { contentDigest } from "../ontology/change-sets.js";
import { ontologyRecords } from "../ontology/registry.js";

const identity = z.string().min(1).max(200);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => z.iso.date().safeParse(value).success);
const assignmentStatuses = [
  "To do",
  "In progress",
  "In review",
  "Done",
] as const;
const deliverableStatuses = [
  "Not started",
  "In progress",
  "Delivered",
] as const;
export const projectSearchSchema = z
  .object({
    type: z.enum(["Assignment", "Deliverable"]),
    query: z.string().max(200),
    filters: z
      .object({
        status: z
          .enum([
            "To do",
            "In progress",
            "In review",
            "Done",
            "Not started",
            "Delivered",
          ])
          .nullable(),
        makerId: identity.nullable(),
        reviewerId: identity.nullable(),
        deliverableId: identity.nullable(),
        dueFrom: date.nullable(),
        dueThrough: date.nullable(),
      })
      .strict(),
    pageSize: z.number().int().min(1).max(20),
    cursor: z.string().min(1).max(2048).nullable(),
  })
  .strict();
type SearchInput = z.output<typeof projectSearchSchema>;
const invalid = (): never => {
  throw new DomainError(
    422,
    "Provide valid bounded project search arguments.",
    "AGENT_TOOL_INPUT_INVALID",
  );
};
const cursorUnavailable = (): never => {
  throw new DomainError(
    409,
    "This project search continuation is unavailable. Start again from the first page.",
    "AGENT_SEARCH_CURSOR_UNAVAILABLE",
  );
};
const unavailable = (): never => {
  throw new DomainError(
    403,
    "This planning tool or its requested data is unavailable.",
    "AGENT_TOOL_UNAVAILABLE",
  );
};
const normalizeText = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const compareId = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;
const cursorSchema = z
  .object({
    version: z.literal(1),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    lastId: identity,
    offset: z.number().int().positive().safe(),
  })
  .strict();
function signCursor(body: string, secret: string) {
  return createHmac("sha256", Buffer.from(secret, "hex")).update(body).digest();
}
function readCursor(cursor: string, secret: string) {
  try {
    const pieces = cursor.split(".");
    if (
      pieces.length !== 2 ||
      !pieces.every((piece) => /^[A-Za-z0-9_-]+$/.test(piece))
    )
      return cursorUnavailable();
    const [body, signature] = pieces as [string, string],
      bytes = Buffer.from(signature, "base64url");
    if (
      bytes.length !== 32 ||
      bytes.toString("base64url") !== signature ||
      !timingSafeEqual(bytes, signCursor(body, secret))
    )
      return cursorUnavailable();
    const raw = Buffer.from(body, "base64url");
    if (raw.toString("base64url") !== body) return cursorUnavailable();
    const parsed = cursorSchema.safeParse(JSON.parse(raw.toString("utf8")));
    return parsed.success ? parsed.data : cursorUnavailable();
  } catch {
    return cursorUnavailable();
  }
}
function writeCursor(
  binding: string,
  lastId: string,
  offset: number,
  secret: string,
) {
  const body = Buffer.from(
    JSON.stringify({ version: 1, binding, lastId, offset }),
  ).toString("base64url");
  return `${body}.${signCursor(body, secret).toString("base64url")}`;
}
/** Bound display text by UTF-8 bytes without splitting a Unicode code point. */
function excerpt(value: string, maxBytes: number) {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  let result = "",
    bytes = 0;
  for (const part of value) {
    const size = Buffer.byteLength(part);
    if (bytes + size > maxBytes) break;
    result += part;
    bytes += size;
  }
  return result;
}
function summary(row: OntologyRecord) {
  const p = row.properties,
    title = String(p.title ?? ""),
    reference = typeof p.reference === "string" ? p.reference : null;
  const shortTitle = excerpt(title, 384),
    shortReference = reference === null ? null : excerpt(reference, 100);
  return {
    ref: row.ref,
    title: shortTitle,
    titleTruncated: title !== shortTitle,
    reference: shortReference,
    referenceTruncated: reference !== shortReference,
    status: p.status,
    dueDate: p.dueDate,
  };
}
function matches(row: OntologyRecord, input: SearchInput) {
  const p = row.properties,
    f = input.filters;
  if (
    input.query &&
    ![row.ref.id, p.title, p.reference].some(
      (value) =>
        typeof value === "string" && normalizeText(value).includes(input.query),
    )
  )
    return false;
  if (
    (f.status !== null && p.status !== f.status) ||
    (f.makerId !== null && p.makerId !== f.makerId) ||
    (f.reviewerId !== null && p.reviewerId !== f.reviewerId) ||
    (f.deliverableId !== null && p.deliverableId !== f.deliverableId)
  )
    return false;
  if (
    (f.dueFrom !== null &&
      (typeof p.dueDate !== "string" || p.dueDate < f.dueFrom)) ||
    (f.dueThrough !== null &&
      (typeof p.dueDate !== "string" || p.dueDate > f.dueThrough))
  )
    return false;
  return true;
}

/** Search only closed operational projections of the fixed permitted project.
 * The secret comes from the private durable run, never from model arguments. */
export function searchProjectRecords({
  state,
  actor,
  projectId,
  runId,
  cursorSecret,
  input: raw,
}: {
  state: StudioState;
  actor: Person;
  projectId: string;
  runId: string;
  cursorSecret: string;
  input: unknown;
}) {
  const parsed = projectSearchSchema.safeParse(raw);
  if (
    !parsed.success ||
    !identity.safeParse(runId).success ||
    !/^[a-f0-9]{64}$/.test(cursorSecret)
  )
    return invalid();
  const input = { ...parsed.data, query: normalizeText(parsed.data.query) },
    filters = input.filters;
  if (
    filters.dueFrom !== null &&
    filters.dueThrough !== null &&
    filters.dueFrom > filters.dueThrough
  )
    return invalid();
  if (
    filters.status !== null &&
    !(
      input.type === "Assignment" ? assignmentStatuses : deliverableStatuses
    ).some((value) => value === filters.status)
  )
    return invalid();
  if (
    input.type === "Deliverable" &&
    [filters.makerId, filters.reviewerId, filters.deliverableId].some(
      (value) => value !== null,
    )
  )
    return invalid();
  const currentActor = state.people.find(
    (person) => person.id === actor.id && person.active !== false,
  );
  if (
    !currentActor ||
    contentDigest(currentActor) !== contentDigest(actor) ||
    !canProject(actor, projectId) ||
    !state.projects.some((project) => project.id === projectId)
  )
    return unavailable();
  const view = visibleState(
    state,
    { ...actor, financeAccess: false },
    { selfIdentity: false },
  );
  view.projects = view.projects.filter((project) => project.id === projectId);
  view.assignments = view.assignments.filter(
    (assignment) => assignment.projectId === projectId,
  );
  view.deliverables = view.deliverables.filter(
    (deliverable) => deliverable.projectId === projectId,
  );
  const projected = ontologyRecords(view, input.type),
    rows = projected
      .filter((row) => matches(row, input))
      .sort((left, right) => compareId(left.ref.id, right.ref.id));
  const { cursor: _cursor, ...queryIdentity } = input;
  const binding = contentDigest({
    runId,
    projectId,
    actor,
    revision: state.revision,
    date: state.studio.today,
    timezone: state.studio.timezone,
    query: queryIdentity,
    records: projected,
  });
  let offset = 0;
  if (input.cursor !== null) {
    const cursor = readCursor(input.cursor, cursorSecret);
    if (
      cursor.binding !== binding ||
      cursor.offset > rows.length ||
      rows[cursor.offset - 1]?.ref.id !== cursor.lastId
    )
      return cursorUnavailable();
    offset = cursor.offset;
  }
  const records: ReturnType<typeof summary>[] = [];
  let bytes = 0;
  for (const row of rows.slice(offset, offset + input.pageSize)) {
    const record = summary(row),
      size = Buffer.byteLength(JSON.stringify(record));
    if (bytes + size > 24_000) break;
    records.push(record);
    bytes += size;
  }
  if (!records.length && offset < rows.length)
    throw new DomainError(
      422,
      "A project search result exceeds its bounded context.",
      "AGENT_TOOL_RESULT_LIMIT",
    );
  const hasMore = offset + records.length < rows.length;
  return {
    records,
    totalMatched: rows.length,
    returned: records.length,
    hasMore,
    nextCursor: hasMore
      ? writeCursor(
          binding,
          records.at(-1)!.ref.id,
          offset + records.length,
          cursorSecret,
        )
      : null,
    asOfRevision: state.revision,
    coverage: {
      type: input.type,
      projectId,
      query: input.query,
      filters,
      matchingQueryExhausted: !hasMore,
      allMatchesInThisPage: offset === 0 && !hasMore,
      note: "Search covers permitted assignment or deliverable IDs, titles and references in this project. Exhaustion applies only to this matching query, not the entire project or proof that earlier pages were inspected. Summaries contain identity, title, reference, status and due date only and may be shortened; use read_records for full operational fields. Unreviewed authored names may be replaced by generic operational labels. Sources, descriptions, comments and financial records are not searched.",
    },
  };
}
