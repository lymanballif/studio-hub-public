// Synthetic in-memory records only. Run with:
// node --env-file=.env.local --import tsx scripts/verify-personal-briefing-live.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createApp } from "../server/app.ts";
import { chromium } from "@playwright/test";
const calls = [];
const service = createApp({
  dbPath: ":memory:",
  demo: true,
  integrationSchedule: false,
  briefingFetch: async (input, init) => {
    const request = JSON.parse(init.body),
      started = Date.now(),
      person = JSON.parse(
        request.messages.find((message) => message.role === "user").content,
      ).person.name;
    let response, body;
    try {
      response = await fetch(input, init);
      body = await response.clone().json();
    } catch (error) {
      calls.push({
        person,
        requestedModel: request.model,
        durationMs: Date.now() - started,
        error: error.name,
        message: error.message,
        cause: error.cause?.code,
      });
      throw error;
    }
    calls.push({
      person,
      status: response.status,
      durationMs: Date.now() - started,
      requestedModel: request.model,
      model: body.model,
      promptTokens: body.usage?.prompt_tokens,
      completionTokens: body.usage?.completion_tokens,
      cost: body.usage?.cost,
      reply: body.choices?.[0]?.message?.content,
    });
    return response;
  },
});
await service.ready;
const state = service.read(),
  roles = [
    ["p-sam", "Dasha", "Designer"],
    ["p-alex", "Bryce", "Design lead"],
    ["p-ellis", "Christian", "Head of new business and finance"],
    ["p-maya", "Lyman", "Creative director and owner"],
  ];
for (const [id, name, title] of roles) {
  const person = state.people.find((item) => item.id === id);
  person.name = name;
  person.title = title;
  person.initials = name.slice(0, 2).toUpperCase();
}
state.revision++;
service.db
  .prepare("UPDATE workspace SET revision=?,body=? WHERE id=1")
  .run(state.revision, JSON.stringify(state));
const server = createServer(service.app);
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`,
  briefings = [],
  failures = [],
  cookies = new Map(),
  screenshots = [];
try {
  await Promise.all(
    roles.map(async ([id, name]) => {
      const login = await fetch(base + "/api/demo-login", {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({ personId: id }),
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.getSetCookie()[0].split(";")[0],
        request = () =>
          fetch(base + "/api/briefing/generate", {
            method: "POST",
            headers: {
              Origin: base,
              Cookie: cookie,
              "Content-Type": "application/json",
            },
            body: "{}",
          });
      cookies.set(id, cookie);
      const response = await request(),
        body = await response.json();
      assert.equal(response.status, 200);
      briefings.push({ person: name, ...body });
      console.log(
        JSON.stringify({
          person: name,
          status: body.status,
          model: body.model,
          segments: body.segments.length,
          cached: body.cached,
        }),
      );
      if (body.status !== "generated") failures.push(name);
      const again = await (await request()).json();
      assert(again.cached);
      assert.equal(again.greeting.text, body.greeting.text);
    }),
  );
  assert.equal(service.read().revision, state.revision);
  assert.deepEqual(
    failures,
    [],
    `Provider fallback for ${failures.join(", ")}; inspect the synthetic validation record.`,
  );
  if (process.argv.includes("--browser")) {
    const browser = await chromium.launch({ headless: true }),
      folder = resolve("docs/screenshots/personal-briefing-live");
    await mkdir(folder, { recursive: true });
    try {
      for (const [id, name] of roles) {
        const context = await browser.newContext({
            viewport: { width: 1440, height: 1000 },
            reducedMotion: "reduce",
          }),
          cookie = cookies.get(id),
          split = cookie.indexOf("=");
        await context.addCookies([
          {
            name: cookie.slice(0, split),
            value: cookie.slice(split + 1),
            url: base,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        const page = await context.newPage(),
          response = page.waitForResponse((response) =>
            response.url().endsWith("/api/briefing/generate"),
          );
        await page.goto(base + "/#/today");
        const generated = await (await response).json();
        assert.equal(generated.status, "generated");
        assert(generated.cached);
        await page.locator(".briefing-generated").waitFor();
        await page.evaluate(() => document.fonts.ready);
        const path = resolve(folder, `${name.toLowerCase()}-desktop.png`);
        await page.screenshot({ path });
        screenshots.push(path);
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await mkdir(resolve("docs/qa"), { recursive: true });
  await writeFile(
    resolve("docs/qa/personal-briefing-live-model.json"),
    JSON.stringify(
      {
        date: new Date().toISOString(),
        scope:
          "Real OpenRouter calls using only fictional in-memory records. No live studio records, credentials, or request headers are saved.",
        model: "xiaomi/mimo-v2.6-flash",
        totalCost: calls.reduce((sum, item) => sum + (item.cost ?? 0), 0),
        calls,
        briefings,
        screenshots,
      },
      null,
      2,
    ) + "\n",
  );
  await new Promise((done) => server.close(done));
  service.close();
}
console.log(
  "PASS Real provider generation for four roles, same-day cache, and no business revision changes.",
);
