#!/usr/bin/env node
/**
 * Safe live/staging check for the Time UX.
 *
 *   HELM_BASE_URL=https://staging.example.com node scripts/time-live-check.mjs
 *
 * Read-only by default. It signs in with /api/demo-login only when the target
 * reports demo mode (or demoResettable), and only runs the write workflow then.
 * Writes are restricted to a loopback server, even if HELM_ALLOW_WRITES=1.
 *
 * Optional:
 *   HELM_PERSON_ID=p-maya        demo persona (default p-maya)
 *   HELM_COOKIE="name=value"     authenticated session cookie for read checks
 *   HELM_ALLOW_WRITES=1          allow the write workflow on local,
 *                                non-demo targets that already have a session
 */
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const base = (process.env.HELM_BASE_URL ?? "http://127.0.0.1:4181").replace(
  /\/$/,
  "",
);
const personId = process.env.HELM_PERSON_ID ?? "p-maya";
const allowWrites = process.env.HELM_ALLOW_WRITES === "1";
const cookie = process.env.HELM_COOKIE ?? "";
const host = new URL(base).hostname.toLowerCase();
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]).has(host);
const checks = [];
const errors = [];
const record = (name, ok, evidence = "") => {
  checks.push({ name, ok, evidence });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}${evidence ? ` — ${evidence}` : ""}`,
  );
};

const sessionResponse = await fetch(base + "/api/session").catch((error) => ({
  error,
}));
let session = {};
if ("json" in sessionResponse)
  session = await sessionResponse.json().catch(() => ({}));
const demo = Boolean(session.demo || session.demoResettable);
const canWrite = loopback && (demo || (allowWrites && Boolean(cookie)));
record(
  "session reachable",
  "json" in sessionResponse && sessionResponse.status === 200,
  JSON.stringify({
    host,
    demo,
    demoResettable: session.demoResettable,
    mode: session.mode,
    production,
  }),
);
if (production) console.log("Production origin: write workflows are disabled.");

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  timezoneId: "America/Denver",
  reducedMotion: "reduce",
});
if (cookie) {
  const [name, ...rest] = cookie.split("=");
  await context.addCookies([{ name, value: rest.join("="), url: base }]);
}
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  // The briefing tick can post a stale snapshot revision after an intentional test write; it is unrelated to Time.
  if (message.type() === "error" && !/409 \(Conflict\)/.test(message.text()))
    errors.push(`console: ${message.text()}`);
});
page.on("requestfailed", (request) => {
  if (!request.url().includes("/api/demo-login"))
    errors.push(
      `request: ${request.url()} ${request.failure()?.errorText ?? ""}`,
    );
});

const state = async () =>
  (await context.request.get(base + "/api/state")).json();
let created = null;

try {
  const home = await page.goto(base + "/", { waitUntil: "networkidle" });
  record("app responds", home?.status() === 200, `HTTP ${home?.status()}`);
  record(
    "page has a Helm title",
    /Helm/i.test(await page.title()),
    await page.title(),
  );
  if (base.startsWith("https://")) {
    const securityHeaders = await context.request.get(base + "/api/session");
    const headers = securityHeaders.headers();
    record(
      "security headers",
      Boolean(
        headers["content-security-policy"] &&
          headers["x-frame-options"] &&
          headers["strict-transport-security"],
      ),
      [
        headers["content-security-policy"] ? "CSP" : "",
        headers["x-frame-options"] ? "X-Frame-Options" : "",
        headers["strict-transport-security"] ? "HSTS" : "",
      ]
        .filter(Boolean)
        .join(", "),
    );
  } else {
    console.log("SKIP security headers (plain HTTP target).");
  }
  const ready = await context.request.get(base + "/api/ready");
  record(
    "readiness",
    ready.status() === 200 && (await ready.json()).ok === true,
    `HTTP ${ready.status()}`,
  );

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(base + "/", { waitUntil: "networkidle" });
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: innerWidth,
    }));
    record(
      `no horizontal scroll at ${viewport.width}`,
      metrics.scrollWidth <= metrics.innerWidth + 1,
      `${metrics.scrollWidth}/${metrics.innerWidth}`,
    );
    const visibleControls = await page
      .locator("button, input, a")
      .filter({ visible: true })
      .count()
      .catch(() => 0);
    record(
      `login surface at ${viewport.width}`,
      visibleControls > 0,
      `${visibleControls} visible controls`,
    );
  }

  if (demo) {
    const login = await context.request.post(base + "/api/demo-login", {
      data: { personId },
      headers: { Origin: new URL(base).origin },
    });
    record("demo login", login.status() === 200, `HTTP ${login.status()}`);
  } else if (cookie) {
    record(
      "session cookie accepted",
      Boolean((await state()).currentPersonId),
      "authenticated state",
    );
  } else {
    console.log(
      "SKIP authenticated Time checks — no demo mode and no HELM_COOKIE (read-only origin).",
    );
  }

  const authenticated = Boolean(
    (await state().catch(() => ({}))).currentPersonId,
  );
  if (authenticated) {
    await page.goto(base + "/#/time", { waitUntil: "networkidle" });
    await page
      .getByRole("heading", { name: /Time|My time/, exact: false })
      .first()
      .waitFor();
    record(
      "Time page loads",
      true,
      await page.getByRole("heading").first().innerText(),
    );
    record(
      "timer bar present",
      (await page
        .getByRole("region", { name: "Time tracker", exact: true })
        .count()) === 1,
      'region "Time tracker"',
    );

    if (canWrite) {
      const note = `Live check ${Date.now()}`;
      const addNote = page.getByRole("textbox", {
        name: "What did you work on?",
        exact: true,
      });
      if (await addNote.count()) {
        await addNote.fill(note);
        await page
          .getByRole("textbox", { name: "Duration or time range", exact: true })
          .fill("1:00");
        await page.keyboard.press("Enter");
        await page.waitForTimeout(800);
        let data = await state();
        created = data.timeEntries.find(
          (entry) =>
            entry.note === note && entry.personId === data.currentPersonId,
        );
        record(
          "add an entry",
          Boolean(created),
          created ? `${created.id} ${created.hours}h` : "not saved",
        );
        if (created) {
          const description = page.getByRole("textbox", {
            name: `Description for ${note}`,
            exact: true,
          });
          await description.fill(`${note} edited`);
          await description.press("Enter");
          await page.waitForTimeout(500);
          data = await state();
          record(
            "inline edit saves",
            data.timeEntries.some(
              (entry) =>
                entry.id === created.id && entry.note === `${note} edited`,
            ),
            "note updated",
          );
          await page
            .getByRole("tab", { name: "Timesheet", exact: true })
            .click();
          await page.waitForTimeout(400);
          record(
            "timesheet renders",
            (await page
              .getByRole("region", { name: "Weekly timesheet", exact: true })
              .count()) === 1,
            "weekly timesheet",
          );
          await page.getByRole("tab", { name: "Reports", exact: true }).click();
          await page.waitForTimeout(400);
          record(
            "reports render",
            (await page
              .getByRole("heading", { name: "Time reports", exact: true })
              .count()) === 1,
            "Time reports",
          );
          await page.getByRole("tab", { name: "Entries", exact: true }).click();
          await page.reload({ waitUntil: "networkidle" });
          await page.waitForTimeout(400);
          const row = page
            .getByRole("row")
            .filter({
              has: page.getByRole("textbox", {
                name: `Description for ${note} edited`,
                exact: true,
              }),
            })
            .first();
          await row.waitFor();
          await row
            .getByRole("button", {
              name: `More actions for ${note} edited`,
              exact: true,
            })
            .click();
          await page
            .getByRole("menuitem", { name: "Delete", exact: true })
            .click();
          await page.waitForTimeout(500);
          data = await state();
          record(
            "delete test entry",
            !data.timeEntries.some((entry) => entry.id === created.id),
            "cleanup complete",
          );
          created = null;
        }
      } else {
        record(
          "add an entry",
          false,
          "add row not available (locked week or filtered list)",
        );
      }
    }
  }

  record(
    "no page or console errors",
    errors.length === 0,
    errors.slice(0, 4).join(" | ") || "none",
  );
} catch (error) {
  record("check completed", false, error.message);
} finally {
  if (created) {
    console.log(`Cleanup: deleting test entry ${created.id}`);
    await context.request
      .post(base + "/api/actions", {
        data: {
          action: "time.delete",
          payload: { id: created.id, group: true },
          expectedRevision: (await state().catch(() => ({ revision: 0 })))
            .revision,
          idempotencyKey: crypto.randomUUID(),
        },
        headers: { Origin: new URL(base).origin },
      })
      .catch(() => {});
  }
  await browser.close();
}

const failed = checks.filter((check) => !check.ok);
console.log(
  `\n${checks.length - failed.length}/${checks.length} checks passed${failed.length ? `, ${failed.length} failed` : ""}.`,
);
process.exitCode = failed.length ? 1 : 0;
