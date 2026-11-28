import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { planContactDuplicates } from "../server/crm-deduplication.js";
import {
  applyCrmRecordsAction,
  previewCrmMerge,
} from "../server/crm-records.js";
import {
  promoteStudioSchema,
  validateStudioState,
} from "../server/studio-data.js";
import { encodeAuditSnapshot } from "../server/audit-codec.js";
import { createPreUpgradeBackup } from "../server/pre-upgrade-backup.js";
import { canAccessFinance } from "../shared/permissions.js";
import { visibleCrmRecords } from "../shared/crm-records.js";
import type { StudioState } from "../shared/types.js";

// Operator repair: preview by default, no personal fields in output. The reviewed
// hash and SQLite transaction prevent applying a stale plan. Originals stay intact.
const apply = process.argv.includes("--apply");
const expectedHash = process.argv[process.argv.indexOf("--plan-hash") + 1];
const dbPath = process.env.RADISH_DB_PATH;
if (!dbPath) throw new Error("Set RADISH_DB_PATH explicitly.");
const db = new DatabaseSync(dbPath, { readOnly: !apply });
const fail = (message: string): never => {
  throw new Error(message);
};
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
try {
  if (apply) {
    db.exec("PRAGMA busy_timeout=15000");
    db.exec("BEGIN IMMEDIATE");
  }
  const row = db
    .prepare("SELECT body,revision FROM workspace WHERE id=1")
    .get() as { body: string; revision: number };
  const state = JSON.parse(row.body) as StudioState;
  const plan = planContactDuplicates(state),
    planHash = digest([state.revision, plan]);
  const beforeVisible = visibleCrmRecords(state, "contact").length;
  if (apply && expectedHash !== planHash)
    fail("Duplicate plan changed. Run a fresh preview.");
  if (apply && plan.pairs.length) {
    const bound = new Set(
      (
        db.prepare("SELECT person_id FROM radish_auth_bindings").all() as {
          person_id: string;
        }[]
      ).map((row) => row.person_id),
    );
    const eligible = state.people.filter(
      (person) => canAccessFinance(person) && bound.has(person.id),
    );
    const actor =
      eligible.find((person) => person.id === state.currentPersonId) ??
      (eligible.length === 1 ? eligible[0] : undefined);
    if (!actor)
      fail("Choose an unambiguous active bound owner before applying cleanup.");
    const timestamp = new Date().toISOString();
    for (const pair of plan.pairs) {
      const preview = previewCrmMerge(
        state,
        "contact",
        pair.canonicalId,
        pair.duplicateId,
      );
      applyCrmRecordsAction(
        state,
        actor!,
        "crm.records.alias.merge",
        {
          ...pair,
          kind: "contact",
          expectedRecordsRevision: state.crmRecords?.revision ?? 0,
          canonicalRevision: preview.canonicalRevision,
          duplicateRevision: preview.duplicateRevision,
          previewHash: preview.previewHash,
        },
        fail,
        timestamp,
      );
    }
    promoteStudioSchema(state);
    validateStudioState(state);
    const original = JSON.parse(row.body) as Record<string, unknown>;
    for (const key of new Set([
      ...Object.keys(original),
      ...Object.keys(state),
    ]))
      if (
        !["crmRecords", "schemaVersion"].includes(key) &&
        digest(original[key]) !==
          digest((state as unknown as Record<string, unknown>)[key])
      )
        fail(`Preservation check failed for ${key}.`);
    if (planContactDuplicates(state).pairs.length)
      fail("Cleanup did not reach a stable result.");
    state.revision++;
    if (
      (state.schemaVersion ?? 1) >
      ((JSON.parse(row.body) as StudioState).schemaVersion ?? 1)
    )
      createPreUpgradeBackup(db, "CRM deduplication schema promotion");
    const result = db
      .prepare(
        "UPDATE workspace SET revision=?,body=? WHERE id=1 AND revision=?",
      )
      .run(state.revision, JSON.stringify(state), row.revision);
    if (Number(result.changes) !== 1) fail("Workspace changed during cleanup.");
    db.prepare(
      "INSERT INTO audit_log(id,actor_id,action,revision,created_at,before_body,after_body) VALUES(?,?,?,?,?,?,?)",
    ).run(
      randomUUID(),
      actor!.id,
      "crm.records.deduplicate",
      state.revision,
      timestamp,
      encodeAuditSnapshot(row.body),
      encodeAuditSnapshot(JSON.stringify(state)),
    );
  }
  if (apply) db.exec("COMMIT");
  console.log(
    JSON.stringify({
      mode: apply ? "apply" : "preview",
      planHash,
      revision: state.revision,
      originalRecords: state.contacts?.length ?? 0,
      visibleBefore: beforeVisible,
      merged: apply ? plan.pairs.length : 0,
      proposedMerges: plan.pairs.length,
      visibleAfter: apply
        ? visibleCrmRecords(state, "contact").length
        : beforeVisible - plan.pairs.length,
      reviewGroups: plan.reviewGroups.length,
      originalFieldsAndHistoryPreserved: true,
    }),
  );
} catch (error) {
  if (apply) {
    try {
      db.exec("ROLLBACK");
    } catch {}
  }
  throw error;
} finally {
  db.close();
}
