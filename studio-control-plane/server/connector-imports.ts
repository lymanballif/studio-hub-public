import { canAccessFinance } from "../shared/permissions.js";
import { privateFinancialRecord } from "./financial-privacy.js";
import { z } from "zod";
import type { ActivityRecord } from "../shared/integrations.js";
import type { Person, StudioState } from "../shared/types.js";

/** Cached Toggl entries and Granola notes. Records here are copies; Helm records exist only after an explicit import. */
export type ActivityLookup = (
  provider: "toggl" | "granola",
  kind: "time" | "note",
  id: string,
) => (ActivityRecord & { ignored: boolean }) | undefined;
export interface ConnectorResult {
  result: Record<string, unknown>;
  projectId: string | null;
  text: string;
  audience: "studio" | "project" | "finance";
}
interface Helpers {
  fail: (message: string, status?: number) => never;
  /** Runs a normal Helm command on the same state, so its permission and lock checks apply unchanged. */
  apply: (action: string, payload: Record<string, unknown>) => ConnectorResult;
  activity: ActivityLookup;
}

export const connectorImportActions = new Set(["time.import", "source.import"]);
const short = z.string().trim().min(1).max(200);

export function applyConnectorAction(
  s: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  helpers: Helpers,
): ConnectorResult | null {
  if (!connectorImportActions.has(action)) return null;
  const { fail, apply, activity } = helpers;
  const parse = <T>(schema: z.ZodType<T>): T => {
    const result = schema.safeParse(raw);
    if (!result.success)
      return fail(result.error.issues.map((issue) => issue.message).join(" "));
    return result.data;
  };

  if (action === "time.import") {
    const input = parse(
      z
        .object({
          provider: z.literal("toggl"),
          externalId: short,
          projectId: short.nullable(),
          assignmentId: short.nullable().optional(),
        })
        .strict(),
    );
    const record = activity("toggl", "time", input.externalId);
    if (!record)
      return fail(
        "That Toggl entry has not been synced. Sync Toggl and try again.",
        404,
      );
    // The entries belong to whoever connected the token. Importing them as anyone else's time would misstate that person's hours.
    if (record.ownerId !== actor.id)
      fail(
        "Only the person who connected Toggl can import these entries.",
        403,
      );

    if (record.ignored)
      fail("This Toggl entry is ignored. Restore it before importing.", 409);
    if (
      s.timeEntries.some(
        (entry) =>
          entry.external?.provider === "toggl" &&
          entry.external.id === record.id,
      )
    )
      fail("This Toggl entry is already recorded in Helm.", 409);
    if (record.billable && input.projectId === null)
      fail(
        "Map billable source time to a client project to preserve its billing classification.",
      );
    const created = apply("time.create", {
      projectId: input.projectId,
      assignmentId: input.assignmentId ?? null,
      date: record.date,
      hours: record.hours,
      billable: record.billable ?? false,
      tags: record.tags,
      ...(record.start && record.end
        ? {
            intervalStart: record.start,
            intervalEnd: record.end,
            intervalTimezone: s.studio.timezone,
          }
        : {}),
      note: (record.description ?? record.title).slice(0, 12000),
    });
    const entry = s.timeEntries.find((item) => item.id === created.result.id);
    for (const saved of s.timeEntries.filter((e) =>
      (created.result.entryIds as string[] | undefined)?.includes(e.id),
    )) {
      saved.external = {
        provider: "toggl",
        id: record.id,
        version: record.version,
      };
      saved.source = "Import";
    }
    return {
      result: {
        id: entry?.id ?? null,
        entryIds: created.result.entryIds ?? (entry ? [entry.id] : []),
      },
      projectId: input.projectId,
      text: canAccessFinance(actor)
        ? `Imported Toggl time: ${record.title}`
        : "Imported Toggl time",
      audience: "project",
    };
  }

  if (!canAccessFinance(actor))
    fail(
      "Unclassified meeting evidence is private to Partners. Use reviewed project notes for operational work.",
      403,
    );
  const input = parse(
    z
      .object({
        provider: z.literal("granola"),
        externalId: short,
        projectId: short.nullable(),
        organizationId: short.optional(),
      })
      .strict(),
  );
  if (!input.projectId && !input.organizationId)
    fail("Choose a project or company for these notes.");
  const record = activity("granola", "note", input.externalId);
  if (!record)
    return fail(
      "That Granola note has not been synced. Sync Granola and try again.",
      404,
    );
  if (!canAccessFinance(actor) && privateFinancialRecord(record))
    fail("Financial source data is private to Partners.", 403);
  if (record.ignored)
    fail("This Granola note is ignored. Restore it before importing.", 409);
  if (
    s.sources.some(
      (source) =>
        source.provider === "granola" && source.externalId === record.id,
    )
  )
    fail("This Granola note is already in Helm.", 409);
  const created = apply("source.create", {
    projectId: input.projectId,
    ...(input.organizationId ? { organizationId: input.organizationId } : {}),
    title: record.title.slice(0, 200),
    kind: "Meeting",
    content: record.content,
    url: record.url,
    author: record.context || undefined,
    occurredAt: record.date,
    audience: input.projectId ? "project" : "finance",
  });
  const source = s.sources.find((item) => item.id === created.result.id);
  if (source) {
    source.provider = "granola";
    source.externalId = record.id;
    source.url = record.url;
  }
  return {
    result: { id: source?.id ?? null },
    projectId: input.projectId,
    text: `Imported Granola notes: ${record.title}`,
    audience: input.projectId ? "project" : "finance",
  };
}
