import type { ActivityRecord } from "../shared/integrations.js";
import { ProviderError, type Fetch } from "./quickbooks.js";

const togglBase = "https://api.track.toggl.com/api/v9";
const granolaBase = "https://public-api.granola.ai";
/** Toggl's me/time_entries endpoint rejects ranges much longer than three months. */
const togglWindowDays = 89;
/** Granola documents five requests per second sustained; stay well under it. */
const granolaPauseMs = 250;
const granolaNoteLimit = 1000;
const noteCharacters = 12000;

export interface ConnectorOptions {
  fetchImpl: Fetch;
  now: () => Date;
  timezone: string;
  scope?: { workspaceId?: number; folderId?: string; spaceId?: string };
  since?: string;
  pause?: (ms: number) => Promise<void>;
}
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function dayIn(timezone: string, at: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}
function shiftedDay(days: number, from: Date) {
  return new Date(from.getTime() + days * 86400000).toISOString().slice(0, 10);
}
async function read(response: Response, label: string): Promise<unknown> {
  if (response.ok) return response.json().catch(() => null);
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403)
    throw new ProviderError(
      `${label} rejected the key. Connect again with a current key.`,
      true,
    );
  if (label === "Granola" && response.status === 404)
    throw new ProviderError(
      "Granola no longer provides access to this source. Connect again with an accessible space or folder.",
      true,
    );
  if (response.status === 402)
    throw new ProviderError(
      `${label} has reached its API allowance. Try again after the quota resets.`,
    );
  if (response.status === 429)
    throw new ProviderError(
      `${label} is limiting requests. Try again in a few minutes.`,
    );
  throw new ProviderError(
    `${label} could not complete the request. No records were changed.`,
  );
}
async function call(
  fetchImpl: Fetch,
  url: URL,
  headers: Record<string, string>,
  label: string,
) {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new ProviderError(
      `${label} could not be reached. No records were changed.`,
    );
  }
  const data = await read(response, label);
  if (data === null)
    throw new ProviderError(
      `${label} returned a response Helm could not read.`,
    );
  return data;
}

export interface TogglSync {
  accountName: string;
  records: Omit<ActivityRecord, "ownerId" | "imported" | "ignored">[];
}

/** Toggl Track v9 with a personal API token: HTTP Basic, token as the user and the literal `api_token` as the password. */
export function createTogglClient(
  token: string,
  { fetchImpl, now, timezone, scope }: ConnectorOptions,
) {
  const headers = {
    Authorization: `Basic ${Buffer.from(`${token}:api_token`).toString("base64")}`,
  };
  const label = "Toggl";
  return {
    async discover() {
      const me = (await call(
        fetchImpl,
        new URL(`${togglBase}/me`),
        headers,
        label,
      )) as { id?: number; fullname?: string; email?: string };
      const rows = await call(
        fetchImpl,
        new URL(`${togglBase}/me/workspaces`),
        headers,
        label,
      );
      if (!Array.isArray(rows))
        throw new ProviderError("Toggl did not return your workspaces.");
      return {
        name: me.fullname || me.email || "Toggl account",
        workspaces: rows
          .filter((row) => Number.isSafeInteger(row?.id))
          .map((row) => ({
            id: row.id as number,
            name: typeof row.name === "string" ? row.name : "Workspace",
          })),
      };
    },
    async verify() {
      const me = (await call(
        fetchImpl,
        new URL(`${togglBase}/me`),
        headers,
        label,
      )) as { fullname?: string; email?: string };
      return { name: me.fullname || me.email || "Toggl account" };
    },
    async sync(): Promise<TogglSync> {
      const me = (await call(
        fetchImpl,
        new URL(`${togglBase}/me`),
        headers,
        label,
      )) as {
        fullname?: string;
        email?: string;
        default_workspace_id?: number;
      };
      if (!scope?.workspaceId)
        throw new ProviderError("Choose a Toggl workspace before syncing.");
      const at = now();
      const url = new URL(`${togglBase}/me/time_entries`);
      url.search = new URLSearchParams({
        start_date: shiftedDay(-togglWindowDays, at),
        end_date: shiftedDay(1, at),
      }).toString();
      const entries = await call(fetchImpl, url, headers, label);
      if (!Array.isArray(entries))
        throw new ProviderError(
          "Toggl returned a response Helm could not read.",
        );
      // Project names are context only. A failed lookup leaves them blank rather than failing the sync.
      const projects = new Map<number, string>();
      if (scope.workspaceId) {
        try {
          const list = await call(
            fetchImpl,
            new URL(`${togglBase}/workspaces/${scope.workspaceId}/projects`),
            headers,
            label,
          );
          if (Array.isArray(list))
            for (const project of list as { id?: number; name?: string }[])
              if (project.id && project.name)
                projects.set(project.id, project.name);
        } catch {
          /* context only */
        }
      }
      const records: TogglSync["records"] = [];
      for (const entry of entries as {
        id?: number;
        description?: string;
        start?: string;
        stop?: string;
        duration?: number;
        billable?: boolean;
        tags?: string[];
        at?: string;
        workspace_id?: number;
        wid?: number;
        project_id?: number | null;
      }[]) {
        // A running timer has a negative duration; it is not finished work yet.
        if ((entry.workspace_id ?? entry.wid) !== scope.workspaceId) continue;
        if (
          !entry.id ||
          !entry.stop ||
          typeof entry.duration !== "number" ||
          entry.duration <= 0
        )
          continue;
        const hours = entry.duration / 3600;
        if (hours > 24 || !entry.start) continue;
        records.push({
          provider: "toggl",
          kind: "time",
          id: String(entry.id),
          version: String(entry.at ?? entry.stop),
          date: dayIn(timezone, new Date(entry.start)),
          title: entry.description || "Toggl time entry",
          description: entry.description ?? "",
          hours,
          start: entry.start,
          end: entry.stop,
          billable: entry.billable ?? false,
          tags: entry.tags ?? [],
          context: entry.project_id
            ? (projects.get(entry.project_id) ?? "")
            : "",
          content: "",
          url: "",
        });
      }
      return {
        accountName: me.fullname || me.email || "Toggl account",
        records,
      };
    },
  };
}

export interface GranolaSync {
  accountName: string;
  records: Omit<ActivityRecord, "ownerId" | "imported" | "ignored">[];
}

interface GranolaNote {
  id?: string;
  title?: string;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  summary?: string;
  summary_text?: string;
  summary_markdown?: string;
  web_url?: string;
  owner?: { name?: string; email?: string };
  transcript?: { speaker?: { source?: string }; text?: string }[];
}

/** Granola's public API with a personal key (grn_…). Only notes with a generated summary and transcript are listed. */
export function createGranolaClient(
  key: string,
  { fetchImpl, now, scope, since, pause = wait }: ConnectorOptions,
) {
  const headers = { Authorization: `Bearer ${key}` };
  const label = "Granola";
  const listPage = async (createdAfter: string, cursor?: string) => {
    const url = new URL(`${granolaBase}/v1/notes`);
    url.search = new URLSearchParams({
      page_size: "30",
      ...(since ? { updated_after: since } : {}),
      ...(scope?.folderId ? { folder_id: scope.folderId } : {}),
      ...(scope?.spaceId ? { space_id: scope.spaceId } : {}),
      ...(cursor ? { cursor } : {}),
    }).toString();
    return (await call(fetchImpl, url, headers, label)) as {
      notes?: GranolaNote[];
      data?: GranolaNote[];
      hasMore?: boolean;
      cursor?: string;
    };
  };
  return {
    async discover() {
      async function list(kind: "spaces" | "folders") {
        const rows: { id: string; name: string; spaceId?: string }[] = [];
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const url = new URL(`${granolaBase}/v1/${kind}`);
          url.search = new URLSearchParams({
            page_size: "30",
            ...(cursor ? { cursor } : {}),
          }).toString();
          const page = (await call(fetchImpl, url, headers, label)) as Record<
            string,
            any
          >;
          for (const row of page[kind] ?? [])
            if (typeof row.id === "string" && typeof row.name === "string")
              rows.push({
                id: row.id,
                name: row.name,
                ...(typeof row.space_id === "string"
                  ? { spaceId: row.space_id }
                  : {}),
              });
          if (page.hasMore && !page.cursor)
            throw new ProviderError(
              "Granola omitted a page cursor. Try again later.",
            );
          cursor = page.hasMore ? page.cursor : undefined;
          if (cursor && seen.has(cursor))
            throw new ProviderError(
              "Granola repeated a page cursor. Try again later.",
            );
          if (cursor) seen.add(cursor);
          await pause(granolaPauseMs);
        } while (cursor && rows.length < 1000);
        if (cursor)
          throw new ProviderError("Choose a narrower Granola source.");
        return rows;
      }
      return {
        name: "Granola workspace",
        spaces: await list("spaces"),
        folders: await list("folders"),
      };
    },
    async verify() {
      await listPage(new Date(now().getTime() - 86400000).toISOString());
      return { name: "Granola workspace" };
    },
    async sync(): Promise<GranolaSync> {
      if (!scope?.folderId && !scope?.spaceId)
        throw new ProviderError(
          "Choose a Granola space or folder before syncing.",
        );
      const createdAfter = new Date(
        now().getTime() - togglWindowDays * 86400000,
      ).toISOString();
      const summaries: GranolaNote[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await listPage(createdAfter, cursor);
        summaries.push(...(page.notes ?? page.data ?? []));
        if (page.hasMore && !page.cursor)
          throw new ProviderError(
            "Granola omitted a page cursor. Try again later.",
          );
        cursor = page.hasMore ? page.cursor : undefined;
        if (cursor && seen.has(cursor))
          throw new ProviderError(
            "Granola repeated a page cursor. Try again later.",
          );
        if (cursor) seen.add(cursor);
        await pause(granolaPauseMs);
      } while (cursor && summaries.length < granolaNoteLimit);
      if (cursor)
        throw new ProviderError(
          "Too many notes for one sync. Choose a narrower Granola source.",
        );
      const records: GranolaSync["records"] = [];
      for (const summary of summaries.slice(0, granolaNoteLimit)) {
        if (!summary.id || summary.deleted_at) continue;
        await pause(granolaPauseMs);
        const url = new URL(
          `${granolaBase}/v1/notes/${encodeURIComponent(summary.id)}`,
        );
        // Summaries are sufficient for review. Never fetch private notes or transcripts by default.
        const note = (await call(
          fetchImpl,
          url,
          headers,
          label,
        )) as GranolaNote;
        const content = (
          note.summary_text?.trim() ||
          note.summary_markdown?.trim() ||
          note.summary?.trim() ||
          ""
        ).slice(0, noteCharacters);
        if (!content) continue;
        const stamp =
          note.created_at ??
          summary.created_at ??
          note.updated_at ??
          summary.updated_at;
        if (
          !stamp ||
          !/^\d{4}-\d{2}-\d{2}T/.test(stamp) ||
          !Number.isFinite(Date.parse(stamp))
        )
          throw new ProviderError(
            "Granola did not return a valid meeting date. No records were changed.",
          );
        records.push({
          provider: "granola",
          kind: "note",
          id: summary.id,
          version: note.updated_at ?? stamp,
          date: stamp.slice(0, 10),
          title: note.title?.trim() || "Untitled meeting",
          hours: 0,
          context: note.owner?.name?.trim() || note.owner?.email || "",
          content,
          url:
            note.web_url && /^https?:\/\//.test(note.web_url)
              ? note.web_url
              : "",
        });
      }
      return { accountName: "Granola workspace", records };
    },
  };
}
