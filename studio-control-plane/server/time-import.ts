import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Person, StudioState, Timer, TimeEntry } from "../shared/types.js";
import {
  parseTogglCSV,
  togglProjectKey,
  type TogglRow,
  type TogglMappings,
} from "../shared/toggl-import.js";
import {
  changedTimeImportRowStatus,
  initialTimeImportRowStatus,
  readyTimeImportRowStatus,
} from "../shared/import-state.js";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.js";
import { captureAttribution } from "../shared/work-attribution.js";
import { timeRates } from "../shared/time-settings.js";
import { canAccessFinance } from "../shared/permissions.js";
import {
  closeInterval,
  intervalConflict,
  intervalPlan,
  isTimeLocked,
} from "./time-intervals.js";
import { captureTimeDisplay } from "./contractor-time.js";
import { promoteStudioSchema } from "./studio-data.js";
const str = z.string().max(12000),
  id = z.string().min(1).max(200);
export const togglRowSchema = z
  .object({
    id: id.optional(),
    version: str.optional(),
    user: str,
    email: str,
    client: str,
    project: str,
    task: str,
    description: str,
    billable: z.boolean(),
    start: str,
    end: str,
    durationSeconds: z.number().finite(),
    tags: z.array(z.string().trim().min(1).max(100)).max(50),
    amount: str.default(""),
    currency: z.string().max(3).default(""),
    rate: str.optional(),
  })
  .strict();
export const timeImportSchema = z
  .object({
    csv: z.string().max(10000000).optional(),
    rows: z
      .array(z.unknown())
      .max(
        20000,
        "Too many Toggl rows. Narrow the date range to at most 20,000 rows.",
      )
      .optional(),
    previewToken: id.optional(),
    decisions: z
      .record(id, z.enum(["replace", "keep-both", "skip"]))
      .optional(),
    replacements: z.record(id, id).optional(),
    mappings: z
      .object({
        people: z.record(id, id),
        projects: z.record(str, id.nullable()),
        tasks: z.record(str, id.nullable()),
      })
      .strict()
      .optional(),
    historical: z.boolean().optional(),
    /** The timezone set in the exporting Toggl user's profile. CSV clock times are read in it. Defaults to the studio timezone. */ timezone:
      z
        .string()
        .max(100)
        .refine((zone) => {
          try {
            new Intl.DateTimeFormat("en-US", { timeZone: zone });
            return true;
          } catch {
            return false;
          }
        }, "Use a valid IANA timezone")
        .optional(),
  })
  .strict()
  .refine(
    (v) =>
      [
        v.csv !== undefined,
        v.rows !== undefined,
        v.previewToken !== undefined,
      ].filter(Boolean).length === 1,
    "Provide CSV, fetched rows, or a reviewed preview token.",
  )
  .refine(
    (v) =>
      !v.previewToken || Object.keys(v).every((key) => key === "previewToken"),
    "A preview token must be submitted alone; review changed mappings or decisions again.",
  );
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Split = (
  a: number,
  b: number,
  zone: string,
) => { date: string; hours: number }[];
type PreviewRow = {
  index: number;
  row: TogglRow;
  status: "ready" | "skipped" | "duplicate" | "changed" | "review";
  reason: string;
  personId?: string;
  projectId?: string | null;
  external: { provider: "toggl"; id: string; version: string };
  timer?: Timer;
  plan?: ReturnType<typeof intervalPlan>;
  start?: string | null;
  end?: string | null;
  existingIds: string[];
  existingSources: {
    id: string;
    start: string;
    end: string;
    description: string;
  }[];
  replaceIds: string[];
};
type ImportPreview = {
  input: z.infer<typeof timeImportSchema>;
  mappings: TogglMappings;
  preview: PreviewRow[];
  counts: Record<string, number>;
  people: { id: string; seconds: number }[];
  projects: { id: string; seconds: number }[];
  sourceSeconds: number;
  identicalSourceRows: number;
  processedRows?: number;
};
const unfinishedChunks = new WeakMap<StudioState, ImportPreview>();
const previews = new Map<
  string,
  {
    actor: string;
    revision: number;
    scope: string;
    expires: number;
    result: ImportPreview;
  }
>();
export function rememberTimeImportPreview(
  s: StudioState,
  actor: Person,
  result: ImportPreview,
  now: Date,
) {
  for (const [key, value] of previews)
    if (value.expires < now.getTime()) previews.delete(key);
  while (previews.size >= 3) previews.delete(previews.keys().next().value!);
  const token = randomUUID();
  previews.set(token, {
    actor: actor.id,
    revision: s.revision,
    scope: hash(s),
    expires: now.getTime() + 15 * 60000,
    result,
  });
  return token;
}
function reviewedPreview(
  s: StudioState,
  actor: Person,
  token: string,
  now: Date,
) {
  const saved = previews.get(token);
  if (!saved || saved.expires < now.getTime() || saved.actor !== actor.id)
    throw new Error("This import preview expired. Review the source again.");
  if (saved.revision !== s.revision || saved.scope !== hash(s))
    throw new Error(
      "The workspace changed after this preview. Review the import again.",
    );
  return saved.result;
}
const metadataKey = (
  row: Pick<TogglRow, "email" | "client" | "project" | "description">,
) =>
  JSON.stringify([
    row.email.toLowerCase(),
    row.client,
    row.project,
    row.description,
  ]);
const intervalKey = (
  row: Pick<TogglRow, "email" | "client" | "project" | "start" | "end">,
) =>
  JSON.stringify([
    row.email.toLowerCase(),
    row.client,
    row.project,
    row.start,
    row.end,
  ]);
type IntervalNode<T> = {
  start: number;
  end: number;
  max: number;
  priority: number;
  value: T;
  left?: IntervalNode<T>;
  right?: IntervalNode<T>;
};
class ImportIntervals<T extends { id: string }> {
  private root?: IntervalNode<T>;
  private refresh(node: IntervalNode<T>) {
    node.max = Math.max(
      node.end,
      node.left?.max ?? -Infinity,
      node.right?.max ?? -Infinity,
    );
    return node;
  }
  private insert(
    node: IntervalNode<T> | undefined,
    added: IntervalNode<T>,
  ): IntervalNode<T> {
    if (!node) return added;
    if (added.start < node.start) {
      node.left = this.insert(node.left, added);
      if (node.left.priority < node.priority) {
        const next = node.left;
        node.left = next.right;
        next.right = this.refresh(node);
        return this.refresh(next);
      }
    } else {
      node.right = this.insert(node.right, added);
      if (node.right.priority < node.priority) {
        const next = node.right;
        node.right = next.left;
        next.left = this.refresh(node);
        return this.refresh(next);
      }
    }
    return this.refresh(node);
  }
  add(start: string, end: string, value: T) {
    const a = Date.parse(start),
      b = Date.parse(end);
    if (Number.isFinite(a) && b > a)
      this.root = this.insert(this.root, {
        start: a,
        end: b,
        max: b,
        priority: Math.random(),
        value,
      });
  }
  overlap(start: number, end: number, excluded: Set<string>): T | undefined {
    const visit = (node: IntervalNode<T> | undefined): T | undefined => {
      if (!node || node.max <= start) return;
      const left = visit(node.left);
      if (left) return left;
      if (node.start < end && node.end > start && !excluded.has(node.value.id))
        return node.value;
      if (node.start < end) return visit(node.right);
    };
    return visit(this.root);
  }
}
/** Per-person/day totals and interval trees keep each row independent of the growing workspace size. */
function importIndex(s: StudioState) {
  type Pending = NonNullable<StudioState["pendingTimeIntervals"]>[number];
  const days = new Map<
      string,
      {
        hours: number;
        removedHours: number;
        entries: ImportIntervals<TimeEntry>;
        pending: ImportIntervals<Pending>;
      }
    >(),
    key = (person: string, date: string) => person + "|" + date;
  const day = (person: string, date: string) => {
    const k = key(person, date);
    let bucket = days.get(k);
    if (!bucket) {
      bucket = {
        hours: 0,
        removedHours: 0,
        entries: new ImportIntervals<TimeEntry>(),
        pending: new ImportIntervals<Pending>(),
      };
      days.set(k, bucket);
    }
    return bucket;
  };
  for (const entry of s.timeEntries) {
    const bucket = day(entry.personId, entry.date);
    bucket.hours += entry.hours;
    if (entry.intervalStart && entry.intervalEnd)
      bucket.entries.add(entry.intervalStart, entry.intervalEnd, entry);
  }
  for (const pending of s.pendingTimeIntervals ?? [])
    if (["needs-review", "needs-correction"].includes(pending.status))
      for (const portion of pending.portions)
        day(pending.timer.personId, portion.date).pending.add(
          pending.timer.startedAt,
          pending.stoppedAt,
          pending,
        );
  return {
    day,
    remove(entries: TimeEntry[]) {
      for (const entry of entries)
        day(entry.personId, entry.date).removedHours += entry.hours;
    },
    add(timer: Timer, end: string, plan: ReturnType<typeof intervalPlan>) {
      for (const part of plan.parts) {
        const bucket = day(timer.personId, part.date);
        if (part.reason)
          bucket.pending.add(part.start, part.end, {
            id: timer.id,
            timer: { ...timer, startedAt: part.start },
            stoppedAt: part.end,
            portions: [{ date: part.date, hours: part.hours }],
            reason: part.reason,
            status: "needs-review",
            entryIds: [],
          });
        else {
          bucket.hours += part.hours;
          bucket.entries.add(part.start, part.end, {
            ...timer,
            id: timer.id,
            date: part.date,
            hours: part.hours,
            source: "Import",
            revision: 1,
            intervalStart: part.start,
            intervalEnd: part.end,
            intervalTimezone: timer.timezone,
          });
        }
      }
    },
  };
}
export function previewTimeImport(
  s: StudioState,
  actor: Person,
  raw: unknown,
  now: Date,
  split: Split,
): ImportPreview {
  const input = timeImportSchema.parse(raw);
  if (input.previewToken) {
    const saved = reviewedPreview(s, actor, input.previewToken, now);
    if (
      saved.input.historical &&
      (actor.type === "Contractor" || actor.role !== "Partner")
    )
      throw new Error("Only Partners can import historical time.");
    if (
      actor.type === "Contractor" ||
      (!["Partner", "Operations"].includes(actor.role) &&
        saved.preview.some((r) => r.personId && r.personId !== actor.id))
    )
      throw new Error(
        "Your access to this imported time changed. Review the source again.",
      );
    return saved;
  }
  const manager =
      actor.type !== "Contractor" &&
      ["Partner", "Operations"].includes(actor.role),
    partner = actor.type !== "Contractor" && actor.role === "Partner";
  if (!manager && input.rows)
    throw new Error("Only a manager can import fetched Toggl rows.");
  if (!manager && (input.decisions || input.replacements))
    throw new Error("A manager must review changed source records.");
  if (input.historical && !partner)
    throw new Error(
      "Only Partners can import historical time for inactive people.",
    );
  const rows = (
    input.csv !== undefined ? parseTogglCSV(input.csv) : input.rows!
  ) as TogglRow[];
  if (rows.length > 20000)
    throw new Error(
      "Too many Toggl rows. Narrow the date range to at most 20,000 rows.",
    );
  const mappings: TogglMappings = {
      people: {
        ...(manager ? s.togglMappings?.people : {}),
        ...input.mappings?.people,
      },
      projects: {
        ...(manager ? s.togglMappings?.projects : {}),
        ...input.mappings?.projects,
      },
      tasks: {
        ...(manager ? s.togglMappings?.tasks : {}),
        ...input.mappings?.tasks,
      },
    },
    occurrences = new Map<string, number>(),
    existingById = new Map<string, (TimeEntry | Timer)[]>(),
    sourceOwners = new Map<string, Set<string>>(),
    existingByMetadata = new Map<string, Map<number, (TimeEntry | Timer)[]>>(),
    metadataSourceIds = new Map<string, Set<string>>(),
    existingByInterval = new Map<string, (TimeEntry | Timer)[]>(),
    people = new Map(s.people.map((p) => [p.id, p])),
    emailPeople = new Map(
      s.people
        .filter((p) => p.email)
        .map((p) => [p.email!.toLowerCase(), p.id]),
    ),
    projects = new Map(
      s.projects.filter((p) => !p.removedAt).map((p) => [p.id, p]),
    ),
    tasks = new Map(s.assignments.map((t) => [t.id, t]));
  const scoped = (person: string, key: string) => JSON.stringify([person, key]),
    sourceZone = input.timezone ?? s.studio.timezone;
  const index = importIndex(s),
    replacing = new Set<string>(),
    preview: PreviewRow[] = [],
    deletedSources = new Set(
      (s.importTombstones ?? []).map((t) => scoped(t.personId, t.id)),
    );
  let identicalSourceRows = 0;
  const addExisting = (
    map: Map<string, (TimeEntry | Timer)[]>,
    key: string,
    entry: TimeEntry | Timer,
  ) => {
    const values = map.get(key) ?? [];
    values.push(entry);
    map.set(key, values);
  };
  for (const entry of [
    ...s.timeEntries,
    ...(s.pendingTimeIntervals ?? [])
      .filter((p) => p.status !== "dismissed")
      .map((p) => p.timer),
  ])
    if (entry.external?.provider === "toggl") {
      addExisting(
        existingById,
        scoped(entry.personId, entry.external.id),
        entry,
      );
      const owners = sourceOwners.get(entry.external.id) ?? new Set<string>();
      owners.add(entry.personId);
      sourceOwners.set(entry.external.id, owners);
      const meta = entry.importMetadata as unknown as TogglRow | undefined;
      if (meta) {
        const key = scoped(entry.personId, metadataKey(meta)),
          day = Math.floor(Date.parse(meta.start) / 86400000),
          days =
            existingByMetadata.get(key) ??
            new Map<number, (TimeEntry | Timer)[]>();
        days.set(day, [...(days.get(day) ?? []), entry]);
        existingByMetadata.set(key, days);
        if (!meta.id) {
          const sources = metadataSourceIds.get(key) ?? new Set<string>();
          sources.add(entry.external.id);
          metadataSourceIds.set(key, sources);
        }
        addExisting(
          existingByInterval,
          scoped(entry.personId, intervalKey(meta)),
          entry,
        );
      }
    }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const source = rows[rowIndex],
      validated = togglRowSchema.safeParse(source);
    let row = source,
      reason = "";
    if (!validated.success)
      reason = validated.error.issues
        .map((issue) => `${issue.path.join(".") || "row"}: ${issue.message}`)
        .join("; ");
    else row = validated.data;
    // Invalid rows are still represented for review, but never reach the interval planner or persisted state.
    if (reason) {
      preview.push({
        index: rowIndex,
        row: {
          user: "",
          email: "",
          client: "",
          project: "",
          task: "",
          description:
            typeof source?.description === "string"
              ? source.description.slice(0, 12000)
              : "Invalid source row",
          billable: false,
          start: "",
          end: "",
          durationSeconds: Number.isFinite(source?.durationSeconds)
            ? source.durationSeconds
            : 0,
          tags: [],
          amount: "",
          currency: "",
        },
        status: "skipped",
        reason: Number.isNaN(source?.durationSeconds)
          ? "Duration must use HH:MM:SS (for example 01:30:00)."
          : reason,
        external: { provider: "toggl", id: "invalid-" + rowIndex, version: "" },
        existingIds: [],
        existingSources: [],
        replaceIds: [],
      });
      continue;
    }
    const pkey = togglProjectKey(row),
      personId = mappings.people[row.email] ?? emailPeople.get(row.email),
      person = people.get(personId ?? "");
    const matches = [...projects.values()].filter(
        (p) =>
          p.name === row.project &&
          (!row.client ||
            s.organizations.find((c) => c.id === p.clientId)?.name ===
              row.client),
      ),
      projectId = Object.hasOwn(mappings.projects, pkey)
        ? mappings.projects[pkey]
        : !row.project
          ? null
          : matches.length === 1
            ? matches[0].id
            : undefined,
      taskKey = JSON.stringify([pkey, row.task]),
      assignmentId = mappings.tasks[taskKey] ?? null,
      task = tasks.get(assignmentId ?? "");
    const instant = (value: string, preferred?: string) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[zZ]|[+-]\d\d:\d\d)?$/.test(
        value,
      )
        ? /[zZ]|[+-]\d\d:\d\d$/.test(value)
          ? Number.isFinite(Date.parse(value))
            ? new Date(value).toISOString()
            : null
          : localTimeInstant(
              value.slice(0, 10),
              value.slice(11),
              sourceZone,
              preferred,
            )
        : null;
    const start = instant(row.start),
      preferred =
        start && Number.isFinite(Date.parse(start) + row.durationSeconds * 1000)
          ? new Date(
              Date.parse(start) + row.durationSeconds * 1000,
            ).toISOString()
          : undefined,
      end = instant(row.end, preferred),
      identity = hash([
        row.email,
        row.client,
        row.project,
        start,
        end,
        row.description,
        row.billable,
        row.task,
        row.tags,
        row.amount,
        row.currency,
        row.rate,
      ]),
      occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    if (occurrence > 1) identicalSourceRows++;
    const externalId = row.id ?? identity + "#" + occurrence,
      version = row.version ?? hash(row),
      external = { provider: "toggl" as const, id: externalId, version };
    if (!row.email) reason = "The source is missing its Toggl user identity";
    else if (!(row.durationSeconds > 0))
      reason = "Duration must be greater than zero.";
    else if (row.durationSeconds > 86400)
      reason = "Duration exceeds the 24-hour import limit.";
    else if (!start || !end)
      reason =
        "Dates must use YYYY-MM-DD and times must use HH:MM:SS in the source timezone (" +
        sourceZone +
        ").";
    else if (Date.parse(end) <= Date.parse(start))
      reason = "The end must be after the start.";
    else if (
      Math.abs(
        (Date.parse(end) - Date.parse(start)) / 1000 - row.durationSeconds,
      ) > 0.001
    )
      reason = "Duration does not match the source start and end times.";
    else if (Date.parse(end) > now.getTime())
      reason = "End time is in the future";
    else if (start.slice(0, 10) < "2000-01-01") reason = "Date is before 2000";
    else if (!person) reason = "Map this Toggl user to a Helm person";
    else if (
      !manager &&
      (person.id !== actor.id ||
        row.email.trim().toLowerCase() !== actor.email?.trim().toLowerCase())
    )
      reason =
        "A manager must review an import for a different source identity";
    else if (
      manager &&
      person.id !== actor.id &&
      !canAccessFinance(actor) &&
      person.type !== "Contractor" &&
      person.role !== "Designer"
    )
      reason = "Only a finance Partner can import this person’s time";
    else if (person.active === false && !input.historical)
      reason = "Enable Partner historical import for this former person";
    else if (projectId === null && row.billable)
      reason =
        "Map billable source time to a client project to preserve its billing classification";
    else if (projectId === undefined)
      reason = "Map this Toggl project or choose No project (internal)";
    else if (projectId && !projects.has(projectId))
      reason = "Project is unavailable";
    else if (
      actor.type === "Contractor" &&
      (!projectId || !actor.projectIds.includes(projectId))
    )
      reason = "Choose a permitted project";
    else if (
      person.type === "Contractor" &&
      !input.historical &&
      (!projectId || !person.projectIds.includes(projectId))
    )
      reason = "The time owner cannot access this project";
    else if (assignmentId && (!task || task.projectId !== projectId))
      reason = "Task does not belong to the mapped project";
    let existing = existingById.get(scoped(personId ?? "", externalId)) ?? [],
      farSourceCount = 0;
    const otherOwner =
      personId &&
      [...(sourceOwners.get(externalId) ?? [])].some(
        (owner) => owner !== personId,
      );
    // CSVs have no stable ID. Check nearby originals first, then a bounded sample across all dates so even distant moves require review.
    if (!existing.length && !row.id) {
      const day = Math.floor(Date.parse(row.start) / 86400000),
        nearby = existingByMetadata.get(
          scoped(personId ?? "", metadataKey(row)),
        ),
        candidates = [
          ...Array.from(
            { length: 63 },
            (_, i) => nearby?.get(day + i - 31) ?? [],
          )
            .flat()
            .filter((e) => !e.importMetadata?.id),
          ...(
            existingByInterval.get(scoped(personId ?? "", intervalKey(row))) ??
            []
          ).filter((e) => !e.importMetadata?.id),
        ];
      existing = [...new Map(candidates.map((e) => [e.id, e])).values()];
      if (!existing.length) {
        const sources = metadataSourceIds.get(
          scoped(personId ?? "", metadataKey(row)),
        );
        if (sources?.size) {
          farSourceCount = sources.size;
          let sampled = 0;
          for (const sourceId of sources) {
            existing.push(
              ...(existingById.get(scoped(personId ?? "", sourceId)) ?? []),
            );
            if (++sampled === 5) break;
          }
        }
      }
    }
    let status: PreviewRow["status"] = initialTimeImportRowStatus(
      !!reason,
      !!existing.length,
      !reason &&
        !!existing.length &&
        existing.every(
          (e) =>
            e.external!.id === externalId && e.external!.version === version,
        ),
    );
    const existingIds = existing.map((e) => e.id),
      sourceGroups = new Map<string, (TimeEntry | Timer)[]>();
    for (const entry of existing) {
      const id = entry.external!.id,
        group = sourceGroups.get(id) ?? [];
      group.push(entry);
      sourceGroups.set(id, group);
    }
    const existingSources = [...sourceGroups].map(([id, group]) => ({
        id,
        start: String(group[0].importMetadata?.start ?? ""),
        end: String(group[0].importMetadata?.end ?? ""),
        description: String(group[0].importMetadata?.description ?? ""),
      })),
      replaceIds: string[] = [];
    // Time deleted in Helm after an earlier import stays deleted. Restore it in Helm rather than re-importing it.
    if (
      !reason &&
      status === "ready" &&
      personId &&
      deletedSources.has(scoped(personId, externalId))
    ) {
      status = "duplicate";
      reason =
        "Deleted in Helm after an earlier import, so it is not imported again.";
    }
    if (otherOwner && !reason && status !== "duplicate") {
      status = "changed";
      reason =
        "This Toggl source ID is already assigned to another person. A manager must review the ownership conflict.";
      if (manager && input.decisions?.[externalId] === "keep-both") {
        status = "ready";
        reason = "Ownership conflict reviewed; keep both confirmed";
      }
    }
    if (status === "changed" && !otherOwner) {
      reason =
        "Possibly changed since import — choose replace, keep both, or skip. Reports API IDs are recommended for re-syncs." +
        (farSourceCount > existingSources.length
          ? ` ${farSourceCount} matching originals exist across all dates; showing ${existingSources.length} candidates.`
          : "");
      const decision = input.decisions?.[externalId];
      status = changedTimeImportRowStatus(decision);
      if (decision === "skip") {
        reason = "Skipped by import review";
      } else if (decision === "keep-both") {
        reason = "Keep both explicitly confirmed";
      } else if (decision === "replace") {
        const selected =
            input.replacements?.[externalId] ??
            (existingSources.length === 1 ? existingSources[0].id : undefined),
          originals = selected ? sourceGroups.get(selected) : undefined;
        if (!originals) {
          reason = "Choose the specific original source entry to replace.";
        } else {
          const originalIds = new Set(originals.map((e) => e.id)),
            groups = new Set(
              originals
                .filter((e) => "splitGroupId" in e)
                .map((e) => (e as TimeEntry).splitGroupId)
                .filter(Boolean),
            );
          const oldEntries = s.timeEntries.filter(
              (entry) =>
                originalIds.has(entry.id) ||
                (entry.splitGroupId && groups.has(entry.splitGroupId)),
            ),
            oldPending = (s.pendingTimeIntervals ?? []).filter(
              (p) =>
                p.timer.external?.provider === "toggl" &&
                p.timer.external.id === selected &&
                p.timer.personId === personId,
            );
          if (
            oldEntries.some((e) => isTimeLocked(s, e.personId, e.date)) ||
            oldPending.some((p) =>
              p.portions.some((d) => isTimeLocked(s, p.timer.personId, d.date)),
            )
          )
            reason =
              "The original entry belongs to a locked week. Return that week before replacing it.";
          else if (oldPending.some((p) => p.status === "posted"))
            reason =
              "This source has reconciled review captures. Review the original captures before replacing it.";
          else {
            replaceIds.push(
              ...oldEntries.map((e) => e.id),
              ...oldPending.map((p) => p.id),
            );
            if (replaceIds.some((id) => replacing.has(id))) {
              status = "skipped";
              reason =
                "This original source row is already being replaced in this batch";
            } else {
              status = "ready";
              reason = "Replace explicitly confirmed";
              for (const id of replaceIds) replacing.add(id);
              index.remove(oldEntries);
            }
          }
        }
      }
    }
    if (!manager && status !== "ready") {
      status = "skipped";
      reason = "This row requires manager review or has already been imported.";
      existing.length = 0;
      existingIds.length = 0;
      existingSources.length = 0;
      replaceIds.length = 0;
    }
    // Existing entries are shown only when the actor may edit that person's time. A rejected row never reveals
    // another person's saved notes or entry ids, which visibleState hides from non-finance managers.
    if (
      status === "skipped" ||
      !person ||
      (person.id !== actor.id &&
        !canAccessFinance(actor) &&
        person.type !== "Contractor" &&
        person.role !== "Designer")
    ) {
      existing.length = 0;
      existingIds.length = 0;
      existingSources.length = 0;
      if (status !== "ready") replaceIds.length = 0;
    }
    let timer: Timer | undefined,
      plan: ReturnType<typeof intervalPlan> | undefined;
    if (status === "ready") {
      const target = {
          projectId: projectId!,
          assignmentId,
          deliverableId: task?.deliverableId ?? null,
        },
        date = zonedDateTime(start!, s.studio.timezone).date,
        rates = timeRates(s, personId!, projectId!, date);
      timer = {
        ...target,
        id: randomUUID(),
        personId: personId!,
        note: row.description,
        billable: projectId !== null && row.billable,
        tags: row.tags,
        startedAt: start!,
        timezone: s.studio.timezone,
        external,
        importMetadata: { ...row, costRateFallback: rates.costRateFallback },
        ...rates,
        attribution: captureAttribution(s, target, actor.id, now.toISOString()),
        displaySnapshot: captureTimeDisplay(s, target, now.toISOString()),
      };
      const dates = split(
          Date.parse(start!),
          Date.parse(end!),
          s.studio.timezone,
        ).map((d) => d.date),
        entries: TimeEntry[] = [],
        pending: NonNullable<StudioState["pendingTimeIntervals"]> = [];
      for (const date of dates) {
        const bucket = index.day(personId!, date),
          overlap = bucket.entries.overlap(
            Date.parse(start!),
            Date.parse(end!),
            replacing,
          );
        if (overlap) entries.push(overlap);
        const hours =
          bucket.hours - bucket.removedHours - (overlap?.hours ?? 0);
        if (hours)
          entries.push({
            ...timer,
            id: "daily-total-" + date,
            date,
            hours,
            source: "Import",
            revision: 1,
          });
        const capture = bucket.pending.overlap(
          Date.parse(start!),
          Date.parse(end!),
          replacing,
        );
        if (capture) pending.push(capture);
      }
      const local = {
        ...s,
        timeEntries: entries,
        pendingTimeIntervals: pending,
        timers: s.timers.filter((t) => t.personId === personId),
      };
      plan = intervalPlan(local, timer, end!, now, split);
      timer.importMetadata!.dailyCostRates = Object.fromEntries(
        plan.daily.map((part) => {
          const rate = timeRates(s, personId!, projectId!, part.date);
          return [
            part.date,
            {
              costRateCents: rate.costRateCents,
              costRateFallback: rate.costRateFallback,
            },
          ];
        }),
      );
      const conflict = intervalConflict(local, personId!, start!, end!, now);
      if (conflict) for (const part of plan.parts) part.reason ??= conflict;
      if (plan.parts.some((p) => p.reason)) {
        status = readyTimeImportRowStatus(true);
        reason = plan.parts.find((p) => p.reason)!.reason!;
      }
    }
    if (!manager && status === "review") {
      status = "skipped";
      reason = "This row requires manager review.";
      timer = undefined;
      plan = undefined;
    }
    if (timer && plan) index.add(timer, end!, plan);
    preview.push({
      index: rowIndex,
      row,
      status,
      reason,
      personId,
      projectId,
      external,
      timer,
      plan,
      start,
      end,
      existingIds,
      existingSources,
      replaceIds,
    });
  }
  const totals = (key: "personId" | "projectId") => {
    const values = new Map<string, number>();
    for (const row of preview)
      if (row.status === "ready" || row.status === "review") {
        const id = row[key] ?? "internal";
        values.set(id, (values.get(id) ?? 0) + row.row.durationSeconds);
      }
    return [...values].map(([id, seconds]) => ({ id, seconds }));
  };
  return {
    input,
    mappings,
    preview,
    counts: Object.fromEntries(
      ["ready", "review", "skipped", "duplicate", "changed"].map((status) => [
        status,
        preview.filter((r) => r.status === status).length,
      ]),
    ),
    people: totals("personId"),
    projects: totals("projectId"),
    sourceSeconds: rows.reduce(
      (n, r) =>
        n + (Number.isFinite(r?.durationSeconds) ? r.durationSeconds : 0),
      0,
    ),
    identicalSourceRows,
  };
}
/** Continuations are minted only after the write pipeline has set the new revision and its activity. */
export function finalizeTimeImportChunk(
  s: StudioState,
  actor: Person,
  now: Date,
  result: Record<string, unknown>,
) {
  const remaining = unfinishedChunks.get(s);
  if (!remaining) return;
  unfinishedChunks.delete(s);
  result.nextPreviewToken = rememberTimeImportPreview(s, actor, remaining, now);
}
export function commitTimeImport(
  s: StudioState,
  actor: Person,
  raw: unknown,
  now: Date,
  split: Split,
) {
  const requested = timeImportSchema.parse(raw);
  if (
    !requested.previewToken &&
    (requested.rows?.length ?? parseTogglCSV(requested.csv!).length) > 2000
  )
    throw new Error(
      "Large time imports must be previewed first. Use /api/time/import/preview, then commit its previewToken in resumable chunks.",
    );
  const result = previewTimeImport(s, actor, raw, now, split),
    reviewed = Boolean((raw as { previewToken?: string })?.previewToken),
    ready = result.preview.filter((row) => row.timer && row.plan),
    selected = reviewed ? ready.slice(0, 500) : ready,
    remaining = ready.slice(selected.length),
    entryIds: string[] = [],
    pendingIds: string[] = [],
    candidate = structuredClone(s),
    remove = new Set(selected.flatMap((row) => row.replaceIds));
  candidate.timeEntries = candidate.timeEntries.filter(
    (e) => !remove.has(e.id),
  );
  candidate.pendingTimeIntervals = candidate.pendingTimeIntervals?.filter(
    (p) => !remove.has(p.id),
  );
  for (const row of selected) {
    const outcome = closeInterval(candidate, row.timer!, row.end!, row.plan!);
    entryIds.push(...outcome.entryIds);
    if ("pendingIds" in outcome) pendingIds.push(...outcome.pendingIds!);
  }
  if (
    actor.type !== "Contractor" &&
    ["Partner", "Operations"].includes(actor.role)
  )
    candidate.togglMappings = result.mappings; // The workspace owner validates the complete resulting state against startup migration immediately before its atomic persistence.
  promoteStudioSchema(candidate);
  Object.assign(s, candidate);
  const processedRows = (result.processedRows ?? 0) + selected.length;
  if (remaining.length)
    unfinishedChunks.set(s, { ...result, preview: remaining, processedRows });
  return {
    result: {
      entryIds,
      pendingIds,
      counts: result.counts,
      processedRows,
      remainingRows: remaining.length,
    },
    projectId: null,
    text: remaining.length
      ? `Imported ${selected.length} reviewed Toggl rows; ${remaining.length} remain`
      : "Imported a reviewed Toggl time batch",
    audience: "studio" as const,
  };
}
