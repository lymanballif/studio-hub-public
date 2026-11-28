import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { canAccessFinance } from "../shared/permissions.js";
import type {
  Activity,
  Person,
  StudioState,
  TimeEntry,
} from "../shared/types.js";
import type { StudioChangeOwner } from "./studio-change.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Maintains SQLite-indexed projections of growing history collections
 * (timeEntries and activities) synchronized with workspace.body so bounded
 * range and paginated queries execute in O(log N + page) without scanning
 * full history in JavaScript. */
export function createHistoryIndex(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS history_index_meta (
      id INTEGER PRIMARY KEY CHECK(id=1),
      revision INTEGER NOT NULL,
      data_version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS time_entries_index (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      project_id TEXT,
      date TEXT NOT NULL,
      hours REAL NOT NULL,
      billable INTEGER NOT NULL,
      source TEXT NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_time_entries_date_person ON time_entries_index(date DESC, person_id);
    CREATE INDEX IF NOT EXISTS idx_time_entries_project_date ON time_entries_index(project_id, date DESC);
    CREATE TABLE IF NOT EXISTS activities_index (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      actor_id TEXT NOT NULL,
      action TEXT NOT NULL,
      audience TEXT NOT NULL,
      created_at TEXT NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_activities_created ON activities_index(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activities_project_created ON activities_index(project_id, created_at DESC);
  `);

  const metaSelect = db.prepare(
    "SELECT revision, data_version FROM history_index_meta WHERE id=1",
  );
  const dataVersionSelect = db.prepare("PRAGMA data_version");
  const totalChangesSelect = db.prepare("SELECT total_changes() AS n");
  const clearTime = db.prepare("DELETE FROM time_entries_index");
  const insertTime = db.prepare(
    "INSERT INTO time_entries_index (id, person_id, project_id, date, hours, billable, source, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const clearActivities = db.prepare("DELETE FROM activities_index");
  const insertActivity = db.prepare(
    "INSERT INTO activities_index (id, project_id, actor_id, action, audience, created_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const upsertMeta = db.prepare(
    "INSERT INTO history_index_meta (id, revision, data_version) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, data_version=excluded.data_version",
  );
  let syncedTotalChanges = -1;

  function sync(state: StudioState) {
    const dataVersion = (dataVersionSelect.get() as { data_version: number })
      .data_version;
    const totalChanges = (totalChangesSelect.get() as { n: number }).n;
    const meta = metaSelect.get() as
      | { revision: number; data_version: number }
      | undefined;
    if (
      meta &&
      meta.revision === state.revision &&
      meta.data_version === dataVersion &&
      syncedTotalChanges === totalChanges
    )
      return;

    clearTime.run();
    for (const entry of state.timeEntries) {
      insertTime.run(
        entry.id,
        entry.personId,
        entry.projectId ?? null,
        entry.date,
        entry.hours,
        entry.billable ? 1 : 0,
        entry.source,
        JSON.stringify(entry),
      );
    }
    clearActivities.run();
    for (const activity of state.activities) {
      insertActivity.run(
        activity.id,
        activity.projectId ?? null,
        activity.actorId,
        activity.action,
        activity.audience,
        activity.createdAt,
        JSON.stringify(activity),
      );
    }
    upsertMeta.run(state.revision, dataVersion);
    syncedTotalChanges = (totalChangesSelect.get() as { n: number }).n;
  }

  function sanitizeTimeEntry(entry: TimeEntry, finance: boolean): TimeEntry {
    if (finance) return entry;
    const {
      costRateCents: _c,
      billRateCents: _b,
      billCurrency: _bc,
      costRateFallback: _f,
      ...safe
    } = entry;
    return safe;
  }

  function queryTimeEntries(
    state: StudioState,
    actor: Person,
    params: {
      from?: string;
      to?: string;
      personId?: string;
      projectId?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    sync(state);
    const finance = canAccessFinance(actor);
    const isContractor = actor.type === "Contractor";
    const limit = Math.min(500, Math.max(1, Math.trunc(params.limit ?? 100)));
    const offset = Math.max(0, Math.trunc(params.offset ?? 0));

    const where: string[] = [];
    const args: (string | number)[] = [];
    if (params.from && DATE_RE.test(params.from)) {
      where.push("date >= ?");
      args.push(params.from);
    }
    if (params.to && DATE_RE.test(params.to)) {
      where.push("date <= ?");
      args.push(params.to);
    }
    if (isContractor) {
      where.push("person_id = ?");
      args.push(actor.id);
    } else if (params.personId) {
      where.push("person_id = ?");
      args.push(params.personId);
    }
    if (params.projectId) {
      where.push("project_id = ?");
      args.push(params.projectId);
    }

    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(hours), 0) AS hours FROM time_entries_index ${clause}`,
      )
      .get(...args) as { count: number; hours: number };
    const rows = db
      .prepare(
        `SELECT body FROM time_entries_index ${clause} ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as { body: string }[];
    const items = rows.map((row) =>
      sanitizeTimeEntry(JSON.parse(row.body) as TimeEntry, finance),
    );
    return {
      revision: state.revision,
      items,
      totalCount: totals.count,
      totalHours: Math.round(totals.hours * 10000) / 10000,
      limit,
      offset,
      hasMore: offset + items.length < totals.count,
    };
  }

  function queryActivities(
    state: StudioState,
    actor: Person,
    params: { projectId?: string; before?: string; limit?: number },
  ) {
    sync(state);
    const finance = canAccessFinance(actor);
    const isContractor = actor.type === "Contractor";
    const limit = Math.min(200, Math.max(1, Math.trunc(params.limit ?? 50)));

    const where: string[] = [];
    const args: (string | number)[] = [];
    if (!finance) {
      where.push("audience != 'finance'");
    }
    if (isContractor) {
      const allowed = actor.projectIds;
      if (!allowed.length)
        return {
          revision: state.revision,
          items: [] as Activity[],
          hasMore: false,
        };
      where.push(`project_id IN (${allowed.map(() => "?").join(",")})`);
      args.push(...allowed);
    }
    if (params.projectId) {
      where.push("project_id = ?");
      args.push(params.projectId);
    }
    if (params.before) {
      where.push("created_at < ?");
      args.push(params.before);
    }

    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT body FROM activities_index ${clause} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as { body: string }[];
    const hasMore = rows.length > limit;
    const items = rows
      .slice(0, limit)
      .map((row) => JSON.parse(row.body) as Activity);
    return {
      revision: state.revision,
      items,
      hasMore,
      nextBefore: hasMore ? (items.at(-1)?.createdAt ?? null) : null,
    };
  }

  function mount(
    app: Express,
    readAuthorizedSnapshot: StudioChangeOwner["readAuthorizedSnapshot"],
  ) {
    app.get("/api/history/time-entries", async (req, res) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) {
        res
          .status(401)
          .json({ error: "Sign in to continue", code: "AUTH_REQUIRED" });
        return;
      }
      const q = req.query as Record<string, string | undefined>;
      const result = queryTimeEntries(state, actor, {
        from: q.from,
        to: q.to,
        personId: q.personId,
        projectId: q.projectId,
        limit: q.limit ? Number(q.limit) : undefined,
        offset: q.offset ? Number(q.offset) : undefined,
      });
      res.json(result);
    });

    app.get("/api/history/activities", async (req, res) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) {
        res
          .status(401)
          .json({ error: "Sign in to continue", code: "AUTH_REQUIRED" });
        return;
      }
      const q = req.query as Record<string, string | undefined>;
      const result = queryActivities(state, actor, {
        projectId: q.projectId,
        before: q.before,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      res.json(result);
    });
  }

  return { sync, queryTimeEntries, queryActivities, mount };
}
