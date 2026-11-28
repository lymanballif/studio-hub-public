// Toggl migration rehearsal. It runs the real import pipeline against a COPY of a
// Helm backup and reconciles the result against the Toggl Detailed CSV. It never
// opens data/studio.sqlite or data/radish.sqlite, never touches the network, and
// writes only inside --out.
//
//   npm run data:backup -- data/studio.sqlite ~/helm-rehearsal/backup.sqlite
//   node --import tsx scripts/toggl-migration-rehearsal.ts \
//     --backup ~/helm-rehearsal/backup.sqlite --as you@studio.com \
//     --csv toggl-2024-q1.csv --csv toggl-2024-q2.csv [--mappings mappings.json] [--historical] [--timezone Zone] [--out DIR]
//
// mappings.json (optional) uses the importer's own format; see the guide for an example.
// --timezone is the exporting Toggl user's profile timezone (CSV times are written in it);
// it defaults to the studio timezone.
// Exit code 0 when every chunk imported, the result validates, the POSTED rows match Toggl
// exactly per person/project/day/billable, and a re-import adds nothing. Rows that were
// skipped or held for review are not part of that check: the result reads "PASS" only when
// there are none, and "PASS FOR POSTED ROWS" otherwise. Billed amounts are compared and
// reported but never fail the run, because Helm recomputes value from its own rates.
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { applyAction, splitTimer } from "../server/domain.js";
import {
  previewTimeImport,
  rememberTimeImportPreview,
  finalizeTimeImportChunk,
} from "../server/time-import.js";
import { migrateStudioState } from "../server/studio-data.js";
import { parseTogglCSV, type TogglMappings } from "../shared/toggl-import.js";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.js";
import { entryAmountCents } from "../shared/time-reports.js";
import type { StudioState, TimeEntry } from "../shared/types.js";

type Options = {
  backup: string;
  csv: string[];
  as: string;
  mappings?: string;
  historical: boolean;
  out: string;
  timezone?: string;
};
export type RehearsalReport = {
  ok: boolean /** No source rows were skipped or held. `ok` alone covers only the rows that posted. */;
  complete: boolean;
  out: string;
  copy: string;
  actor: string;
  studioTimezone: string;
  sourceTimezone: string;
  /** Billed value per currency, in cents: Toggl's Amount column for posted rows against Helm's rate snapshots. */ amounts: Record<
    string,
    { toggl: number; helm: number }
  >;
  files: {
    file: string;
    rows: number;
    counts: Record<string, number>;
    reasons: Record<string, number>;
    chunks: number;
    previewMs: number;
    commitMs: number;
    imported: number;
  }[];
  validation: { ok: boolean; error?: string; ms: number };
  reconciliation: {
    matched: boolean;
    sourceSeconds: number;
    helmSeconds: number;
    differences: {
      group: [string, string, string, boolean];
      togglSeconds: number;
      helmSeconds: number;
      differenceSeconds: number;
    }[];
    byPersonMonth: Record<string, { toggl: number; helm: number }>;
  };
  reimport: { ready: number; counts: Record<string, number> };
  workspace: {
    entriesBefore: number;
    entriesAfter: number;
    bytesBefore: number;
    bytesAfter: number;
  };
  unresolved: {
    file: string;
    status: string;
    reason: string;
    description: string;
    start: string;
    durationSeconds: number | null;
  }[];
  unresolvedSeconds: number;
};

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function refuseLiveDatabase(path: string) {
  const real = realpathSync(path);
  const backupStat = statSync(real);
  const protectedDatabases = [
    resolve(repoRoot, "data/studio.sqlite"),
    resolve(repoRoot, "data/radish.sqlite"),
    ...(process.env.RADISH_DB_PATH
      ? [resolve(process.env.RADISH_DB_PATH)]
      : []),
  ];
  for (const live of protectedDatabases)
    if (existsSync(live)) {
      const liveReal = realpathSync(live),
        liveStat = statSync(liveReal);
      if (
        liveReal === real ||
        (liveStat.dev === backupStat.dev && liveStat.ino === backupStat.ino)
      )
        throw new Error(
          `Refusing to open the live database ${path}. Make a backup first (npm run data:backup) and pass the backup.`,
        );
    }
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    backup: "",
    csv: [],
    as: "",
    historical: false,
    out: join(tmpdir(), `helm-toggl-rehearsal-${Date.now()}`),
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i],
      value = () => {
        const next = argv[++i];
        if (!next) throw new Error(`${flag} needs a value`);
        return next;
      };
    if (flag === "--backup") options.backup = value();
    else if (flag === "--csv") options.csv.push(value());
    else if (flag === "--as") options.as = value();
    else if (flag === "--mappings") options.mappings = value();
    else if (flag === "--out") options.out = value();
    else if (flag === "--historical") options.historical = true;
    else if (flag === "--timezone") options.timezone = value();
    else throw new Error(`Unknown option ${flag}`);
  }
  if (!options.backup || !options.csv.length || !options.as)
    throw new Error(
      "Usage: --backup <backup.sqlite> --as <email or person id> --csv <toggl.csv> [--csv ...] [--mappings m.json] [--historical] [--timezone Zone] [--out dir]",
    );
  return options;
}

const seconds = (entry: Pick<TimeEntry, "hours">) =>
  Math.round(entry.hours * 3600);

export function rehearse(options: Options, now = new Date()): RehearsalReport {
  refuseLiveDatabase(options.backup);
  mkdirSync(options.out, { recursive: true });
  const copy = join(options.out, "rehearsal.sqlite");
  for (const name of ["rehearsal.sqlite", "report.json", "report.md"]) {
    const path = join(options.out, name);
    if (existsSync(path))
      throw new Error(`${path} already exists. Choose a new --out directory.`);
  }
  copyFileSync(options.backup, copy, constants.COPYFILE_EXCL);
  const db = new DatabaseSync(copy);
  try {
    const row = db
      .prepare("SELECT revision,body FROM workspace WHERE id=1")
      .get() as { revision: number; body: string } | undefined;
    if (!row) throw new Error("The backup has no workspace.");
    let state: StudioState = migrateStudioState(JSON.parse(row.body));
    const actor = state.people.find(
      (person) =>
        person.active !== false &&
        (person.id === options.as ||
          (person.email ?? "").toLowerCase() === options.as.toLowerCase()),
    );
    if (!actor) throw new Error(`No active person matches ${options.as}.`);
    if (
      actor.type === "Contractor" ||
      !["Partner", "Operations"].includes(actor.role)
    )
      throw new Error(
        "Rehearse as a Partner or Operations person, as the real import requires.",
      );
    const mappings = options.mappings
      ? (JSON.parse(readFileSync(options.mappings, "utf8")) as TogglMappings)
      : undefined;
    const entriesBefore = state.timeEntries.length,
      bytesBefore = Buffer.byteLength(row.body),
      existingIds = new Set(state.timeEntries.map((entry) => entry.id));
    const report: RehearsalReport = {
      ok: false,
      complete: false,
      amounts: {},
      sourceTimezone: options.timezone ?? state.studio.timezone,
      out: options.out,
      copy,
      actor: actor.id,
      studioTimezone: state.studio.timezone,
      files: [],
      validation: { ok: false, ms: 0 },
      reconciliation: {
        matched: false,
        sourceSeconds: 0,
        helmSeconds: 0,
        differences: [],
        byPersonMonth: {},
      },
      reimport: { ready: 0, counts: {} },
      workspace: { entriesBefore, entriesAfter: 0, bytesBefore, bytesAfter: 0 },
      unresolved: [],
      unresolvedSeconds: 0,
    };
    const timezone = state.studio.timezone,
      sourceZone = options.timezone ?? timezone,
      source = new Map<string, number>();
    report.sourceTimezone = sourceZone;

    for (const file of options.csv) {
      const csv = readFileSync(file, "utf8"),
        rows = parseTogglCSV(csv);
      const input = {
        csv,
        ...(mappings ? { mappings } : {}),
        ...(options.historical ? { historical: true } : {}),
        ...(options.timezone ? { timezone: options.timezone } : {}),
      };
      let t = performance.now();
      const preview = previewTimeImport(state, actor, input, now, splitTimer);
      const previewMs = performance.now() - t;
      const reasons: Record<string, number> = {};
      const posted: {
        row: (typeof rows)[number];
        person: string;
        project: string | null;
      }[] = [];
      for (const item of preview.preview) {
        if (item.status !== "ready" || !item.personId) {
          const durationSeconds = Number.isFinite(item.row.durationSeconds)
            ? item.row.durationSeconds
            : null;
          reasons[`${item.status}: ${item.reason}`] =
            (reasons[`${item.status}: ${item.reason}`] ?? 0) + 1;
          report.unresolved.push({
            file,
            status: item.status,
            reason: item.reason,
            description: item.row.description,
            start: item.row.start,
            durationSeconds,
          });
          report.unresolvedSeconds += Math.max(0, durationSeconds ?? 0);
        } else
          posted.push({
            row: item.row,
            person: item.personId,
            project: item.projectId ?? null,
          });
      }
      // Commit exactly as the browser does: reviewed preview token, then chunks of 500.
      let token: string = rememberTimeImportPreview(state, actor, preview, now),
        chunks = 0,
        imported = 0;
      t = performance.now();
      while (token) {
        const changed = applyAction(
          state,
          actor,
          "time.import.batch",
          { previewToken: token },
          now,
        );
        state.revision++;
        finalizeTimeImportChunk(
          state,
          actor,
          now,
          changed.result as Record<string, unknown>,
        );
        migrateStudioState(state); // the same check persist() runs before every write
        chunks++;
        imported += ((changed.result as { entryIds?: string[] }).entryIds ?? [])
          .length;
        token =
          (changed.result as { nextPreviewToken?: string }).nextPreviewToken ??
          "";
      }
      report.files.push({
        file,
        rows: rows.length,
        counts: preview.counts,
        reasons,
        chunks,
        previewMs: Math.round(previewMs),
        commitMs: Math.round(performance.now() - t),
        imported,
      });

      // Source totals recomputed from each accepted CSV row's own start and duration, split by
      // local day independently of the importer. Held or skipped rows are reported, not counted.
      for (const { row: r, person, project } of posted) {
        if (
          r.billable &&
          project !== null &&
          r.currency &&
          r.amount.trim() &&
          Number.isFinite(Number(r.amount))
        ) {
          const bucket = (report.amounts[r.currency] ??= { toggl: 0, helm: 0 });
          bucket.toggl += Math.round(Number(r.amount) * 100);
        }
        const start = localTimeInstant(
          r.start.slice(0, 10),
          r.start.slice(11),
          sourceZone,
        );
        if (!start) continue;
        let cursor = Date.parse(start);
        const stop = cursor + r.durationSeconds * 1000;
        while (cursor < stop) {
          const date = zonedDateTime(cursor, timezone).date;
          let end = stop;
          if (zonedDateTime(stop - 1, timezone).date !== date) {
            let low = cursor,
              high = stop;
            while (high - low > 1) {
              const mid = Math.floor((low + high) / 2);
              if (zonedDateTime(mid, timezone).date === date) low = mid;
              else high = mid;
            }
            end = high;
          }
          const key = JSON.stringify([
            person,
            project ?? "internal",
            date,
            r.billable && project !== null,
          ]);
          source.set(
            key,
            (source.get(key) ?? 0) + Math.round((end - cursor) / 1000),
          );
          cursor = end;
        }
      }
    }
    // Rows that only matched existing Helm entries (duplicates) are not new; reconcile only what this run imported.
    const helm = new Map<string, number>();
    for (const entry of state.timeEntries) {
      if (existingIds.has(entry.id) || entry.external?.provider !== "toggl")
        continue;
      const key = JSON.stringify([
        entry.personId,
        entry.projectId ?? "internal",
        entry.date,
        entry.billable && entry.projectId !== null,
      ]);
      helm.set(key, (helm.get(key) ?? 0) + seconds(entry));
      const cents = entryAmountCents(entry);
      if (cents != null) {
        const bucket = (report.amounts[entry.billCurrency!] ??= {
          toggl: 0,
          helm: 0,
        });
        bucket.helm += cents;
      }
    }
    // Held intervals were already listed from the preview (status 'review'); posting them needs a reviewer in the app.
    const keys = new Set([...source.keys(), ...helm.keys()]);
    for (const key of keys) {
      const group = JSON.parse(key) as [string, string, string, boolean],
        togglSeconds = source.get(key) ?? 0,
        helmSeconds = helm.get(key) ?? 0;
      const month = `${group[0]} ${group[2].slice(0, 7)}`;
      const bucket = (report.reconciliation.byPersonMonth[month] ??= {
        toggl: 0,
        helm: 0,
      });
      bucket.toggl += togglSeconds;
      bucket.helm += helmSeconds;
      if (helmSeconds !== togglSeconds)
        report.reconciliation.differences.push({
          group,
          togglSeconds,
          helmSeconds,
          differenceSeconds: helmSeconds - togglSeconds,
        });
    }
    report.reconciliation.sourceSeconds = [...source.values()].reduce(
      (n, x) => n + x,
      0,
    );
    report.reconciliation.helmSeconds = [...helm.values()].reduce(
      (n, x) => n + x,
      0,
    );
    // Pending (held) rows are in the source total but not posted; they explain differences rather than hide them.
    report.reconciliation.matched =
      report.reconciliation.differences.length === 0;

    const t = performance.now();
    try {
      state = migrateStudioState(state);
      report.validation = { ok: true, ms: Math.round(performance.now() - t) };
    } catch (error) {
      report.validation = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ms: Math.round(performance.now() - t),
      };
    }

    // Re-importing the same files must add nothing (source identity dedupe).
    for (const file of options.csv) {
      const again = previewTimeImport(
        state,
        actor,
        {
          csv: readFileSync(file, "utf8"),
          ...(mappings ? { mappings } : {}),
          ...(options.historical ? { historical: true } : {}),
        },
        now,
        splitTimer,
      );
      for (const [status, count] of Object.entries(again.counts))
        report.reimport.counts[status] =
          (report.reimport.counts[status] ?? 0) + count;
      report.reimport.ready += again.preview.filter(
        (item) => item.status === "ready",
      ).length;
    }

    // Save the rehearsed workspace into the copy only, so it can be opened read-only for a look around.
    const body = JSON.stringify(state);
    db.prepare("UPDATE workspace SET revision=?,body=? WHERE id=1").run(
      state.revision,
      body,
    );
    report.workspace.entriesAfter = state.timeEntries.length;
    report.workspace.bytesAfter = Buffer.byteLength(body);
    report.ok =
      report.validation.ok &&
      report.reconciliation.matched &&
      report.reimport.ready === 0;
    report.complete = report.unresolved.length === 0;
    writeFileSync(
      join(options.out, "report.json"),
      JSON.stringify(report, null, 2),
      { flag: "wx" },
    );
    writeFileSync(join(options.out, "report.md"), summary(report), {
      flag: "wx",
    });
    return report;
  } finally {
    db.close();
  }
}

function summary(r: RehearsalReport) {
  const h = (s: number) => `${(s / 3600).toFixed(2)}h`;
  const cell = (value: string) =>
    value.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
  return [
    `# Toggl migration rehearsal`,
    "",
    `Result: **${!r.ok ? "NEEDS ATTENTION" : r.complete ? "PASS" : `PASS FOR POSTED ROWS — ${r.unresolved.length} source rows were not posted`}**`,
    "",
    `CSV times read in ${r.sourceTimezone}; days split in the studio timezone ${r.studioTimezone}.`,
    "",
    `Copy: \`${r.copy}\` (the live database was not opened)`,
    "",
    "| File | Rows | Imported entries | Chunks | Preview | Commit | Statuses |",
    "|---|---|---|---|---|---|---|",
    ...r.files.map(
      (f) =>
        `| ${cell(f.file)} | ${f.rows} | ${f.imported} | ${f.chunks} | ${f.previewMs} ms | ${f.commitMs} ms | ${Object.entries(
          f.counts,
        )
          .map(([k, v]) => `${k} ${v}`)
          .join(", ")} |`,
    ),
    "",
    `- Validation: ${r.validation.ok ? "passed" : `FAILED: ${r.validation.error}`} (${r.validation.ms} ms)`,
    `- Totals: Toggl ${h(r.reconciliation.sourceSeconds)}, Helm ${h(r.reconciliation.helmSeconds)}; ${r.reconciliation.differences.length} differing person/project/day groups`,
    `- Re-import of the same files would add ${r.reimport.ready} rows (must be 0)`,
    ...Object.entries(r.amounts).map(
      ([currency, a]) =>
        `- Billed ${currency}: Toggl ${(a.toggl / 100).toFixed(2)}, Helm ${(a.helm / 100).toFixed(2)}${a.toggl === a.helm ? "" : " — DIFFERENT: check Helm bill rates before invoicing from imported time"}`,
    ),
    `- Workspace: ${r.workspace.entriesBefore} → ${r.workspace.entriesAfter} entries, ${(r.workspace.bytesBefore / 1e6).toFixed(1)} → ${(r.workspace.bytesAfter / 1e6).toFixed(1)} MB`,
    `- Rows not posted: ${r.unresolved.length}, ${h(r.unresolvedSeconds)} where duration is known (resolve held rows in the app or fix mappings and rerun)`,
    "",
    "## Person and month totals",
    "",
    "| Person · month | Toggl | Helm |",
    "|---|---|---|",
    ...Object.entries(r.reconciliation.byPersonMonth)
      .sort()
      .map(([k, v]) => `| ${cell(k)} | ${h(v.toggl)} | ${h(v.helm)} |`),
    "",
    "## Rows not posted",
    "",
    "| File | Status | Reason | Description | Start | Duration |",
    "|---|---|---|---|---|---|",
    ...r.unresolved.map(
      (row) =>
        `| ${cell(row.file)} | ${cell(row.status)} | ${cell(row.reason)} | ${cell(row.description)} | ${cell(row.start)} | ${row.durationSeconds === null ? "Unknown" : `${h(row.durationSeconds)} (${row.durationSeconds} seconds)`} |`,
    ),
    "",
  ].join("\n");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
) {
  try {
    const report = rehearse(parseArgs(process.argv.slice(2)));
    console.log(summary(report));
    console.log(`\nFull report: ${join(report.out, "report.json")}`);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  }
}
