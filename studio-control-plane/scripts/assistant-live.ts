// Live Ask Helm playground: the real assistant route and the real OpenRouter key, against disposable
// in-memory demo records, with Vite hot reload for the browser code. Only synthetic studio data reaches the provider.
//
//   npm run assistant:live -- [--port 5199]
//
// Requires OPENROUTER_API_KEY (environment or .env.local). Open the printed URL and pick a demo person.
import { createServer as createHttpServer } from "node:http";
import { parseArgs } from "node:util";
import { createServer as createVite } from "vite";
import { createApp } from "../server/app.js";

const { values: args } = parseArgs({
  options: { port: { type: "string", default: "5199" } },
});
const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) {
  console.error("Set OPENROUTER_API_KEY (or add it to .env.local).");
  process.exit(1);
}
const port = Number(args.port),
  base = `http://localhost:${port}`;
const assistantEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    name.startsWith("HELM_ASSISTANT_"),
  ),
);
const instance = createApp({
  dbPath: ":memory:",
  demo: true,
  baseURL: base,
  integrationSchedule: false,
  integrationEnv: {},
  weatherEnv: {},
  briefingEnv: {},
  pushEnv: {},
  timeIntelligenceEnv: { OPENROUTER_API_KEY: key },
  assistantEnv,
});
await instance.ready;
const vite = await createVite({
  server: { middlewareMode: true, hmr: { port: port + 1 } },
  appType: "spa",
});
const server = createHttpServer((req, res) => {
  if (req.url?.startsWith("/api/")) instance.app(req, res);
  else vite.middlewares(req, res);
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    JSON.stringify({ live: base, demo: true, provider: "openrouter" }),
  ),
);
const close = () => {
  instance.beginShutdown();
  void vite.close();
  server.close(() => {
    instance.close();
    process.exit(0);
  });
};
process.once("SIGTERM", close);
process.once("SIGINT", close);
