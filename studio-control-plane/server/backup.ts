import { pauseRestoredAgentExecution } from "./agents/restore.js";
import { createPreUpgradeBackup } from "./pre-upgrade-backup.js";
import { encodeAuditSnapshot } from "./audit-codec.js";
import {
  referenceEvidence,
  reconcileReferences,
  type RegistryEvidence,
} from "./work-references.js";
import { DatabaseSync, backup } from "node:sqlite";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { migrateStudioState } from "./studio-data.js";

type Manifest = {
  format: "radish-sqlite-backup";
  version: 1;
  createdAt: string;
  sha256: string;
  revision: number;
  studio: string;
};
const digest = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
function inspect(database: DatabaseSync) {
  const check = database.prepare("PRAGMA integrity_check").get() as {
    integrity_check: string;
  };
  if (check.integrity_check !== "ok")
    throw new Error("SQLite integrity check failed.");
  const row = database
    .prepare("SELECT revision,body FROM workspace WHERE id=1")
    .get() as { revision: number; body: string } | undefined;
  if (!row) throw new Error("This file has no Helm workspace.");
  const state = migrateStudioState(JSON.parse(row.body));
  const attachments = state.assignments.flatMap((task) =>
    (task.comments ?? []).flatMap((comment) => comment.attachments ?? []),
  );
  if (attachments.length) {
    const table = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='task_attachment_blobs'",
      )
      .get();
    if (!table) throw new Error("Task attachment storage is missing.");
    const lookup = database.prepare(
      "SELECT length(body) AS size FROM task_attachment_blobs WHERE id=?",
    );
    for (const item of attachments) {
      const row = lookup.get(item.id) as { size: number } | undefined;
      if (!row || row.size !== item.size)
        throw new Error("A task attachment is missing or incomplete.");
    }
  }
  if (
    !state.studio?.name ||
    !Array.isArray(state.people) ||
    state.revision !== row.revision
  )
    throw new Error("Workspace metadata is inconsistent.");
  return { revision: row.revision, studio: String(state.studio.name) };
}

async function reserveDestination(destination: string) {
  // Stale journals must never be applied to a newly restored database.
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      await lstat(destination + suffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    throw new Error(
      "The destination or one of its SQLite sidecar files already exists. Choose a new path.",
    );
  }
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const reserved = await open(destination, "wx", 0o600);
  await reserved.close();
}

/** SQLite's online backup includes committed WAL pages without copying a live file. */
export async function createBackup(
  sourcePath: string,
  destinationPath: string,
): Promise<Manifest> {
  const source = resolve(sourcePath),
    destination = resolve(destinationPath);
  if (source === destination)
    throw new Error("Choose a different backup path.");
  await reserveDestination(destination);
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(source, { readOnly: true });
    inspect(database);
    await backup(database, destination);
    await chmod(destination, 0o600);
    const copied = new DatabaseSync(destination, { readOnly: true });
    let metadata: ReturnType<typeof inspect>;
    try {
      metadata = inspect(copied);
    } finally {
      copied.close();
    }
    const manifest: Manifest = {
      format: "radish-sqlite-backup",
      version: 1,
      createdAt: new Date().toISOString(),
      sha256: await digest(destination),
      ...metadata,
    };
    await writeFile(
      destination + ".manifest.json",
      JSON.stringify(manifest, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    return manifest;
  } catch (error) {
    await rm(destination, { force: true });
    throw error;
  } finally {
    database?.close();
  }
}

/** Restore only into a new file, leaving the live database and backup untouched. */
export async function restoreBackup(
  backupPath: string,
  destinationPath: string,
  options?: { latestEvidence?: RegistryEvidence },
) {
  const source = resolve(backupPath),
    destination = resolve(destinationPath);
  if (source === destination)
    throw new Error("Restore into a new database path.");
  const manifest = JSON.parse(
    await readFile(source + ".manifest.json", "utf8"),
  ) as Manifest;
  if (
    manifest.format !== "radish-sqlite-backup" ||
    manifest.version !== 1 ||
    manifest.sha256 !== (await digest(source))
  )
    throw new Error("The backup checksum or manifest is invalid.");
  await reserveDestination(destination);
  let database: DatabaseSync | undefined;
  try {
    const original = new DatabaseSync(source, { readOnly: true });
    try {
      inspect(original);
      await backup(original, destination);
    } finally {
      original.close();
    }
    database = new DatabaseSync(destination);
    const tables = database
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as { name: string }[];
    // Restoring data must not revive sessions or unconsumed account invitations.
    for (const table of [
      "sessions",
      "session",
      "verification",
      "radish_access_tokens",
      "helm_password_resets",
      "helm_mail_outbox",
      "helm_agent_tokens",
      "helm_agent_pairings",
      "helm_change_sets",
      "helm_assistant_run_requests",
    ]) {
      if (tables.some((row) => row.name === table))
        database.exec(`DELETE FROM "${table}"`);
    }
    const result = inspect(database);
    const inlineAgentSessions = tables.some(
      (row) => row.name === "helm_inline_agent_sessions",
    );
    database.exec("BEGIN EXCLUSIVE");
    try {
      pauseRestoredAgentExecution(database);
      if (inlineAgentSessions)
        database
          .prepare(
            "UPDATE helm_inline_agent_sessions SET state='idle' WHERE state='working'",
          )
          .run();
      const row = database
        .prepare("SELECT body FROM workspace WHERE id=1")
        .get() as { body: string };
      const raw = JSON.parse(row.body);
      if (!raw.workReferenceRegistry) {
        if (!raw.studio.id)
          throw new Error(
            "This legacy backup has no verified studio identity. Keep it staged for operator identity recovery.",
          );
        raw.workReferenceRegistry = {
          studioId: raw.studio.id,
          counters: { project: 0, deliverable: 0, task: 0, agreement: 0 },
          entries: [],
          clientCodes: [],
          manifest: [],
          recovery: {
            requiresReferenceReconciliation: true,
            operationId: randomUUID(),
            sourceBackup: manifest.sha256,
            restoredAt: new Date().toISOString(),
            cutoff:
              options?.latestEvidence?.exportedAt ?? new Date().toISOString(),
          },
        };
      }
      const state = migrateStudioState(raw);
      const previous = state.workReferenceRegistry!.recovery,
        evidence = options?.latestEvidence;
      if (
        evidence &&
        (evidence.format !== "helm-reference-evidence" ||
          evidence.studioId !== state.studio.id ||
          !Number.isFinite(Date.parse(evidence.exportedAt)) ||
          Date.parse(evidence.exportedAt) > Date.now())
      )
        throw new Error(
          "Planned restore evidence must come from this studio and a valid recovery cutoff",
        );
      state.workReferenceRegistry!.recovery = {
        requiresReferenceReconciliation: true,
        operationId: randomUUID(),
        sourceBackup: manifest.sha256,
        restoredAt: new Date().toISOString(),
        cutoff: previous?.requiresReferenceReconciliation
          ? previous.cutoff
          : (evidence?.exportedAt ?? new Date().toISOString()),
        sourceRevision: previous?.sourceRevision ?? state.revision,
        ...(evidence
          ? {
              plannedEvidenceHash: createHash("sha256")
                .update(JSON.stringify(evidence))
                .digest("hex"),
            }
          : {}),
      };
      database
        .prepare("UPDATE workspace SET body=? WHERE id=1")
        .run(JSON.stringify(state));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    database.close();
    database = undefined;
    await chmod(destination, 0o600);
    return {
      ...result,
      sessionsRevoked: true,
      requiresReferenceReconciliation: true,
    };
  } catch (error) {
    database?.close();
    database = undefined;
    await rm(destination, { force: true });
    throw error;
  } finally {
    database?.close();
  }
}

/** Operator-only evidence export. Use the latest trustworthy database, with service stopped before activation of a restored path. */
export function exportReferenceEvidence(databasePath: string) {
  const db = new DatabaseSync(resolve(databasePath), { readOnly: true });
  try {
    inspect(db);
    const row = db.prepare("SELECT body FROM workspace WHERE id=1").get() as {
      body: string;
    };
    const raw = JSON.parse(row.body);
    if (!raw.workReferenceRegistry)
      throw new Error(
        "Migrate and review the latest studio reference manifest before exporting allocation evidence",
      );
    return referenceEvidence(migrateStudioState(raw));
  } finally {
    db.close();
  }
}
export function reconcileReferenceRecovery(
  databasePath: string,
  evidence: RegistryEvidence,
  operator: string,
) {
  if (!operator.trim())
    throw new Error("An identified recovery operator is required");
  const db = new DatabaseSync(resolve(databasePath));
  try {
    db.exec("BEGIN IMMEDIATE");
    const row = db.prepare("SELECT body FROM workspace WHERE id=1").get() as {
      body: string;
    };
    const before = row.body,
      state = migrateStudioState(JSON.parse(before)),
      migrationChanged = JSON.stringify(state) !== before,
      pending =
        state.workReferenceRegistry?.recovery?.requiresReferenceReconciliation;
    const receipt = reconcileReferences(state, evidence, operator);
    if (pending) {
      state.revision++;
      const after = JSON.stringify(state);
      if (
        migrationChanged ||
        (state.schemaVersion ?? 1) >
          ((JSON.parse(before) as { schemaVersion?: number }).schemaVersion ??
            1)
      )
        createPreUpgradeBackup(db, "reference recovery migration");
      db.prepare("UPDATE workspace SET revision=?,body=? WHERE id=1").run(
        state.revision,
        after,
      );
      db.prepare(
        "INSERT INTO audit_log(id,actor_id,action,revision,created_at,before_body,after_body) VALUES(?,?,?,?,?,?,?)",
      ).run(
        state.workReferenceRegistry!.recovery!.operationId,
        operator,
        "references.reconcile",
        state.revision,
        receipt!.reconciledAt,
        encodeAuditSnapshot(before),
        encodeAuditSnapshot(after),
      );
    }
    db.exec("COMMIT");
    return receipt;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}
