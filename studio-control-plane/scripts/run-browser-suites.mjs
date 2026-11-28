#!/usr/bin/env node
// Runs the browser suites listed in tests/browser-suites.txt against the built app in dist/.
// Usage: node scripts/run-browser-suites.mjs [--shard 1/4] [--jobs 2] [suite ...]
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  if (index < 0) return null;
  const [value] = args.splice(index, 2).slice(1);
  return value;
};
const shard = option("--shard");
const jobsArg = option("--jobs");
const jobs = jobsArg === null ? 2 : Number(jobsArg);
if (!Number.isSafeInteger(jobs) || jobs < 1)
  throw new Error("--jobs requires a positive integer");
const timeoutMs = Number(option("--timeout") ?? 360000);
const logs = option("--logs") ?? "test-results/browser-suites";
const listed = (await readFile("tests/browser-suites.txt", "utf8"))
  .split("\n")
  .map((line) => line.replace(/#.*/, "").trim())
  .filter(Boolean);
let suites = args.length ? args : listed;
if (shard) {
  const [index, count] = shard.split("/").map(Number);
  if (
    !/^\d+\/\d+$/.test(shard) ||
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index < 1 ||
    index > count
  )
    throw new Error(`Invalid shard ${shard}`);
  suites = suites.filter((_, position) => position % count === index - 1);
}
if (!suites.length) throw new Error("No browser suites selected");
await mkdir(logs, { recursive: true });

function run(suite) {
  return new Promise((resolve) => {
    const started = Date.now(),
      output = [];
    // Suites read the built app from one of these, with older defaults pointing at scratch builds.
    const env = {
      ...process.env,
      FORCE_COLOR: "0",
      HELM_BROWSER_STATIC_DIR: process.env.HELM_BROWSER_STATIC_DIR ?? "dist",
      HELM_PREVIEW_STATIC_DIR: process.env.HELM_PREVIEW_STATIC_DIR ?? "dist",
    };
    const child = spawn(
      process.execPath,
      ["--import", "tsx", `tests/${suite}.mjs`],
      { env },
    );
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    const timer = setTimeout(() => {
      output.push(Buffer.from(`\nTimed out after ${timeoutMs / 1000}s\n`));
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("close", async (code) => {
      clearTimeout(timer);
      const text = Buffer.concat(output).toString();
      await writeFile(join(logs, `${suite}.log`), text);
      resolve({
        suite,
        ok: code === 0,
        seconds: Math.round((Date.now() - started) / 1000),
        text,
      });
    });
  });
}

const queue = [...suites],
  results = [];
await Promise.all(
  Array.from({ length: Math.min(jobs, suites.length) }, async () => {
    for (let suite = queue.shift(); suite; suite = queue.shift()) {
      const result = await run(suite);
      results.push(result);
      console.log(
        `${result.ok ? "PASS" : "FAIL"} ${suite} (${result.seconds}s)`,
      );
    }
  }),
);
const failed = results.filter((result) => !result.ok);
for (const result of failed) {
  const lines = result.text
    .split("\n")
    .filter((line) => line.trim() && !/^\s+at /.test(line));
  console.log(`\n── ${result.suite} ──\n${lines.slice(-25).join("\n")}`);
}
console.log(
  `\n${results.length - failed.length} of ${results.length} browser suites passed.`,
);
process.exit(failed.length ? 1 : 0);
