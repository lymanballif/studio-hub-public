// Read-only comparison of a Toggl Detailed CSV and Helm Detailed export; never opens a database.
// node --import tsx scripts/compare-toggl-time.mjs TOGGL.csv HELM.csv [ZONE] [MAPPINGS.json]
import { readFile } from "node:fs/promises";
import {
  parseTogglCSV,
  csvRows,
  togglProjectKey,
} from "../shared/toggl-import.ts";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.ts";
import { INTERNAL_WORK_LABEL } from "../shared/time-reports.ts";
const [togglPath, helmPath, timezone = "America/Denver", mappingPath] =
  process.argv.slice(2);
if (!togglPath || !helmPath)
  throw new Error(
    "Usage: node --import tsx scripts/compare-toggl-time.mjs TOGGL.csv HELM.csv [ZONE] [MAPPINGS.json]",
  );
const mappings = mappingPath
  ? JSON.parse(await readFile(mappingPath, "utf8"))
  : { people: {}, projects: {} };
const toggl = parseTogglCSV(await readFile(togglPath, "utf8")),
  csv = csvRows((await readFile(helmPath, "utf8")).replace(/^\uFEFF/, "")),
  header = csv.shift();
for (const key of ["Date", "Person", "Project", "Billable", "h:mm:ss"])
  if (!header?.includes(key))
    throw new Error("Use the Helm Detailed report export. Missing " + key);
// Time with no project. Exports made before the rename call it "Studio / internal"; both names are the same group.
const projectName = (name) =>
  !name || name === "Studio / internal" ? INTERNAL_WORK_LABEL : name;
const source = new Map(),
  saved = new Map(),
  skipped = [];
const add = (map, person, project, date, billable, seconds) => {
  const key = JSON.stringify([person, project, date, billable]);
  map.set(key, (map.get(key) ?? 0) + seconds);
};
for (const row of toggl) {
  if (!(row.durationSeconds > 0 && row.durationSeconds <= 86400)) {
    skipped.push({
      description: row.description,
      reason: "zero-length or over 24h",
    });
    continue;
  }
  const start = localTimeInstant(
    row.start.slice(0, 10),
    row.start.slice(11),
    timezone,
  );
  if (!start) {
    skipped.push({ description: row.description, reason: "invalid clock" });
    continue;
  }
  let cursor = Date.parse(start),
    stop = cursor + row.durationSeconds * 1000;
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
    add(
      source,
      mappings.people?.[row.email] ?? row.user,
      projectName(
        Object.hasOwn(mappings.projects ?? {}, togglProjectKey(row))
          ? mappings.projects[togglProjectKey(row)]
          : row.project,
      ),
      date,
      row.billable,
      (end - cursor) / 1000,
    );
    cursor = end;
  }
}
for (const row of csv) {
  if (!row.some(Boolean)) continue;
  const get = (key) => row[header.indexOf(key)] ?? "",
    clock = get("h:mm:ss").split(":").map(Number);
  const seconds =
    clock.length >= 2 ? clock[0] * 3600 + clock[1] * 60 + (clock[2] ?? 0) : 0;
  add(
    saved,
    get("Person"),
    projectName(get("Project")),
    get("Date"),
    get("Billable") === "Yes",
    seconds,
  );
}
const differences = [...new Set([...source.keys(), ...saved.keys()])]
  .map((key) => ({
    group: JSON.parse(key),
    togglSeconds: source.get(key) ?? 0,
    helmSeconds: saved.get(key) ?? 0,
    differenceSeconds: (saved.get(key) ?? 0) - (source.get(key) ?? 0),
  }))
  .filter((row) => Math.abs(row.differenceSeconds) > 0.5);
console.log(
  JSON.stringify(
    {
      timezone,
      matched: !differences.length,
      sourceSeconds: [...source.values()].reduce((n, x) => n + x, 0),
      helmSeconds: [...saved.values()].reduce((n, x) => n + x, 0),
      differences,
      skipped,
    },
    null,
    2,
  ),
);
if (differences.length) process.exitCode = 1;
