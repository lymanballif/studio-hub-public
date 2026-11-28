import { createHash } from "node:crypto";
import { z } from "zod";
import type { Person, StudioState } from "../../shared/types.js";
import type {
  OntologyRecord,
  OntologyTypeDefinition,
} from "../../shared/ontology.js";
import { DomainError, visibleState } from "../domain.js";
import {
  ontologyCatalog,
  ontologyRecords,
  ontologyVersion,
} from "./registry.js";

const name = z.string().min(1).max(100);
const primitive = z.union([
  z.string().max(4000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const selection = z.array(name).min(1).max(50);
export const ontologyQuerySchema = z
  .object({
    type: name,
    select: selection.optional(),
    filter: z
      .array(
        z
          .object({
            property: name,
            op: z.enum(["eq", "in", "lt", "lte", "gt", "gte", "contains"]),
            value: z.union([primitive, z.array(primitive).max(100)]),
          })
          .strict(),
      )
      .max(20)
      .default([]),
    orderBy: z
      .array(
        z
          .object({ property: name, direction: z.enum(["asc", "desc"]) })
          .strict(),
      )
      .max(3)
      .default([]),
    include: z
      .array(
        z
          .object({
            link: name,
            select: selection.optional(),
            limit: z.number().int().min(1).max(20).default(20),
          })
          .strict(),
      )
      .max(3)
      .default([]),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .strict();

type Query = z.output<typeof ontologyQuerySchema>;
type Property = OntologyTypeDefinition["properties"][number];
type Value = OntologyRecord["properties"][string];
const unavailable = (): never => {
  throw new DomainError(
    400,
    "This ontology query is not available.",
    "ONTOLOGY_QUERY_UNAVAILABLE",
  );
};
const malformed = (): never => {
  throw new DomainError(
    400,
    "Invalid ontology query.",
    "ONTOLOGY_QUERY_INVALID",
  );
};
const malformedCursor = (): never => {
  throw new DomainError(
    400,
    "Invalid query cursor.",
    "ONTOLOGY_CURSOR_INVALID",
  );
};
const idProperty = {
  name: "id",
  kind: "string",
  nullable: false,
  description: "Stable record identity",
} as Property;
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => compareText(a, b))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;
const digest = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const property = (definition: OntologyTypeDefinition, key: string) =>
  key === "id"
    ? idProperty
    : (definition.properties.find((item) => item.name === key) ??
      unavailable());
const get = (record: OntologyRecord, key: string): Value =>
  key === "id"
    ? record.ref.id
    : Object.hasOwn(record.properties, key)
      ? record.properties[key]!
      : null;
const unique = (items: string[]) => new Set(items).size === items.length;

function fields(definition: OntologyTypeDefinition, requested?: string[]) {
  const keys = requested ?? definition.properties.map((item) => item.name);
  if (!unique(keys)) malformed();
  keys.forEach((key) => property(definition, key));
  return keys;
}
function scalarMatches(definition: Property, value: unknown): boolean {
  if (value === null) return definition.nullable;
  return definition.kind === "string"
    ? typeof value === "string"
    : definition.kind === "number"
      ? typeof value === "number" && Number.isFinite(value)
      : definition.kind === "boolean"
        ? typeof value === "boolean"
        : false;
}
function validateFilter(definition: Property, clause: Query["filter"][number]) {
  const { op, value } = clause;
  if (op === "contains") {
    if (
      !["string", "string[]"].includes(definition.kind) ||
      typeof value !== "string"
    )
      unavailable();
  } else if (op === "in") {
    if (
      definition.kind === "string[]" ||
      !Array.isArray(value) ||
      !value.length ||
      !value.every((item) => scalarMatches(definition, item))
    )
      unavailable();
  } else if (op === "eq") {
    if (definition.kind === "string[]") {
      if (
        !(value === null && definition.nullable) &&
        !(
          Array.isArray(value) &&
          value.every((item) => typeof item === "string")
        )
      )
        unavailable();
    } else if (!scalarMatches(definition, value)) unavailable();
  } else if (
    !["string", "number"].includes(definition.kind) ||
    value === null ||
    !scalarMatches(definition, value)
  )
    unavailable();
}
function matches(value: Value, clause: Query["filter"][number]) {
  if (clause.op === "eq")
    return Array.isArray(value) && Array.isArray(clause.value)
      ? value.length === clause.value.length &&
          value.every(
            (item, index) => item === (clause.value as unknown[])[index],
          )
      : value === clause.value;
  if (clause.op === "in") return (clause.value as unknown[]).includes(value);
  if (clause.op === "contains")
    return typeof value === "string"
      ? value.includes(clause.value as string)
      : Array.isArray(value)
        ? value.includes(clause.value as never)
        : false;
  if (
    value === null ||
    Array.isArray(value) ||
    typeof value === "boolean" ||
    clause.value === null ||
    Array.isArray(clause.value) ||
    typeof clause.value === "boolean"
  )
    return false;
  const comparison =
    typeof value === "number" && typeof clause.value === "number"
      ? value - clause.value
      : compareText(String(value), String(clause.value));
  return clause.op === "lt"
    ? comparison < 0
    : clause.op === "lte"
      ? comparison <= 0
      : clause.op === "gt"
        ? comparison > 0
        : comparison >= 0;
}
function project(record: OntologyRecord, keys: string[]): OntologyRecord {
  return {
    ref: { ...record.ref },
    properties: Object.fromEntries(
      keys.map((key) => [key, structuredClone(get(record, key))]),
    ),
  };
}
function linked(left: Value, right: Value): boolean {
  if (left === null || right === null) return false;
  const leftValues = Array.isArray(left) ? left : [left],
    rightValues = Array.isArray(right) ? right : [right];
  return leftValues.some((value) => rightValues.includes(value as never));
}
const cursorSchema = z
  .object({
    version: z.literal(1),
    offset: z.number().int().positive().max(10_000_000),
    contextHash: z.string().regex(/^[a-f0-9]{64}$/),
    queryHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
function decodeCursor(encoded: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return malformedCursor();
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) return malformedCursor();
    const decoded = cursorSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!decoded.success) return malformedCursor();
    return decoded.data;
  } catch {
    return malformedCursor();
  }
}

/** Public/service entry point: always derive an authorized projection from raw
 * state. No client input can bypass this boundary. */
export function queryOntology(
  rawState: StudioState,
  actor: Person,
  input: unknown,
  options: { selfIdentity?: boolean } = {},
) {
  if (actor.active === false) return unavailable();
  return queryProjectedOntology(
    visibleState(rawState, actor, options),
    actor,
    input,
    options,
  );
}

/** INTERNAL trusted adapter for assistant context that was already projected.
 * This does not authenticate or project raw state. Never expose it as a route or
 * accept an alreadyProjected client option. Projecting an operational DTO again
 * erases its content-bound publication evidence and changes legitimate facts.
 * A cursor is only an offset hint: every page evaluates authorized data anew. */
export function queryProjectedOntology(
  state: StudioState,
  actor: Person,
  input: unknown,
  options: { selfIdentity?: boolean } = {},
) {
  const parsed = ontologyQuerySchema.safeParse(input);
  if (!parsed.success) return malformed();
  const query = parsed.data,
    catalog = ontologyCatalog(actor);
  const definition =
    catalog.find((item) => item.name === query.type) ?? unavailable();
  const selected = fields(definition, query.select);
  query.filter.forEach((clause) =>
    validateFilter(property(definition, clause.property), clause),
  );
  if (
    !unique(query.orderBy.map((item) => item.property)) ||
    !unique(query.include.map((item) => item.link))
  )
    malformed();
  query.orderBy.forEach((item) => {
    if (property(definition, item.property).kind === "string[]") unavailable();
  });
  const includes = query.include.map((include) => {
    const link =
      definition.links.find((item) => item.name === include.link) ??
      unavailable();
    const target =
      catalog.find((item) => item.name === link.targetType) ?? unavailable();
    property(definition, link.sourceProperty);
    property(target, link.targetProperty);
    return {
      link,
      target,
      keys: fields(target, include.select),
      limit: include.limit,
    };
  });
  const { cursor: _cursor, ...queryIdentity } = query;
  const queryHash = digest(queryIdentity);
  const contextHash = digest({
    ontologyVersion,
    state,
    policy: {
      id: actor.id,
      role: actor.role,
      type: actor.type,
      active: actor.active,
      financeAccess: actor.financeAccess,
      projectIds: actor.projectIds,
    },
    selfIdentity: options.selfIdentity !== false,
  });
  let offset = 0;
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    if (cursor.queryHash !== queryHash || cursor.contextHash !== contextHash)
      throw new DomainError(
        409,
        "This query changed. Start again from the first page.",
        "ONTOLOGY_CURSOR_STALE",
      );
    offset = cursor.offset;
  }
  const rows = ontologyRecords(state, definition.name).filter((row) =>
    query.filter.every((clause) => matches(get(row, clause.property), clause)),
  );
  rows.sort((a, b) => {
    for (const order of query.orderBy) {
      const left = get(a, order.property),
        right = get(b, order.property);
      if (left === right) continue;
      if (left === null) return 1;
      if (right === null) return -1;
      const result =
        typeof left === "number" && typeof right === "number"
          ? left - right
          : typeof left === "boolean" && typeof right === "boolean"
            ? Number(left) - Number(right)
            : compareText(String(left), String(right));
      if (result) return order.direction === "asc" ? result : -result;
    }
    return compareText(a.ref.id, b.ref.id);
  });
  if (offset > rows.length) return malformedCursor();
  const related = includes.map((include) => ({
    ...include,
    records: ontologyRecords(state, include.target.name).sort((a, b) =>
      compareText(a.ref.id, b.ref.id),
    ),
  }));
  let linksTruncated = false;
  const data = rows.slice(offset, offset + query.limit).map((row) => {
    const result = project(row, selected);
    if (!related.length) return result;
    const links = Object.fromEntries(
      related.map((include) => {
        const records = include.records.filter((target) =>
          linked(
            get(row, include.link.sourceProperty),
            get(target, include.link.targetProperty),
          ),
        );
        const limit = include.link.cardinality === "one" ? 1 : include.limit;
        const truncated = records.length > limit;
        linksTruncated ||= truncated;
        return [
          include.link.name,
          {
            data: records
              .slice(0, limit)
              .map((target) => project(target, include.keys)),
            truncated,
          },
        ];
      }),
    );
    return { ...result, links };
  });
  const hasMore = offset + data.length < rows.length;
  const nextCursor = hasMore
    ? Buffer.from(
        JSON.stringify({
          version: 1,
          offset: offset + data.length,
          contextHash,
          queryHash,
        }),
      ).toString("base64url")
    : null;
  return {
    data,
    nextCursor,
    truncated: hasMore || linksTruncated,
    asOfRevision: state.revision,
    ontologyVersion,
    coverage: {
      scope: "authorized" as const,
      complete: offset === 0 && !hasMore && !linksTruncated,
      paginated: offset > 0 || hasMore,
      linksTruncated,
      note: "Only records and fields available to this account are included; this is not a studio-wide completeness claim.",
    },
  };
}
