import { createApp } from "./app.js";
import { serverConfiguration } from "./runtime-config.js";

const { host, port } = serverConfiguration();
const { app, close, ready, beginShutdown } = createApp();
try {
  await ready;
} catch (error) {
  close();
  throw error;
}
const server = app.listen(port, host, () =>
  console.log(
    `Helm listening at http://${host.includes(":") ? `[${host}]` : host}:${port}`,
  ),
);
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.on("error", (error) => {
  close();
  console.error("Helm could not start:", error.message);
  process.exitCode = 1;
});
let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  beginShutdown();
  // Allow active work to finish before closing SQLite. A killed process still
  // leaves SQLite's transactional WAL recoverable on the persistent volume.
  const deadline = setTimeout(() => {
    console.error("Helm shutdown exceeded 30 seconds");
    server.closeAllConnections();
    process.exit(1);
  }, 30_000);
  deadline.unref();
  server.close((error) => {
    clearTimeout(deadline);
    close();
    process.exit(error ? 1 : 0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("unhandledRejection", (reason) => {
  console.error(
    "Unhandled promise rejection:",
    reason instanceof Error ? reason.message : String(reason),
  );
});
process.on("uncaughtException", (error) => {
  console.error(
    "Uncaught exception, shutting down:",
    error instanceof Error ? error.message : String(error),
  );
  shutdown();
});
