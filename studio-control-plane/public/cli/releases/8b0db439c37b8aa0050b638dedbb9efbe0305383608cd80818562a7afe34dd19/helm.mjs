#!/usr/bin/env node
// Helm CLI: dependency-free, downloadable as one file. Node.js 22 or newer.
import { constants as F } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse as parsePath, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const CLI_VERSION = "1.0.0";
const API_VERSION = 1;
const DEFAULT_URL = "http://127.0.0.1:4181";
const COLLECTIONS = [
  "timeOff",
  "interactions",
  "confirmedEngagements",
  "operationalReviews",
  "agreements",
  "workCoverage",
  "billingObligations",
  "invoiceCoverage",
  "servicePeriods",
  "effortAllocations",
  "pendingTimeIntervals",
  "contacts",
  "mixtapeContributors",
  "mixtapeReleases",
  "governmentBids",
  "proposals",
  "people",
  "organizations",
  "opportunities",
  "projects",
  "deliverables",
  "assignments",
  "reviews",
  "sources",
  "timeEntries",
  "timers",
  "weekReviews",
  "changes",
  "offers",
  "invoices",
  "invoicePayments",
  "events",
  "activities",
];
const PROJECT_COLLECTIONS = [
  "projects",
  "deliverables",
  "assignments",
  "reviews",
  "sources",
  "timeEntries",
  "timers",
  "changes",
  "invoices",
  "invoicePayments",
  "events",
  "activities",
];
const STATUSES = ["To do", "In progress", "In review", "Done"];
const secrets = new Set();
const HELP = `Helm CLI — Node.js 22+, JSON output, private studio access

Usage: node helm.mjs COMMAND [OPTIONS]
  login --pair --name NAME [--scope read|write] [--expires-in-days 7|30|90]
                              Show an approval code; exchange and store secrets privately.
  check [--expected-revision N] Verify write validation without changing studio records.
  login [--token-file PATH]    Verify and store a token; hidden paste on a terminal,
                              otherwise read stdin. Never put a token in argv.
  logout                      Delete the locally stored token (does not revoke it).
  status | whoami              Show current identity and token scope.
  resolve TEXT                Resolve a permitted name, reference or filename without AI.
  state                       Read the permitted workspace.
  export                      Read the permitted workspace export.
  list COLLECTION             List records; --project ID, --status VALUE, --search TEXT.
  get COLLECTION ID           Read one permitted record.
  work board [--project ID]    Ordered assignments in four status columns.
  schema [ACTION]             Discover action payloads; server validation is authoritative.
  action NAME --input FILE|- --expected-revision N --idempotency-key KEY
                              Send one explicit write; never automatically retry.
  action NAME --input FILE|- --expected-revision N --dry-run
                              Validate without saving; retry key is optional.
  inline threads [--project ID] [--limit N]
                              List permitted Inline threads by recent activity.
  inline read CHAT_ID_OR_THREAD_NUMBER [--limit N]
                              Read one thread, its messages and any older-page flag.
  inline send CHAT_ID_OR_THREAD_NUMBER --text "..." --idempotency-key KEY
                              Post a message; also --reply-to MSG_ID, --blocks-file FILE.

Global: --version, --url ORIGIN (default ${DEFAULT_URL}), --timeout-ms N (default 15000), --help
Collections: ${COLLECTIONS.join(", ")}
Project filtering: ${PROJECT_COLLECTIONS.join(", ")}

Examples:
  node helm.mjs login
  node helm.mjs login --token-file /private/path/helm-token
  node helm.mjs whoami
  node helm.mjs list assignments --project PROJECT_ID --status "In progress"
  node helm.mjs work board --project PROJECT_ID
  node helm.mjs schema assignment.update
  node helm.mjs action assignment.update --input task.json --expected-revision 12 --dry-run
  node helm.mjs action assignment.update --input task.json --expected-revision 12 --idempotency-key task-edit-001
  node helm.mjs inline threads --project PROJECT_ID
  node helm.mjs inline read 2 --limit 50
  node helm.mjs inline send 2 --text "Checked blockers on the Bower thread." --idempotency-key bower-blockers-001

HELM_TOKEN supplies a secret without saving it. HELM_CONFIG_DIR overrides ~/.config/helm.
Saved credentials are restricted to their saved origin; URLs must be HTTPS, or HTTP
on localhost/127.0.0.1/[::1], with no path, credentials, query or fragment.
Token scopes are read or write. Both retain the account's current project permissions.
On 409, reread and reconcile before an explicit retry. Reuse the original key only
for the identical intended action. Read-only tokens cannot write, including dry-runs.
Exit codes: 0 success, 1 internal, 2 usage/input, 3 authentication, 4 permission,
5 not found, 6 conflict, 7 rate limit, 8 network/timeout/redirect, 9 API/protocol,
10 private configuration/file safety. Ctrl-C during hidden paste exits 130.
`;

class Failure extends Error {
  constructor(exit, code, message, status, recovery) {
    super(message);
    this.exit = exit;
    this.code = code;
    this.status = status;
    this.recovery = recovery;
  }
}
const fail = (exit, code, message, status, recovery) => {
  throw new Failure(exit, code, message, status, recovery);
};
function redact(value) {
  let text = JSON.stringify(value, (key, item) =>
    /^(deviceCode|device_code|token|access[_-]?token|refresh[_-]?token|authorization|password|secret)$/i.test(
      key,
    )
      ? "[REDACTED]"
      : item,
  );
  for (const secret of secrets)
    if (secret)
      for (const variant of [secret, encodeURIComponent(secret)])
        text = text.split(variant).join("[REDACTED]");
  return text.replace(/helm_[A-Za-z0-9_-]{43}/g, "[REDACTED]");
}
const output = (value) => process.stdout.write(redact(value) + "\n");
function origin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(2, "URL", "Use one valid HTTPS origin.");
  }
  if (
    !/^https?:\/\//i.test(value) ||
    /[?#]/.test(value) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    fail(
      2,
      "URL",
      "URL must be an HTTPS origin, or loopback HTTP, without credentials, path, query or fragment.",
    );
  // Reject URL parser tricks that reinterpret backslashes, dot paths or numeric IPs.
  const authority = value.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  if (
    authority.includes("/") ||
    authority.includes("\\") ||
    /\s/.test(value) ||
    (url.protocol === "http:" &&
      !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority))
  )
    fail(2, "URL", "Use a literal canonical origin.");
  return url.origin;
}
function argumentsFor(argv) {
  const flags = {},
    words = [];
  const booleans = new Set(["help", "dry-run", "pair", "version"]);
  const known = new Set([
    "name",
    "scope",
    "expires-in-days",
    "url",
    "timeout-ms",
    "token-file",
    "project",
    "status",
    "search",
    "input",
    "expected-revision",
    "idempotency-key",
    "limit",
    "text",
    "reply-to",
    "blocks-file",
    ...booleans,
  ]);
  for (let index = 0; index < argv.length; index++) {
    const item = argv[index];
    if (!item.startsWith("-") || item === "-") {
      words.push(item);
      continue;
    }
    if (!item.startsWith("--") || item.includes("="))
      fail(2, "USAGE", "Use named flags with separate values. See --help.");
    const key = item.slice(2);
    if (!known.has(key) || key in flags)
      fail(2, "USAGE", "Unknown or repeated flag. See --help.");
    if (booleans.has(key)) flags[key] = true;
    else {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        fail(2, "USAGE", "A flag is missing its value.");
      flags[key] = value;
    }
  }
  if (flags.version) {
    if (words.length || Object.keys(flags).length !== 1)
      fail(2, "USAGE", "Use --version alone.");
    return { version: true };
  }
  if (flags.help || !words.length) return { help: true };
  const [command, ...args] = words;
  const specs = {
    login: [0, ["token-file", "pair", "name", "scope", "expires-in-days"]],
    check: [0, ["expected-revision"]],
    logout: [0, []],
    status: [0, []],
    whoami: [0, []],
    state: [0, []],
    resolve: [1, []],
    export: [0, []],
    list: [1, ["project", "status", "search"]],
    get: [2, []],
    work: [1, ["project"]],
    schema: [-1, []],
    action: [1, ["input", "expected-revision", "idempotency-key", "dry-run"]],
    inline: [
      [1, 3],
      [
        "project",
        "limit",
        "text",
        "reply-to",
        "blocks-file",
        "idempotency-key",
      ],
    ],
  };
  const spec = specs[command];
  const arity =
    spec &&
    (Array.isArray(spec[0])
      ? args.length >= spec[0][0] && args.length <= spec[0][1]
      : spec[0] < 0
        ? args.length <= 1
        : args.length === spec[0]);
  if (!spec || !arity)
    fail(2, "USAGE", "Unknown command or incorrect arguments. See --help.");
  const allowed = new Set(["url", "timeout-ms", ...spec[1]]);
  for (const key of Object.keys(flags))
    if (!allowed.has(key))
      fail(2, "USAGE", "That flag is not available for this command.");
  if (["list", "get"].includes(command) && !COLLECTIONS.includes(args[0]))
    fail(2, "COLLECTION", "Unknown collection. See --help.");
  if (command === "work" && args[0] !== "board")
    fail(2, "USAGE", "Use work board.");
  if (
    command === "list" &&
    flags.project &&
    !PROJECT_COLLECTIONS.includes(args[0])
  )
    fail(
      2,
      "USAGE",
      "This collection has no direct project filter. See --help.",
    );
  if (
    ["action", "schema"].includes(command) &&
    args[0] &&
    !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(args[0])
  )
    fail(2, "ACTION", "Use a domain action name such as assignment.update.");
  if (command === "login") {
    if (flags.pair) {
      if (
        flags["token-file"] ||
        !flags.name ||
        flags.name.trim().length < 3 ||
        flags.name.length > 100
      )
        fail(
          2,
          "USAGE",
          "Pairing requires --name (3–100 characters) and cannot use --token-file.",
        );
      if (
        (flags.scope && !["read", "write"].includes(flags.scope)) ||
        (flags["expires-in-days"] &&
          !["7", "30", "90"].includes(flags["expires-in-days"]))
      )
        fail(
          2,
          "USAGE",
          "Choose scope read or write and expiry 7, 30, or 90 days.",
        );
    } else if (flags.name || flags.scope || flags["expires-in-days"])
      fail(2, "USAGE", "Name, scope and expiry flags require --pair.");
  }
  if (
    command === "check" &&
    flags["expected-revision"] !== undefined &&
    (!/^[1-9]\d*$/.test(flags["expected-revision"]) ||
      !Number.isSafeInteger(Number(flags["expected-revision"])))
  )
    fail(2, "USAGE", "Use a positive --expected-revision.");
  if (command === "action") {
    if (
      !flags.input ||
      !/^[1-9]\d*$/.test(flags["expected-revision"] ?? "") ||
      !Number.isSafeInteger(Number(flags["expected-revision"]))
    )
      fail(
        2,
        "USAGE",
        "Action requires --input and a positive --expected-revision.",
      );
    const key = flags["idempotency-key"];
    if (
      (!flags["dry-run"] && !key) ||
      (key && (key.length < 8 || key.length > 200))
    )
      fail(
        2,
        "USAGE",
        "A real write requires --idempotency-key with 8–200 characters.",
      );
  }
  if (command === "inline") {
    const sub = args[0];
    if (!["threads", "read", "send"].includes(sub))
      fail(
        2,
        "USAGE",
        "Use inline threads, inline read, or inline send. See --help.",
      );
    if (sub === "threads" && args.length !== 1)
      fail(2, "USAGE", "inline threads takes only --project and --limit.");
    if (sub !== "threads" && args.length !== 2)
      fail(2, "USAGE", "Provide one numeric chat id or thread number.");
    if (
      flags.limit !== undefined &&
      (!/^[1-9]\d*$/.test(flags.limit) || Number(flags.limit) > 200)
    )
      fail(2, "USAGE", "Use --limit 1–200.");
    if (
      sub === "threads" &&
      ["text", "reply-to", "blocks-file", "idempotency-key"].some(
        (key) => flags[key] !== undefined,
      )
    )
      fail(2, "USAGE", "inline threads accepts only --project and --limit.");
    if (
      sub === "read" &&
      ["project", "text", "reply-to", "blocks-file", "idempotency-key"].some(
        (key) => flags[key] !== undefined,
      )
    )
      fail(2, "USAGE", "inline read accepts only --limit.");
    if (sub === "send") {
      if (["project", "limit"].some((key) => flags[key] !== undefined))
        fail(
          2,
          "USAGE",
          "inline send accepts --text, --reply-to, --blocks-file, and --idempotency-key.",
        );
      if (!flags.text && !flags["blocks-file"])
        fail(2, "USAGE", "inline send requires --text or --blocks-file.");
      const key = flags["idempotency-key"];
      if (!key || key.length < 8 || key.length > 200)
        fail(
          2,
          "USAGE",
          "inline send requires --idempotency-key with 8–200 characters.",
        );
      if (
        flags["reply-to"] !== undefined &&
        (!/^[1-9]\d*$/.test(flags["reply-to"]) ||
          !Number.isSafeInteger(Number(flags["reply-to"])))
      )
        fail(2, "USAGE", "Use a positive --reply-to message id.");
    }
  }
  const timeout = Number(flags["timeout-ms"] ?? 15000);
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000)
    fail(2, "USAGE", "Timeout must be 100–120000 milliseconds.");
  return { command, args, flags, timeout };
}

async function noSymlinks(path) {
  const full = resolve(path),
    root = parsePath(full).root;
  let current = root;
  for (const part of full.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        fail(10, "CONFIG", "Private paths must not contain symbolic links.");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
  }
}
function privateOwner(stat, mode) {
  if (
    !process.getuid ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o777) !== mode ||
    (stat.nlink !== 1 && mode === 0o600)
  )
    fail(
      10,
      "CONFIG",
      `Private storage must belong to this user with mode ${mode.toString(8)} and no shared file links.`,
    );
}
const configDir = () =>
  resolve(process.env.HELM_CONFIG_DIR || join(homedir(), ".config", "helm"));
async function secureFile(path, limit = 16384) {
  await noSymlinks(path);
  const handle = await open(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) fail(10, "CONFIG", "Use a regular private file.");
    privateOwner(stat, 0o600);
    if (stat.size > limit) fail(10, "CONFIG", "Private file is too large.");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}
async function readConfig() {
  const dir = configDir();
  await noSymlinks(dir);
  try {
    const stat = await lstat(dir);
    if (!stat.isDirectory())
      fail(10, "CONFIG", "Configuration path must be a directory.");
    privateOwner(stat, 0o700);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let text;
  try {
    text = await secureFile(join(dir, "config.json"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    fail(10, "CONFIG", "Saved configuration is not valid JSON.");
  }
  if (
    config?.version !== 1 ||
    typeof config.url !== "string" ||
    typeof config.token !== "string"
  )
    fail(10, "CONFIG", "Saved configuration is invalid.");
  secrets.add(config.token);
  return { url: origin(config.url), token: tokenValue(config.token) };
}
async function saveConfig(url, token) {
  const dir = configDir();
  await noSymlinks(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  privateOwner(await lstat(dir), 0o700);
  const file = join(dir, "config.json");
  await noSymlinks(file);
  try {
    await secureFile(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = join(dir, `.config-${randomUUID()}`);
  let handle;
  try {
    handle = await open(
      temporary,
      F.O_WRONLY | F.O_CREAT | F.O_EXCL | F.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(JSON.stringify({ version: 1, url, token }) + "\n");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, file);
    const directory = await open(dir, F.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await handle?.close();
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
function tokenValue(input) {
  const token = input.trim();
  secrets.add(token);
  if (!/^helm_[A-Za-z0-9_-]{43}$/.test(token))
    fail(3, "TOKEN", "Use the agent token created in Helm Settings.");
  return token;
}
async function stdin(limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > limit) fail(2, "INPUT", "Input is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function hiddenToken() {
  if (!process.stdin.isTTY) return stdin(4096);
  process.stderr.write(
    "Paste your Helm agent token (hidden), then press Enter: ",
  );
  return new Promise((resolveToken, reject) => {
    let value = "";
    const previousRaw = process.stdin.isRaw;
    const finish = (error) => {
      process.stdin.setRawMode(previousRaw);
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", terminate);
      process.stderr.write("\n");
      error ? reject(error) : resolveToken(value);
    };
    const interrupt = () =>
      finish(new Failure(130, "INTERRUPTED", "Login cancelled."));
    const terminate = () =>
      finish(new Failure(143, "INTERRUPTED", "Login cancelled."));
    const onData = (chunk) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") {
          interrupt();
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " " && char <= "~") value += char;
        if (value.length > 4096) {
          finish(new Failure(3, "TOKEN", "Token is too long."));
          return;
        }
      }
    };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
  });
}
async function jsonInput(path) {
  let text;
  try {
    if (path === "-") {
      if (process.stdin.isTTY)
        fail(2, "INPUT", "Pipe JSON to stdin, or supply an input file.");
      text = await stdin(256 * 1024);
    } else {
      const handle = await open(path, F.O_RDONLY | F.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 256 * 1024)
          fail(2, "INPUT", "Use a JSON file no larger than256 KiB.");
        text = await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if (error instanceof Failure) throw error;
    fail(2, "INPUT", "Could not read the JSON input file.");
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(2, "INPUT", "Input must be valid JSON.");
  }
  if (!value || Array.isArray(value) || typeof value !== "object")
    fail(
      2,
      "INPUT",
      "Input must be a JSON object containing the action payload.",
    );
  return value;
}
async function blocksInput(path) {
  let text;
  try {
    const handle = await open(path, F.O_RDONLY | F.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 256 * 1024)
        fail(2, "INPUT", "Use an Inline blocks file no larger than 256 KiB.");
      text = await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Failure) throw error;
    fail(2, "INPUT", "Could not read the --blocks-file JSON file.");
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(2, "INPUT", "--blocks-file must contain valid JSON.");
  }
  if (Array.isArray(value)) return { blocks: value };
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.text !== "string" ||
    !Array.isArray(value.blocks)
  )
    fail(
      2,
      "INPUT",
      '--blocks-file must contain {"text","blocks"} or an array of blocks.',
    );
  return value;
}
function rpcResult(response) {
  if (
    !response ||
    !Array.isArray(response.results) ||
    response.results.length !== 1
  )
    fail(9, "RESPONSE", "The server returned an invalid Inline RPC response.");
  const entry = response.results[0];
  if (!entry || typeof entry.ok !== "boolean")
    fail(9, "RESPONSE", "The server returned an invalid Inline RPC result.");
  if (entry.ok) return entry.result;
  const mapping = {
    401: [3, "AUTHENTICATION"],
    403: [4, "PERMISSION"],
    404: [5, "NOT_FOUND"],
    409: [6, "CONFLICT"],
    429: [7, "RATE_LIMIT"],
  };
  const [exit, fallback] = mapping[entry.error?.status] ?? [9, "API"];
  const code =
    typeof entry.error?.code === "string" &&
    /^[A-Z_]{3,80}$/.test(entry.error.code)
      ? entry.error.code
      : fallback;
  fail(
    exit,
    code,
    typeof entry.error?.message === "string"
      ? entry.error.message.slice(0, 2000)
      : "The server rejected the Inline call.",
    entry.error?.status,
  );
}
async function request(url, token, path, timeout, body) {
  let response, text;
  try {
    const controller = AbortSignal.timeout(timeout);
    response = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: controller,
    });
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body ?? []) {
      length += chunk.length;
      if (length > 64 * 1024 * 1024) {
        fail(9, "RESPONSE", "Server response exceeded64 MiB.");
      }
      chunks.push(chunk);
    }
    text = Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    if (error instanceof Failure) throw error;
    fail(
      8,
      "NETWORK",
      "Request failed, timed out, or was redirected. No automatic retry was made.",
    );
  }
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    fail(
      9,
      "RESPONSE",
      "Server returned an invalid JSON response.",
      response.status,
    );
  }
  if (
    response.status === 429 &&
    path === "/api/agent/pairing/token" &&
    result?.status === "slow_down"
  )
    return result;
  if (!response.ok) {
    const mapping = {
      401: [3, "AUTHENTICATION"],
      403: [4, "PERMISSION"],
      404: [5, "NOT_FOUND"],
      409: [6, "CONFLICT"],
      429: [7, "RATE_LIMIT"],
    };
    const [exit, code] = mapping[response.status] ?? [9, "API"];
    const message =
      typeof result?.error === "string"
        ? result.error
        : typeof result?.message === "string"
          ? result.message
          : "The server rejected the request.";
    fail(
      exit,
      typeof result?.code === "string" && /^[A-Z_]{3,80}$/.test(result.code)
        ? result.code
        : code,
      message.slice(0, 2000),
      response.status,
      typeof result?.recovery === "string"
        ? result.recovery.slice(0, 1000)
        : undefined,
    );
  }
  return result;
}
function rows(state, collection) {
  const value =
    state[collection] ??
    ([
      "agreements",
      "workCoverage",
      "billingObligations",
      "invoiceCoverage",
      "servicePeriods",
      "effortAllocations",
      "pendingTimeIntervals",
      "invoicePayments",
    ].includes(collection)
      ? []
      : null);
  if (!Array.isArray(value))
    fail(
      9,
      "RESPONSE",
      "Server workspace is missing the requested collection.",
    );
  return value;
}
function byProject(row, collection, id, state) {
  if (collection === "projects") return row.id === id;
  if (collection === "invoicePayments")
    return state.invoices?.some(
      (invoice) => invoice.id === row.invoiceId && invoice.projectId === id,
    );
  return row.projectId === id;
}
function orderKey(row) {
  return (
    row.boardOrder ??
    `V${Array.from(row.id)
      .map((char) => char.codePointAt(0).toString(16).padStart(6, "0"))
      .join("")}V`
  );
}
async function pairLogin(url, flags, timeout) {
  if (process.env.HELM_TOKEN)
    fail(
      10,
      "ENVIRONMENT_OVERRIDE",
      "Remove HELM_TOKEN from this process before pairing; it would override the saved connection.",
    );
  // Check private storage before asking the human to approve a connection.
  const dir = configDir();
  await noSymlinks(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  privateOwner(await lstat(dir), 0o700);
  const pairing = await request(
    url,
    null,
    "/api/agent/pairing/start",
    timeout,
    {
      name: flags.name.trim(),
      scope: flags.scope ?? "read",
      expiresInDays: Number(flags["expires-in-days"] ?? 30),
    },
  );
  if (typeof pairing?.deviceCode === "string") secrets.add(pairing.deviceCode);
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(pairing?.deviceCode ?? "") ||
    !/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(pairing?.userCode ?? "") ||
    pairing.verificationUri !== url + "/#/settings" ||
    pairing.expiresInSeconds !== 600 ||
    pairing.intervalSeconds !== 5
  )
    fail(9, "RESPONSE", "The server returned an invalid pairing response.");
  output({
    pairing: true,
    url,
    verificationUri: pairing.verificationUri,
    userCode: pairing.userCode,
    name: flags.name.trim(),
    scope: flags.scope ?? "read",
    expiresInSeconds: pairing.expiresInSeconds,
    instructions:
      "Open Settings > Agent access > Pair agent. Enter this code and review the request. Keep this process running.",
  });
  const deadline = Date.now() + pairing.expiresInSeconds * 1000;
  let interval = pairing.intervalSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(interval, deadline - Date.now())),
    );
    if (Date.now() >= deadline) break;
    const result = await request(
      url,
      null,
      "/api/agent/pairing/token",
      timeout,
      { deviceCode: pairing.deviceCode },
    );
    if (result?.status === "pending") continue;
    if (result?.status === "slow_down") {
      interval = Math.min(interval + 5000, 30000);
      continue;
    }
    if (result?.status !== "connected" || typeof result?.token !== "string")
      fail(9, "RESPONSE", "The server did not confirm a paired credential.");
    return tokenValue(result.token);
  }
  fail(
    3,
    "PAIRING_EXPIRED",
    "Pairing expired before approval. Start login --pair again.",
  );
}
async function main() {
  if (Number(process.versions.node.split(".")[0]) < 22)
    fail(2, "RUNTIME", "Helm CLI requires Node.js22 or newer.");
  const parsed = argumentsFor(process.argv.slice(2));
  if (parsed.version) {
    output({ version: CLI_VERSION, apiVersion: API_VERSION });
    return;
  }
  if (parsed.help) {
    process.stdout.write(HELP);
    return;
  }
  const { command, args, flags, timeout } = parsed;
  // Explicit environment secrets need no filesystem access, except login/logout.
  const config =
    process.env.HELM_TOKEN && !["login", "logout"].includes(command)
      ? null
      : await readConfig();
  const url = flags.url ? origin(flags.url) : (config?.url ?? DEFAULT_URL);
  if (command === "logout") {
    const file = join(configDir(), "config.json");
    if (config) await unlink(file);
    output({
      loggedOut: true,
      localOnly: true,
      environmentTokenPresent: !!process.env.HELM_TOKEN,
    });
    return;
  }
  let token;
  if (command === "login")
    token = flags.pair
      ? await pairLogin(url, flags, timeout)
      : tokenValue(
          flags["token-file"]
            ? await secureFile(resolve(flags["token-file"]), 4096)
            : await hiddenToken(),
        );
  else {
    if (!process.env.HELM_TOKEN && config && url !== config.url)
      fail(
        10,
        "ORIGIN",
        "Saved token belongs to another origin. Log in to this origin or explicitly supply HELM_TOKEN.",
      );
    if (!process.env.HELM_TOKEN && !config)
      fail(3, "AUTHENTICATION", "Run login or supply HELM_TOKEN.");
    token = tokenValue(process.env.HELM_TOKEN ?? config.token);
  }
  const call = (path, body) => request(url, token, path, timeout, body);
  if (["login", "status", "whoami"].includes(command)) {
    const session = await call("/api/session");
    if (
      !session?.authenticated ||
      session.authenticationMethod !== "agent" ||
      !["read", "write"].includes(session.agent?.scope)
    )
      fail(
        3,
        "AUTHENTICATION",
        "The server did not confirm an active agent token.",
      );
    if (command === "login") {
      await saveConfig(url, token);
      output({ saved: true, url, session });
    } else output(session);
    return;
  }
  if (command === "schema") {
    const catalog = await call("/api/agent/schema");
    if (!args[0]) output(catalog);
    else {
      const action = [
        ...(catalog.actions ?? []),
        ...(catalog.validationActions ?? []),
      ].find((item) => item.name === args[0]);
      if (!action) fail(5, "NOT_FOUND", "Action is not in the catalog.");
      output(action);
    }
    return;
  }
  if (command === "check") {
    const revision = flags["expected-revision"]
      ? Number(flags["expected-revision"])
      : (await call("/api/studio-data/status")).revision;
    if (!Number.isSafeInteger(revision) || revision < 1)
      fail(
        9,
        "RESPONSE",
        "The server did not return a valid workspace revision.",
      );
    const result = await call("/api/actions/validate", {
      action: "agent.ping",
      payload: {},
      expectedRevision: revision,
    });
    if (
      result?.valid !== true ||
      result.action !== "agent.ping" ||
      result.expectedRevision !== revision ||
      result.result?.writeAccess !== true ||
      result.result?.persisted !== false
    )
      fail(9, "RESPONSE", "The server did not confirm write validation.");
    output(result);
    return;
  }
  if (command === "export") {
    output(await call("/api/studio-data/export"));
    return;
  }
  if (command === "action") {
    const body = {
      action: args[0],
      payload: await jsonInput(flags.input),
      expectedRevision: Number(flags["expected-revision"]),
      ...(flags["idempotency-key"]
        ? { idempotencyKey: flags["idempotency-key"] }
        : {}),
    };
    if (Buffer.byteLength(JSON.stringify(body)) > 256 * 1024)
      fail(2, "INPUT", "Action envelope exceeds256 KiB.");
    output(
      await call(
        flags["dry-run"] ? "/api/actions/validate" : "/api/actions",
        body,
      ),
    );
    return;
  }
  if (command === "inline") {
    const [sub, target] = args,
      rpc = (body) => call("/api/inline/rpc", body);
    const snapshot = rpcResult(
      await rpc({ method: "sync.bootstrap", params: {} }),
    );
    if (
      !snapshot ||
      !Array.isArray(snapshot.chats) ||
      !Array.isArray(snapshot.dialogs ?? [])
    )
      fail(9, "RESPONSE", "The server returned an invalid Inline bootstrap.");
    const dialogs = new Map(
      (snapshot.dialogs ?? []).map((dialog) => [dialog.chatId, dialog]),
    );
    if (sub === "threads") {
      const limit = flags.limit ? Number(flags.limit) : 100;
      const threads = snapshot.chats
        .filter((chat) => !flags.project || chat.projectId === flags.project)
        .sort((a, b) =>
          String(b.lastActivityAt).localeCompare(String(a.lastActivityAt)),
        )
        .slice(0, limit)
        .map((chat) => ({
          chatId: chat.chatId,
          threadNumber: chat.threadNumber,
          kind: chat.kind,
          title: chat.title,
          projectId: chat.projectId,
          unreadCount: dialogs.get(chat.chatId)?.unreadCount ?? 0,
          needsAttention: dialogs.get(chat.chatId)?.needsAttention ?? false,
          lastActivityAt: chat.lastActivityAt,
        }));
      output({ threads, seq: snapshot.seq });
      return;
    }
    const wanted = target.replace(/^#/, "");
    if (!/^\d+$/.test(wanted))
      fail(2, "USAGE", "Use a numeric chat id or thread number.");
    const chat =
      wanted !== target
        ? undefined
        : snapshot.chats.find((item) => String(item.chatId) === wanted);
    const resolved =
      chat ??
      snapshot.chats.find((item) => String(item.threadNumber) === wanted);
    if (!resolved)
      fail(
        5,
        "NOT_FOUND",
        "No permitted Inline thread matches that chat id or thread number.",
      );
    if (sub === "read") {
      const limit = flags.limit ? Number(flags.limit) : 50;
      const history = rpcResult(
        await rpc({
          method: "chat.history",
          params: { chatId: resolved.chatId, limit },
        }),
      );
      if (!history || !Array.isArray(history.messages))
        fail(9, "RESPONSE", "The server returned an invalid Inline history.");
      output({
        chat: resolved,
        messages: history.messages,
        hasMore: !!history.hasMore,
      });
      return;
    }
    const file = flags["blocks-file"]
      ? await blocksInput(flags["blocks-file"])
      : undefined;
    const text = flags.text ?? file?.text ?? "";
    if (text.length > 8000)
      fail(2, "INPUT", "Inline message text is limited to 8000 characters.");
    const params = {
      chatId: resolved.chatId,
      clientMsgId: flags["idempotency-key"],
      text,
      ...(file?.blocks ? { blocks: file.blocks } : {}),
      ...(flags["reply-to"] ? { replyToMsgId: Number(flags["reply-to"]) } : {}),
    };
    output(rpcResult(await rpc({ method: "message.send", params })));
    return;
  }
  if (command === "resolve") {
    output(await call("/api/work/resolve?q=" + encodeURIComponent(args[0])));
    return;
  }
  const state = await call("/api/state");
  if (command === "state") {
    output(state);
    return;
  }
  if (command === "get") {
    const item = rows(state, args[0]).find((row) => row.id === args[1]);
    if (!item)
      fail(
        5,
        "NOT_FOUND",
        "Record is not available in the permitted workspace.",
      );
    output({ revision: state.revision, collection: args[0], item });
    return;
  }
  if (command === "list") {
    let items = rows(state, args[0]);
    if (flags.project)
      items = items.filter((row) =>
        byProject(row, args[0], flags.project, state),
      );
    if (flags.status)
      items = items.filter(
        (row) =>
          String(row.status ?? row.stage ?? "").toLowerCase() ===
          flags.status.toLowerCase(),
      );
    if (flags.search)
      items = items.filter((row) =>
        JSON.stringify(row).toLowerCase().includes(flags.search.toLowerCase()),
      );
    output({
      revision: state.revision,
      collection: args[0],
      count: items.length,
      items,
    });
    return;
  }
  if (command === "work") {
    const items = rows(state, "assignments")
      .filter((row) => !flags.project || row.projectId === flags.project)
      .sort((a, b) =>
        orderKey(a) < orderKey(b)
          ? -1
          : orderKey(a) > orderKey(b)
            ? 1
            : a.id < b.id
              ? -1
              : a.id > b.id
                ? 1
                : 0,
      );
    output({
      revision: state.revision,
      projectId: flags.project ?? null,
      columns: STATUSES.map((status) => ({
        status,
        items: items.filter((row) => row.status === status),
      })),
    });
  }
}

main().catch((error) => {
  const known = error instanceof Failure;
  const fileError =
    !known &&
    [
      "EACCES",
      "EPERM",
      "ENOENT",
      "ELOOP",
      "ENOTDIR",
      "EISDIR",
      "EEXIST",
    ].includes(error?.code);
  const report = {
    error: {
      code: known ? error.code : fileError ? "CONFIG" : "INTERNAL",
      message: known
        ? error.message
        : fileError
          ? "Private configuration or token file could not be accessed safely."
          : "Unexpected CLI failure.",
      ...(known && error.status ? { status: error.status } : {}),
      ...(known && error.recovery ? { recovery: error.recovery } : {}),
    },
  };
  process.stderr.write(redact(report) + "\n");
  process.exitCode = known ? error.exit : fileError ? 10 : 1;
});
