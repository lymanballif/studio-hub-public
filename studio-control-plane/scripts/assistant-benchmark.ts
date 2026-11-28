// Live Ask Helm benchmark. Runs a fixed set of questions through the real /api/assistant route
// against disposable in-memory demo records, so only synthetic studio data reaches OpenRouter.
//
//   npm run assistant:benchmark -- [--models a,b] [--reasoning low,default] [--sort latency,default]
//                                  [--runs 2] [--only hours,this-project] [--as p-maya] [--replies] [--out results.json]
//   npm run assistant:benchmark -- --synthetic   # checks the harness with an instant fake provider, no key or spend
//   npm run assistant:benchmark -- --composer    # asks /api/assistant/intent first, as the composer does during a typing pause,
//                                                # and sends its lookup with the question when the preview would be committed
//
// Requires OPENROUTER_API_KEY (environment or .env.local) unless --synthetic. Each combination of model,
// reasoning and provider sort is one configuration; the summary compares them.
import { parseArgs } from "node:util";
import { createApp } from "../server/app.js";
import {
  ASSISTANT_DEFAULT_MODEL,
  type AssistantResponse,
  type AssistantTurn,
} from "../shared/assistant.js";
import { ASSISTANT_STREAM_TYPE } from "../shared/assistant-stream.js";

type Question = {
  id: string;
  route: string;
  message: string;
  history?: AssistantTurn[];
};
const questions: Question[] = [
  { id: "focus", route: "today", message: "What should I focus on today?" },
  {
    id: "this-project",
    route: "projects/pr-sora",
    message: "How is this project doing, and what is putting it at risk?",
  },
  {
    id: "this-client",
    route: "clients/org-fieldwork",
    message: "What are we doing for this client right now?",
  },
  {
    id: "hours",
    route: "time",
    message: "How many hours did we log by project in the last 30 days?",
  },
  {
    id: "person-hours",
    route: "time",
    message: "How many billable hours has Sam logged this month?",
  },
  {
    id: "overdue",
    route: "projects",
    message: "What is overdue, and who owns it?",
  },
  {
    id: "capacity",
    route: "team",
    message: "Is anyone on the team overloaded right now?",
  },
  { id: "reviews", route: "today", message: "What is waiting on my review?" },
  {
    id: "named-project",
    route: "today",
    message: "Tell me about the Bower packaging project.",
  },
  {
    id: "pipeline",
    route: "pipeline",
    message: "Which opportunities need a next step soon?",
  },
  {
    id: "calendar",
    route: "calendar",
    message: "What is on the calendar this week?",
  },
  {
    id: "finance",
    route: "finance",
    message: "How much is outstanding on invoices, and is any of it overdue?",
  },
  {
    id: "follow-up",
    route: "today",
    message: "What is blocking the second one?",
    history: [
      { role: "user", content: "Which projects are not on track?" },
      {
        role: "assistant",
        content:
          "Sora digital flagship is at risk and Fieldwork website needs attention.",
      },
    ],
  },
  {
    id: "proposal",
    route: "projects/pr-sora",
    message:
      "Create an assignment on this project for Alex to draft the launch checklist, 4 hours, due next Friday.",
  },
];

const { values: args } = parseArgs({
  options: {
    models: {
      type: "string",
      default: process.env.HELM_ASSISTANT_MODEL || ASSISTANT_DEFAULT_MODEL,
    },
    reasoning: { type: "string", default: "low" },
    sort: { type: "string", default: "latency" },
    runs: { type: "string", default: "1" },
    only: { type: "string" },
    as: { type: "string", default: "p-maya" },
    replies: { type: "boolean", default: false },
    out: { type: "string" },
    synthetic: { type: "boolean", default: false },
    composer: { type: "boolean", default: false },
  },
});
const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
const key = args.synthetic
  ? "synthetic-benchmark-never-real"
  : process.env.OPENROUTER_API_KEY?.trim();
if (!key) {
  console.error(
    "Set OPENROUTER_API_KEY (or add it to .env.local), or pass --synthetic to check the harness.",
  );
  process.exit(1);
}
const selected = args.only
  ? questions.filter((question) => list(args.only).includes(question.id))
  : questions;
if (!selected.length) {
  console.error(
    `No questions match --only. Choose from: ${questions.map((question) => question.id).join(", ")}`,
  );
  process.exit(1);
}
const runs = Math.max(1, Number(args.runs) || 1);
const configs = list(args.models).flatMap((model) =>
  list(args.reasoning).flatMap((reasoning) =>
    list(args.sort).map((sort) => ({ model, reasoning, sort })),
  ),
);

type ProviderCall = {
  kind: "chat" | "jev";
  ms: number;
  status: number;
  provider?: string;
  promptTokens?: number;
  cachedTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
};
type Sample = {
  config: string;
  question: string;
  run: number;
  status: number;
  wallMs: number;
  intentMs?: number;
  hinted?: string;
  previewMs?: number;
  previewKind?: string;
  firstTextMs?: number;
  error?: string;
  reply?: string;
  timings?: AssistantResponse["timings"];
  steps?: string[];
  views?: number;
  selection?: string;
  proposals?: number;
  calls: ProviderCall[];
};

/** A canned two-round provider so the harness can be checked without a key. */
const synthetic = async (url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)),
    json = (value: unknown) =>
      new Response(JSON.stringify(value), {
        headers: { "Content-Type": "application/json" },
      });
  if (url.endsWith("/decisions"))
    return body.questions.lookup
      ? json({
          answers: {
            lookup: {
              type: "choice",
              choice: "my_day",
              probabilities: { my_day: 0.9 },
              confidence: 0.9,
            },
          },
        })
      : json({
          answers: {
            view: {
              type: "choice",
              choice: "none",
              probabilities: { none: 1 },
              confidence: 1,
            },
          },
        });
  const looked = body.messages.some(
    (row: { role: string; tool_call_id?: string }) =>
      row.role === "tool" && !row.tool_call_id?.startsWith("helm-preload-"),
  );
  return json({
    choices: [
      {
        message: looked
          ? { content: "Synthetic answer." }
          : {
              content: null,
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: {
                    name: "summarize_work",
                    arguments: '{"groupBy":"project"}',
                  },
                },
              ],
            },
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0 },
  });
};

// The route allows 20 questions per person per minute; stay under it rather than fail.
const sent: number[] = [];
async function pace() {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0]! > 60000) sent.shift();
    if (sent.length < 18) {
      sent.push(now);
      return;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 60000 - (now - sent[0]!) + 50),
    );
  }
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[
        Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
      ]!
    : 0;
};
const mean = (values: number[]) =>
  values.length
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;
const seconds = (ms: number) => (ms / 1000).toFixed(1) + "s";
const samples: Sample[] = [];

for (const config of configs) {
  const label = `${config.model} · reasoning ${config.reasoning} · sort ${config.sort}`;
  let calls: ProviderCall[] = [];
  const assistantFetch = (async (url, init) => {
    const target = calls,
      started = performance.now(),
      kind = String(url).endsWith("/decisions") ? "jev" : "chat";
    const response = args.synthetic
      ? await synthetic(String(url), init!)
      : await fetch(url, init);
    const record: ProviderCall = { kind, ms: 0, status: response.status };
    target.push(record);
    // Streamed chat replies carry usage in their last event; JSON replies carry it in the body.
    const read = response.headers
      .get("content-type")
      ?.includes("text/event-stream")
      ? response
          .clone()
          .text()
          .then((text) =>
            text
              .split("\n")
              .filter(
                (line) => line.startsWith("data:") && !line.includes("[DONE]"),
              )
              .map((line) => JSON.parse(line.slice(5)))
              .reduce((last, event) => (event.usage ? event : last), {} as any),
          )
      : response.clone().json();
    read.then(
      (body: any) => {
        record.ms = Math.round(performance.now() - started);
        record.provider = body?.provider;
        const usage = body?.usage;
        if (usage)
          Object.assign(record, {
            promptTokens: usage.prompt_tokens,
            cachedTokens: usage.prompt_tokens_details?.cached_tokens,
            completionTokens: usage.completion_tokens,
            reasoningTokens: usage.completion_tokens_details?.reasoning_tokens,
          });
      },
      () => {
        record.ms = Math.round(performance.now() - started);
      },
    );
    return response;
  }) as typeof fetch;
  const instance = createApp({
    dbPath: ":memory:",
    demo: true,
    integrationSchedule: false,
    integrationEnv: {},
    weatherEnv: {},
    briefingEnv: {},
    pushEnv: {},
    timeIntelligenceEnv: { OPENROUTER_API_KEY: key },
    assistantEnv: {
      HELM_ASSISTANT_MODEL: config.model,
      HELM_ASSISTANT_REASONING: config.reasoning,
      HELM_ASSISTANT_PROVIDER_SORT: config.sort,
    },
    assistantFetch,
  });
  await instance.ready;
  const server = instance.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No benchmark port");
  const endpoint = `http://127.0.0.1:${address.port}`,
    headers: Record<string, string> = {
      Origin: endpoint,
      "Content-Type": "application/json",
    };
  const login = await fetch(endpoint + "/api/demo-login", {
    method: "POST",
    headers,
    body: JSON.stringify({ personId: args.as }),
  });
  if (!login.ok)
    throw new Error(
      `Could not sign in as ${args.as}: ${((await login.json()) as { error?: string }).error}`,
    );
  headers.Cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
  console.log(`\n${label}`);
  try {
    for (let run = 1; run <= runs; run++)
      for (const question of selected) {
        await pace();
        calls = [];
        // The composer's typing-pause call. Its time is spent before Enter, so it is reported separately from the answer.
        let lookup: string | undefined, intentMs: number | undefined;
        if (args.composer && !question.history) {
          const began = performance.now(),
            intent = (await (
              await fetch(endpoint + "/api/assistant/intent", {
                method: "POST",
                headers,
                body: JSON.stringify({
                  text: question.message,
                  route: question.route,
                }),
              })
            ).json()) as {
              choice: string | null;
              confidence: number;
              source: string;
              preview?: unknown;
            };
          intentMs = Math.round(performance.now() - began);
          if (
            intent.choice &&
            intent.preview &&
            (intent.confidence >= 0.7 ||
              (intent.source === "jev" && intent.confidence >= 0.6))
          )
            lookup = intent.choice;
        }
        const started = performance.now();
        // Read the stream as the browser does, so the first view's arrival is measured too.
        const response = await fetch(endpoint + "/api/assistant", {
          method: "POST",
          headers: { ...headers, Accept: ASSISTANT_STREAM_TYPE },
          body: JSON.stringify({
            message: question.message,
            history: question.history ?? [],
            route: question.route,
            ...(lookup ? { lookup } : {}),
          }),
        });
        let body = {} as AssistantResponse & { error?: string },
          previewMs: number | undefined,
          previewKind: string | undefined,
          firstTextMs: number | undefined,
          status = response.status;
        if (
          !response.ok ||
          !response.headers
            .get("content-type")
            ?.startsWith(ASSISTANT_STREAM_TYPE)
        )
          body = await response.json();
        else {
          const reader = response.body!.getReader(),
            decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            let at: number;
            while ((at = buffer.indexOf("\n")) !== -1) {
              const event = JSON.parse(buffer.slice(0, at));
              buffer = buffer.slice(at + 1);
              if (event.type === "preview") {
                previewMs = Math.round(performance.now() - started);
                previewKind = event.preview.views.find(
                  (view: { id: string }) =>
                    view.id === event.preview.selection.viewId,
                )?.kind;
              }
              if (event.type === "text")
                firstTextMs ??= Math.round(performance.now() - started);
              if (event.type === "result") body = event.result;
              if (event.type === "error") {
                body = { error: event.message } as typeof body;
                status = event.status;
              }
            }
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 20)); // let cloned provider bodies finish recording
        const sample: Sample = {
          config: label,
          question: question.id,
          run,
          status,
          wallMs: Math.round(performance.now() - started),
          intentMs,
          hinted: lookup,
          previewMs,
          previewKind,
          firstTextMs,
          calls,
          ...(status === 200
            ? {
                reply: body.reply,
                timings: body.timings,
                steps: body.steps,
                views: body.views.length,
                selection: body.selection.source,
                proposals: body.proposals.length,
              }
            : { error: body.error }),
        };
        samples.push(sample);
        const chat = calls.filter((call) => call.kind === "chat"),
          tokens = (field: keyof ProviderCall) =>
            chat.reduce((sum, call) => sum + (Number(call[field]) || 0), 0);
        console.log(
          [
            question.id.padEnd(14),
            String(status).padEnd(4),
            seconds(sample.wallMs).padStart(6),
            `view ${lookup ? "typed " + seconds(intentMs!) : previewMs ? seconds(previewMs) + " " + previewKind : "-"}`.padEnd(
              20,
            ),
            `words ${firstTextMs ? seconds(firstTextMs) : "-"}`.padEnd(11),
            `rounds ${sample.timings?.rounds ?? "-"}`,
            `chat ${seconds(sample.timings?.chatMs ?? 0)}`,
            `tokens in ${tokens("promptTokens")} (cached ${tokens("cachedTokens")}) out ${tokens("completionTokens")} (reasoning ${tokens("reasoningTokens")})`,
            sample.error ??
              `steps ${sample.steps?.join(",") || "none"}${sample.proposals ? ` · ${sample.proposals} proposal` : ""}`,
          ].join("  "),
        );
        if (args.replies && sample.reply)
          console.log("    " + sample.reply.replace(/\n/g, "\n    "));
      }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instance.close();
  }
}

console.log("\nSummary");
for (const config of [...new Set(samples.map((sample) => sample.config))]) {
  const rows = samples.filter((sample) => sample.config === config),
    ok = rows.filter((sample) => sample.status === 200),
    wall = ok.map((sample) => sample.wallMs);
  const chat = ok.flatMap((sample) =>
      sample.calls.filter((call) => call.kind === "chat"),
    ),
    prompt = chat.reduce((sum, call) => sum + (call.promptTokens ?? 0), 0),
    cached = chat.reduce((sum, call) => sum + (call.cachedTokens ?? 0), 0);
  const previews = ok.flatMap((sample) =>
      sample.previewMs ? [sample.previewMs] : [],
    ),
    words = ok.flatMap((sample) =>
      sample.firstTextMs ? [sample.firstTextMs] : [],
    );
  console.log(
    `${config}\n  ${ok.length}/${rows.length} answered · instant view ${previews.length}/${ok.length}${previews.length ? ` (p50 ${seconds(percentile(previews, 50))}, p95 ${seconds(percentile(previews, 95))})` : ""} · first words p50 ${seconds(percentile(words, 50))}, p95 ${seconds(percentile(words, 95))} · answer p50 ${seconds(percentile(wall, 50))} · p95 ${seconds(percentile(wall, 95))} · mean rounds ${mean(ok.map((sample) => sample.timings?.rounds ?? 0)).toFixed(1)} · mean model call ${seconds(mean(chat.map((call) => call.ms)))} · prompt cached ${prompt ? Math.round((cached / prompt) * 100) : 0}%`,
  );
}
if (args.out) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    args.out,
    JSON.stringify(
      { at: new Date().toISOString(), synthetic: args.synthetic, samples },
      null,
      2,
    ),
  );
  console.log(`\nWrote ${args.out}`);
}
