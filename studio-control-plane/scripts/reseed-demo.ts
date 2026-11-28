// Regenerates the sample workspace from the current seed, in place, with a timestamped backup.
// The sample database is disposable demo data; your private studio (data/studio.sqlite) is never touched.
// Usage:  RADISH_RESEED_CONFIRM=yes npm run data:reseed-demo
import { createApp } from "../server/app.ts";
import { rename, copyFile, mkdir, access } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve } from "node:path";

const confirm = process.env.RADISH_RESEED_CONFIRM;
if (confirm !== "yes") {
  console.error("Refusing to run without RADISH_RESEED_CONFIRM=yes.");
  console.error(
    "This replaces the sample workspace (data/radish.sqlite) with a fresh seed; the old file is kept as a backup.",
  );
  process.exit(1);
}
const dbPath = resolve(process.env.RADISH_DB_PATH ?? "data/radish.sqlite");
const backup = `${dbPath}.pre-reseed-${new Date().toISOString().replace(/[:.]/g, "-")}`;
const exists = await access(dbPath, constants.F_OK).then(
  () => true,
  () => false,
);
if (exists) await copyFile(dbPath, backup);
for (const suffix of ["-wal", "-shm"]) {
  try {
    await copyFile(dbPath + suffix, backup + suffix);
  } catch {
    /* no journal to keep */
  }
}
await mkdir(resolve("."), { recursive: true });

const freshPath = `${dbPath}.reseed-tmp`;
const workspace = createApp({
  demo: true,
  dbPath: freshPath,
  integrationSchedule: false,
  notificationSchedule: false,
  agentRunSchedule: false,
  crmAutoEnrichmentSchedule: false,
  crmCaptureSchedule: false,
  crmGrowthSchedule: false,
  integrationEnv: {},
  assistantEnv: {},
  timeIntelligenceEnv: {},
  weatherEnv: {},
  briefingEnv: {},
});
await workspace.ready;
const state = await workspace.read();
const published = (state.operationalReviews ?? []).length;
workspace.beginShutdown();
await workspace.close?.();
for (const suffix of ["-wal", "-shm"]) {
  try {
    (await access(freshPath + suffix, constants.F_OK).then(
      () => true,
      () => false,
    )) && (await rename(freshPath + suffix, dbPath + suffix));
  } catch {
    /* nothing to move */
  }
}
await rename(freshPath, dbPath);
console.log(
  `Sample workspace reseeded: ${state.people.length} people, ${published} published operational labels (Partner names, clients, and titles are now visible to every teammate).`,
);
console.log(
  exists
    ? `Previous sample database kept at ${backup}`
    : "No previous sample database existed.",
);
