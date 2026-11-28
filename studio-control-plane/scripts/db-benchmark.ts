/** Reproducible, destructive-only-to-its-own-temporary-directory SQLite/API benchmark.
 * Run: node --import tsx scripts/db-benchmark.ts --output docs/qa/db-baseline.json
 * This command cannot accept a database path and never opens the studio database.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createApp } from "../server/app.js";
import { makeSeed } from "../server/seed.js";
import { visibleState } from "../server/domain.js";
import {
  migrateStudioState,
  validateStudioState,
} from "../server/studio-data.js";
import { AUDIT_SNAPSHOT_PREFIX } from "../server/audit-codec.js";
import { AUDIT_CAS_PREFIX, decodeAuditRow } from "../server/audit-store.js";

const args = process.argv.slice(2),
  input: Record<string, string> = {};
for (let i = 0; i < args.length; i += 2) {
  if (!["--samples", "--output", "--label"].includes(args[i]!) || !args[i + 1])
    throw new Error(
      "Use --samples <5..100>, --label <name>, --output <JSON file>; database paths are not accepted",
    );
  input[args[i]!] = args[i + 1]!;
}
const samples = Number(input["--samples"] ?? 30);
assert(Number.isInteger(samples) && samples >= 5 && samples <= 100);
const warmup = 5,
  origin = "http://127.0.0.1:5187";
const percentile = (numbers: number[], p: number) =>
  Number(
    [...numbers]
      .sort((a, b) => a - b)
      [
        Math.min(numbers.length - 1, Math.ceil(numbers.length * p) - 1)
      ]!.toFixed(3),
  );
const summarize = (numbers: number[]) => ({
  samples: numbers.length,
  p50Ms: percentile(numbers, 0.5),
  p95Ms: percentile(numbers, 0.95),
  maxMs: percentile(numbers, 1),
});
async function measure(
  work: () => unknown | Promise<unknown>,
  count = samples,
) {
  const values: number[] = [];
  for (let index = 0; index < warmup + count; index++) {
    const start = performance.now();
    await work();
    if (index >= warmup) values.push(performance.now() - start);
  }
  return summarize(values);
}
const report: any = {
  label: input["--label"] ?? "current",
  createdAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
  },
  method: {
    samples,
    warmup,
    storage: "Temporary local SQLite file; WAL; synchronous=FULL",
    api: "Real Better Auth account, loopback HTTP, Accept-Encoding: identity, complete response body and JSON parsing included",
    records:
      "Each size has N assignments and N saved time entries over six synthetic projects",
    concurrency:
      "Eight unique writes from one revision: one commit, seven conflicts, then explicit current-revision retries; duplicate retry receipts checked",
    limits:
      "Local hardware and loopback, not remote/browser latency; six projects/six people and little prior activity history; one credential-overlap observation is not a percentile",
  },
  sizes: [],
};
for (const size of [1000, 10000]) {
  const directory = mkdtempSync(join(tmpdir(), "helm-db-benchmark-")),
    dbPath = join(directory, "synthetic.sqlite");
  const instance = createApp({
    demo: false,
    dbPath,
    baseURL: origin,
    authSecret: randomUUID() + randomUUID(),
    trustedProxies: [],
    staticDir: join(directory, "no-static"),
  });
  await instance.ready;
  const server = instance.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  let cookie = "";
  async function request(path: string, body?: unknown) {
    const response = await fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "Accept-Encoding": "identity",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const header of response.headers.getSetCookie())
      cookie = header.split(";")[0]!;
    const payload = await response.json();
    return {
      status: response.status,
      body: payload,
      bytes: Number(response.headers.get("content-length")),
    };
  }
  try {
    const owner = {
      name: "Synthetic Benchmark Owner",
      email: "benchmark@example.test",
      password: randomUUID() + randomUUID(),
    };
    assert.equal(
      (
        await request("/api/setup/bootstrap", {
          token: instance.account!.createBootstrapToken().token,
          ...owner,
          studioName: "Disposable Benchmark",
          timezone: "America/Denver",
          currency: "USD",
        })
      ).status,
      200,
    );
    assert.equal((await request("/api/auth/sign-in/email", owner)).status, 200);
    const initial = instance.read(),
      seed = migrateStudioState(makeSeed());
    seed.demo = false;
    seed.revision = initial.revision;
    seed.studio = {
      ...seed.studio,
      id: initial.studio.id,
      name: "Disposable Benchmark",
    };
    Object.assign(seed.people[0]!, {
      name: owner.name,
      email: owner.email,
      active: true,
    });
    const originalAssignments = seed.assignments,
      originalTimes = seed.timeEntries;
    seed.assignments = Array.from({ length: size }, (_, i) => ({
      ...originalAssignments[i % originalAssignments.length]!,
      id: `bench-assignment-${i}`,
      status: "In progress" as const,
      version: 0,
      remainingHours: 2,
      blocker: "",
    }));
    seed.reviews = [];
    seed.timeEntries = Array.from({ length: size }, (_, i) => ({
      ...originalTimes[i % originalTimes.length]!,
      id: `bench-time-${i}`,
      assignmentId: null,
    }));
    validateStudioState(seed);
    const serialized = JSON.stringify(seed);
    instance.db
      .prepare("UPDATE workspace SET revision=?,body=? WHERE id=1")
      .run(seed.revision, serialized);
    instance.db
      .prepare("UPDATE radish_auth_bindings SET person_id=?")
      .run(seed.people[0]!.id);
    const pragmas = {
      journalMode: (instance.db.prepare("PRAGMA journal_mode").get() as any)
        .journal_mode,
      synchronous: (instance.db.prepare("PRAGMA synchronous").get() as any)
        .synchronous,
      autoCheckpointPages: (
        instance.db.prepare("PRAGMA wal_autocheckpoint").get() as any
      ).wal_autocheckpoint,
    };
    assert.equal(pragmas.journalMode, "wal");
    assert.equal(
      pragmas.synchronous,
      2,
      "Benchmarks must keep FULL durability",
    );
    report.environment.sqlite = (
      instance.db.prepare("SELECT sqlite_version() version").get() as any
    ).version;
    const actor = seed.people[0]!,
      select = instance.db.prepare("SELECT body FROM workspace WHERE id=1");
    const sqlRead = await measure(() => select.get()),
      jsonParse = await measure(() => JSON.parse(serialized)),
      workspaceRead = await measure(() => instance.read()),
      projection = await measure(() => visibleState(seed, actor));
    const session = await measure(async () => {
      const result = await request("/api/session");
      assert.equal(result.status, 200);
      assert.equal(result.body.authenticated, true);
    });
    let stateResponseBytes = 0,
      actionResponseBytes = 0;
    const state = await measure(async () => {
      const result = await request("/api/state");
      assert.equal(result.status, 200);
      assert.equal(result.body.assignments.length, size);
      stateResponseBytes = result.bytes;
    });
    let revision = seed.revision,
      index = 0;
    const action = await measure(async () => {
      const result = await request("/api/actions", {
        action: "assignment.update",
        payload: {
          id: "bench-assignment-0",
          blocker: `Synthetic benchmark update ${index++}`,
        },
        expectedRevision: revision,
        idempotencyKey: randomUUID(),
      });
      assert.equal(result.status, 200);
      revision = result.body.state.revision;
      actionResponseBytes = result.bytes;
    });
    const startRevision = revision,
      prefix = randomUUID();
    const envelopes = Array.from({ length: 8 }, (_, i) => ({
      action: "activity.note",
      payload: { projectId: "pr-forma", text: `${prefix}-${i}` },
      expectedRevision: startRevision,
      idempotencyKey: randomUUID(),
    }));
    const start = performance.now(),
      batch = await Promise.all(
        envelopes.map((body) => request("/api/actions", body)),
      ),
      initialBatchMs = performance.now() - start;
    assert.equal(batch.filter((result) => result.status === 200).length, 1);
    assert.equal(batch.filter((result) => result.status === 409).length, 7);
    revision = startRevision + 1;
    for (let i = 0; i < batch.length; i++) {
      if (batch[i]!.status !== 409) continue;
      const retry = await request("/api/actions", {
        ...envelopes[i],
        expectedRevision: revision,
      });
      assert.equal(retry.status, 200);
      revision = retry.body.state.revision;
    }
    const successful = batch.findIndex((result) => result.status === 200),
      receipt = batch[successful]!.body.receipt.id;
    const retries = await Promise.all(
      Array.from({ length: 4 }, () =>
        request("/api/actions", envelopes[successful]),
      ),
    );
    assert(
      retries.every(
        (result) => result.status === 200 && result.body.receipt.id === receipt,
      ),
    );
    const final = instance.read();
    assert.equal(final.revision, startRevision + 8);
    assert.equal(
      final.activities.filter((item) => item.text.startsWith(prefix)).length,
      8,
    );
    const counts = {
      receipts: (
        instance.db.prepare("SELECT count(*) n FROM receipts").get() as any
      ).n,
      auditRecords: (
        instance.db.prepare("SELECT count(*) n FROM audit_log").get() as any
      ).n,
    };
    const auditBytes = instance.db
      .prepare(
        "SELECT sum(length(CAST(before_body AS BLOB))) beforeBytes,sum(length(CAST(after_body AS BLOB))) afterBytes FROM audit_log",
      )
      .get() as { beforeBytes: number; afterBytes: number };
    let auditLogicalBefore = 0,
      auditLogicalAfter = 0,
      compressedAuditSnapshots = 0;
    for (const row of instance.db
      .prepare("SELECT before_body,after_body FROM audit_log")
      .iterate() as Iterable<{ before_body: string; after_body: string }>) {
      auditLogicalBefore += Buffer.byteLength(
        decodeAuditRow(instance.db, row.before_body),
      );
      auditLogicalAfter += Buffer.byteLength(
        decodeAuditRow(instance.db, row.after_body),
      );
      compressedAuditSnapshots +=
        Number(
          row.before_body.startsWith(AUDIT_SNAPSHOT_PREFIX) ||
            row.before_body.startsWith(AUDIT_CAS_PREFIX),
        ) +
        Number(
          row.after_body.startsWith(AUDIT_SNAPSHOT_PREFIX) ||
            row.after_body.startsWith(AUDIT_CAS_PREFIX),
        );
    }
    const bytes = {
      workspace: Buffer.byteLength(serialized),
      stateResponse: stateResponseBytes,
      actionResponse: actionResponseBytes,
      auditBefore: auditBytes.beforeBytes,
      auditAfter: auditBytes.afterBytes,
      auditChunks: (
        instance.db
          .prepare("SELECT coalesce(sum(length(body)),0) n FROM audit_chunks")
          .get() as any
      ).n,
      auditLogicalBefore,
      auditLogicalAfter,
      database: statSync(dbPath).size,
      wal: statSync(dbPath + "-wal").size,
    };
    const overlapped = await Promise.all(
      [
        [
          "credentialCheck",
          "/api/auth/sign-in/email",
          {
            email: owner.email,
            password: "An intentionally incorrect synthetic password",
          },
        ],
        ["state", "/api/state"],
        ["ready", "/api/ready"],
      ].map(async ([name, path, body]) => {
        const start = performance.now(),
          result = await request(path as string, body);
        return {
          name,
          status: result.status,
          elapsedMs: Number((performance.now() - start).toFixed(3)),
        };
      }),
    );
    assert.deepEqual(
      overlapped.map((result) => result.status),
      [401, 200, 200],
    );
    report.sizes.push({
      assignments: size,
      timeEntries: size,
      projects: seed.projects.length,
      pragmas,
      bytes,
      auditEncoding: {
        compressedSnapshots: compressedAuditSnapshots,
        plainSnapshots: counts.auditRecords * 2 - compressedAuditSnapshots,
        storedToLogicalRatio: Number(
          (
            (auditBytes.beforeBytes + auditBytes.afterBytes) /
            (auditLogicalBefore + auditLogicalAfter)
          ).toFixed(4),
        ),
      },
      metrics: {
        sqlRead,
        jsonParse,
        workspaceRead,
        projection,
        session,
        state,
        action,
      },
      concurrency: {
        requests: 8,
        initialSuccess: 1,
        initialConflicts: 7,
        explicitRetries: 7,
        finalRevisionDelta: 8,
        notes: 8,
        duplicateRetries: 4,
        initialBatchMs: Number(initialBatchMs.toFixed(3)),
      },
      overlappedCredentialCheck: overlapped,
      counts,
    });
    console.error(
      `Measured ${size} synthetic assignments: state p95 ${state.p95Ms}ms; action p95 ${action.p95Ms}ms; no lost writes.`,
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    instance.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
const serialized = JSON.stringify(report, null, 2) + "\n";
if (input["--output"]) {
  const destination = resolve(input["--output"]);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, serialized);
}
console.log(serialized);
