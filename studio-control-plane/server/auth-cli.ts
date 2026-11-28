import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createApp } from "./app.js";
import { parseAuthArguments } from "./auth-cli-options.js";

// Operator-only commands run on the server host; no public route can mint these tokens.
let input: ReturnType<typeof parseAuthArguments>;
try {
  input = parseAuthArguments(process.argv.slice(2));
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Invalid operator command",
  );
  process.exit(1);
}
const command = input.command;
if (process.env.RADISH_DEMO === "true") {
  console.error(
    "Account setup is unavailable in sample mode. Unset RADISH_DEMO.",
  );
  process.exit(1);
}
const instance = createApp({ demo: false });
try {
  await instance.ready;
  const result =
    input.command === "bootstrap"
      ? instance.account!.createBootstrapToken(input.options)
      : await instance.account!.recovery(input.email);
  const path = resolve(
    dirname(process.env.RADISH_DB_PATH ?? resolve("data/studio.sqlite")),
    command === "bootstrap" ? "bootstrap-link.txt" : "recovery-link.txt",
  );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path)) chmodSync(path, 0o600);
  writeFileSync(path, `${result.link}\n`, { mode: 0o600 });
  // Only the operator explicitly invoking this command receives the link. No email is sent.
  console.log(
    `${command === "bootstrap" ? "Single-use setup" : "Single-use password recovery"} link saved to ${path}\n${result.link}\nExpires in one hour. Open it in the studio browser and keep it private.`,
  );
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Account command failed",
  );
  process.exitCode = 1;
} finally {
  instance.close();
}
