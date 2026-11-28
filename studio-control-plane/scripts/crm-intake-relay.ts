import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createCrmIntakeRelay } from "../server/crm-intake-relay.js";
const path = resolve(
  process.env.HELM_CRM_RELAY_DB_PATH ?? "data/crm-intake-relay.sqlite",
);
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path);
for (const suffix of ["", "-wal", "-shm"])
  if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
db.exec(
  "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;",
);
const relay = createCrmIntakeRelay({
  db,
  nativeSecret: process.env.HELM_CRM_CALCOM_NATIVE_SECRET ?? "",
  helmSigningSecret: process.env.HELM_CRM_CALCOM_SIGNING_SECRET ?? "",
  helmOrigin: process.env.HELM_CRM_RELAY_TARGET_ORIGIN ?? "",
});
if (process.argv.includes("--status")) {
  console.log(JSON.stringify(relay.status()));
  relay.close();
  db.close();
} else {
  const port = Number(process.env.HELM_CRM_RELAY_PORT ?? 3198);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Choose a valid relay port.");
  const server = relay.app.listen(port, "127.0.0.1", () =>
    console.log(`CRM intake relay listening on localhost:${port}`),
  );
  const interval = setInterval(() => void relay.flush(), 30000);
  interval.unref();
  void relay.flush();
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    clearInterval(interval);
    relay.close();
    server.close(() => db.close());
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
