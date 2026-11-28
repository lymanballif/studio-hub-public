import type { TogglRow } from "../shared/toggl-import.js";
export interface TogglCursor {
  from: string;
  next?: number;
}
export interface TogglFetchResult {
  rows: TogglRow[];
  partial: boolean;
  message?: string;
  cursor?: TogglCursor;
}
const money = (row: Record<string, any>, regular: string, cents: string) =>
  row[regular] != null
    ? String(row[regular])
    : row[cents] != null
      ? String(Number(row[cents]) / 100)
      : "";
/** Detailed Reports v3, unrounded and workspace-wide. Monthly ranges can resume at the last completed page. Tokens only live for this request. */
export async function fetchTogglHistoryBatch(
  token: string,
  workspaceId: number,
  from: string,
  to: string,
  fetchImpl: typeof fetch = fetch,
  pause: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
  resume?: TogglCursor,
  previous: TogglRow[] = [],
): Promise<TogglFetchResult> {
  const headers = {
      Authorization: `Basic ${Buffer.from(token + ":api_token").toString("base64")}`,
      "Content-Type": "application/json",
    },
    rows = [...previous],
    ids = new Set(rows.map((row) => row.id)),
    tags = new Map<string, string>(),
    users = new Map<string, { name: string; email: string }>();
  let requests = 0;
  async function request(url: string, init: RequestInit = {}) {
    if (requests++) await pause(1100);
    let response: Response | undefined;
    for (let retry = 0; retry < 3; retry++) {
      response = await fetchImpl(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(30000),
      });
      if (response.status !== 429) break;
      const wait = Number(response.headers.get("retry-after"));
      await response.body?.cancel();
      await pause(
        Math.min(
          60000,
          Number.isFinite(wait) && wait > 0 ? wait * 1000 : 2000 * (retry + 1),
        ),
      );
    }
    return response!;
  }
  // Lookups are optional: a report may be accessible even where a metadata permission is absent.
  for (const kind of ["tags", "users"] as const) {
    try {
      const response = await request(
        `https://api.track.toggl.com/api/v9/workspaces/${workspaceId}/${kind}`,
      );
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const data = await response.json();
      if (!Array.isArray(data)) continue;
      for (const item of data)
        if (kind === "tags") tags.set(String(item.id), String(item.name ?? ""));
        else {
          const identity = {
            name: String(
              item.fullname ??
                item.name ??
                item.user?.fullname ??
                item.user?.name ??
                "",
            ),
            email: String(item.email ?? item.user?.email ?? "").toLowerCase(),
          };
          for (const alias of [item.user_id, item.uid, item.user?.id, item.id])
            if (alias != null) users.set(String(alias), identity);
        }
    } catch {
      /* Missing metadata never discards fetched time. */
    }
  }
  let month = resume?.from ?? from,
    next = resume?.next;
  const seen = new Set<string>();
  for (let page = 0; page < 20000; page++) {
    const monthEnd = new Date(
        Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
      )
        .toISOString()
        .slice(0, 10),
      end = monthEnd < to ? monthEnd : to,
      cursor = { from: month, ...(next ? { next } : {}) };
    try {
      const response = await request(
        `https://api.track.toggl.com/reports/api/v3/workspace/${workspaceId}/search/time_entries`,
        {
          method: "POST",
          body: JSON.stringify({
            start_date: month,
            end_date: end,
            grouped: false,
            enrich_response: true,
            rounding: 0,
            rounding_minutes: 0,
            page_size: 1000,
            ...(next ? { first_row_number: next } : {}),
          }),
        },
      );
      if (!response.ok) {
        const status = response.status;
        await response.body?.cancel();
        throw new Error(
          status === 402
            ? "Toggl API quota or plan allowance reached. Resume after the quota resets, or upload its Detailed CSV."
            : status === 429
              ? "Toggl rate limit reached. Resume later or upload its Detailed CSV."
              : status === 403
                ? "Toggl denied workspace access. Use a workspace-admin token."
                : `Toggl report request failed (${status}) for ${month} through ${end}.`,
        );
      }
      const data = await response.json();
      if (!Array.isArray(data))
        throw new Error("Toggl returned an unreadable detailed report.");
      const pageRows: TogglRow[] = [];
      for (const group of data) {
        const entries = Array.isArray(group.time_entries)
          ? group.time_entries
          : [group];
        for (const entry of entries) {
          const record = { ...group, ...entry },
            start = record.start,
            end = record.stop ?? record.end,
            user = users.get(String(record.user_id ?? record.uid)),
            sourceId = entry.id ?? group.id;
          if (sourceId == null)
            throw new Error(
              "Toggl returned a time entry without its stable ID. Use Detailed CSV for this report.",
            );
          const amount = money(
              record,
              "billable_amount",
              "billable_amount_in_cents",
            ),
            rate = money(record, "hourly_rate", "hourly_rate_in_cents");
          pageRows.push({
            id: String(sourceId),
            version: String(record.at ?? "") || undefined,
            user: String(
              record.username ?? record.user_name ?? user?.name ?? "",
            ),
            email: String(
              record.user_email ??
                record.email ??
                user?.email ??
                (record.user_id != null ? "toggl-user:" + record.user_id : ""),
            ).toLowerCase(),
            client: String(record.client_name ?? ""),
            project: String(record.project_name ?? ""),
            task: String(record.task_name ?? ""),
            description: String(record.description ?? ""),
            billable: Boolean(record.billable),
            start: start ?? "",
            end: end ?? "",
            durationSeconds: Number(
              record.seconds ??
                record.duration ??
                (start && end
                  ? (Date.parse(end) - Date.parse(start)) / 1000
                  : 0),
            ),
            tags: Array.isArray(record.tag_names)
              ? record.tag_names
              : Array.isArray(record.tags)
                ? record.tags.map((t: unknown) =>
                    typeof t === "string"
                      ? t
                      : String((t as { name?: unknown })?.name ?? t),
                  )
                : Array.isArray(record.tag_ids)
                  ? record.tag_ids.map(
                      (id: unknown) =>
                        tags.get(String(id)) ?? "Toggl tag " + id,
                    )
                  : [],
            amount,
            currency: String(record.currency ?? ""),
            rate,
          });
        }
      }
      if (rows.length + pageRows.filter((r) => !ids.has(r.id)).length > 20000)
        return {
          rows,
          partial: true,
          message:
            "Too many Toggl rows. The completed pages are retained below; narrow the date range to at most 20,000 rows before fetching the remaining history.",
        };
      for (const row of pageRows)
        if (!ids.has(row.id)) {
          rows.push(row);
          ids.add(row.id);
        }
      const header = response.headers.get("x-next-row-number");
      if (header) {
        next = Number(header);
        const key = month + ":" + next;
        if (!Number.isSafeInteger(next) || next < 1 || seen.has(key))
          throw new Error("Toggl repeated its pagination cursor.");
        seen.add(key);
        continue;
      }
      if (end === to) return { rows, partial: false };
      month = new Date(Date.parse(end + "T00:00:00Z") + 86400000)
        .toISOString()
        .slice(0, 10);
      next = undefined;
    } catch (error) {
      return {
        rows,
        partial: true,
        cursor,
        message:
          (error instanceof Error ? error.message : "Toggl request failed.") +
          ` Kept ${rows.length} fetched rows. No Helm time was changed.`,
      };
    }
  }
  return {
    rows,
    partial: true,
    message: "Toggl report is too large. Narrow the date range.",
  };
}
export async function fetchTogglHistory(
  token: string,
  workspaceId: number,
  from: string,
  to: string,
  fetchImpl: typeof fetch = fetch,
  pause?: (ms: number) => Promise<void>,
): Promise<TogglRow[]> {
  const result = await fetchTogglHistoryBatch(
    token,
    workspaceId,
    from,
    to,
    fetchImpl,
    pause,
  );
  if (result.partial) throw new Error(result.message);
  return result.rows;
}
