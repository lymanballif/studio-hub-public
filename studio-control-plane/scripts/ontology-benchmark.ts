/** Synthetic, read-only measurements. Run: node --import tsx scripts/ontology-benchmark.ts
 * Emits one JSON object. No database, network/provider calls, or timing gates. */
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { makeSeed } from "../server/seed.js";
import { migrateStudioState } from "../server/studio-data.js";
import { visibleState } from "../server/domain.js";
import { queryOntology } from "../server/ontology/query.js";
import { projectContext } from "../server/ontology/project-context.js";
import { ontologyVersion } from "../server/ontology/registry.js";

const repetitions = 5;
const round = (value: number) => Math.round(value * 1000) / 1000;
function measure<T>(operation: () => T) {
  operation(); // One untimed warm-up per role and operation.
  const durations: number[] = [];
  let result: T | undefined;
  for (let iteration = 0; iteration < repetitions; iteration++) {
    const began = performance.now();
    result = operation();
    durations.push(performance.now() - began);
  }
  const sorted = durations.slice().sort((a, b) => a - b);
  return {
    result: result!,
    timing: {
      samples: durations.map(round),
      minMs: round(sorted[0]!),
      medianMs: round(sorted[Math.floor(sorted.length / 2)]!),
      maxMs: round(sorted.at(-1)!),
      meanMs: round(
        durations.reduce((sum, value) => sum + value, 0) / durations.length,
      ),
    },
  };
}
function syntheticFixture(assignmentCount: number) {
  const state = migrateStudioState(makeSeed());
  state.studio.id = "synthetic-ontology-benchmark";
  const scopedProject = state.projects.find((item) => item.id === "pr-common")!;
  const hiddenProject = state.projects.find((item) => item.id === "pr-sora")!;
  const scopedTemplate = state.assignments.find(
    (item) => item.projectId === scopedProject.id,
  )!;
  const hiddenTemplate = state.assignments.find(
    (item) => item.projectId === hiddenProject.id,
  )!;
  state.assignments = Array.from({ length: assignmentCount }, (_, index) => {
    const permitted = index % 2 === 0;
    return {
      ...(permitted ? scopedTemplate : hiddenTemplate),
      id: `synthetic-benchmark-${String(index).padStart(6, "0")}`,
      title: `Synthetic assignment ${index}`,
      description: "",
      blocker: "",
      status: "In progress" as const,
      remainingHours: 1,
      remainingUpdatedAt: `${state.studio.today}T12:00:00Z`,
      comments: [],
    };
  });
  state.reviews = []; // Baseline measures assignment traversal, not an invented review history.
  state.timeEntries = [];
  state.agreements = [];
  state.workCoverage = [];
  return {
    state,
    scopedProject,
    partner: state.people.find((person) => person.id === "p-maya")!,
    contractor: state.people.find((person) => person.id === "p-robin")!,
  };
}

const measurements = [1000, 10_000].flatMap((assignmentCount) => {
  const { state, scopedProject, partner, contractor } =
    syntheticFixture(assignmentCount);
  const before = JSON.stringify(state);
  return [partner, contractor].map((actor) => {
    const permittedAssignmentIds = new Set(
      visibleState(state, actor).assignments.map((item) => item.id),
    );
    const queryInput = {
      type: "Assignment",
      select: ["id", "title", "projectId", "remainingHours"],
      filter: [{ property: "remainingHours", op: "gt", value: 0 }],
      orderBy: [{ property: "dueDate", direction: "asc" }],
      include: [{ link: "maker", select: ["id", "name"], limit: 1 }],
      limit: 100,
    };
    const query = measure(() => queryOntology(state, actor, queryInput));
    const context = measure(() =>
      projectContext(state, actor, scopedProject.id, { limit: 20 }),
    );
    assert(
      query.result.data.every((row) => permittedAssignmentIds.has(row.ref.id)),
      "Query must stay within role scope",
    );
    assert.equal(context.result.assignments.total, assignmentCount / 2);
    assert.equal(
      context.result.remainingEffort.knownHours,
      assignmentCount / 2,
    );
    assert.equal(context.result.assignments.items.length, 20);
    assert.equal(context.result.assignments.truncated, true);
    assert.equal(
      query.result.data.length,
      Math.min(100, permittedAssignmentIds.size),
    );
    if (actor.type === "Contractor") {
      assert.equal(permittedAssignmentIds.size, assignmentCount / 2);
      assert(
        query.result.data.every(
          (row) => row.properties.projectId === scopedProject.id,
        ),
      );
      assert.equal("commercialCoverage" in context.result, false);
    }
    assert.equal(
      JSON.stringify(state),
      before,
      "Read benchmarks cannot alter the synthetic fixture",
    );
    return {
      assignmentCount,
      role:
        actor.type === "Contractor" ? "scoped-contractor" : "financial-partner",
      visibleAssignments: permittedAssignmentIds.size,
      query: {
        ...query.timing,
        returned: query.result.data.length,
        truncated: query.result.truncated,
        serializedBytes: Buffer.byteLength(JSON.stringify(query.result)),
      },
      projectContext: {
        ...context.timing,
        visibleAssignments: context.result.assignments.total,
        returned: context.result.assignments.items.length,
        truncated: context.result.assignments.truncated,
        serializedBytes: Buffer.byteLength(JSON.stringify(context.result)),
      },
      scopeAssertionsPassed: true,
      sourceUnchanged: true,
    };
  });
});
process.stdout.write(
  JSON.stringify(
    {
      benchmark: "helm-ontology-read-synthetic",
      ontologyVersion,
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
      },
      repetitions,
      warmupsPerMeasurement: 1,
      units: "milliseconds",
      timingGates: false,
      limitations: [
        "In-process synthetic state; no HTTP, concurrent traffic, network, provider or production database.",
        "Ten thousand total assignments split equally between one contractor-visible project and one hidden project.",
        "No reviews, coverage records, or time entries in the scale fixture; separate correctness tests cover those semantics.",
        "Measurements are host-dependent observations, not service latency guarantees.",
      ],
      measurements,
    },
    null,
    2,
  ) + "\n",
);
