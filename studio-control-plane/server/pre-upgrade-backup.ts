import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

type Workspace = { revision: number; body: string };
export type PreUpgradeManifest = {
  format: "helm-pre-upgrade-backup";
  version: 1;
  createdAt: string;
  reason: string;
  revision: number;
  schemaVersion: number;
  workspaceSha256: string;
  sha256: string;
};
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function fileHash(path: string) {
  const fd = openSync(path, "r"),
    hasher = createHash("sha256"),
    buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      hasher.update(buffer.subarray(0, n));
    }
    return hasher.digest("hex");
  } finally {
    closeSync(fd);
  }
}
function syncFile(path: string) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function mainPath(db: DatabaseSync) {
  const rows = db.prepare("PRAGMA database_list").all() as {
    name: string;
    file: string;
  }[];
  return rows.find((row) => row.name === "main")?.file ?? "";
}
function rawWorkspace(db: DatabaseSync): Workspace {
  const row = db
    .prepare("SELECT revision,body FROM workspace WHERE id=1")
    .get() as Workspace | undefined;
  if (
    !row ||
    typeof row.body !== "string" ||
    !Number.isSafeInteger(row.revision)
  )
    throw new Error("Pre-upgrade backup requires a readable workspace row.");
  const body = JSON.parse(row.body) as { revision?: unknown };
  if (body.revision !== row.revision)
    throw new Error(
      "Pre-upgrade backup requires matching workspace revisions.",
    );
  return row;
}
function integrity(db: DatabaseSync) {
  const rows = db.prepare("PRAGMA integrity_check").all() as {
    integrity_check: string;
  }[];
  if (rows.length !== 1 || rows[0].integrity_check !== "ok")
    throw new Error("Pre-upgrade backup failed the SQLite integrity check.");
}
const quoteIdentifier = (name: string) => '"' + name.replace(/"/g, '""') + '"';
function logicalFingerprint(db: DatabaseSync): string {
  // Only persisted definitions and values are compared. VACUUM may change page
  // layout and SQLite's internal schema cookie, neither of which carries records.
  const digest = createHash("sha256");
  const value = (item: unknown) => {
    let tag: string, data: Buffer;
    if (item === null) {
      tag = "n";
      data = Buffer.alloc(0);
    } else if (typeof item === "string") {
      tag = "s";
      data = Buffer.from(item, "utf8");
    } else if (typeof item === "bigint") {
      tag = "i";
      data = Buffer.from(item.toString());
    } else if (typeof item === "number") {
      tag = "f";
      data = Buffer.alloc(8);
      data.writeDoubleBE(item);
    } else if (item instanceof Uint8Array) {
      tag = "b";
      data = Buffer.from(item);
    } else
      throw new Error("Unsupported SQLite value in pre-upgrade comparison.");
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(data.length));
    digest.update(tag).update(length).update(data);
  };
  const record = (row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    value(BigInt(keys.length));
    for (const key of keys) {
      value(key);
      value(row[key]);
    }
  };
  for (const pragma of [
    "user_version",
    "application_id",
    "encoding",
    "auto_vacuum",
    "page_size",
  ]) {
    value(pragma);
    record(db.prepare(`PRAGMA ${pragma}`).get() as Record<string, unknown>);
  }
  const objects = db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name,tbl_name,sql",
    )
    .all() as Array<{
    type: string;
    name: string;
    tbl_name: string;
    sql: string | null;
  }>;
  for (const object of objects) record(object);
  const tableInfo = db
    .prepare("SELECT name,wr,type FROM pragma_table_list WHERE schema='main'")
    .all() as Array<{ name: string; wr: number; type: string }>;
  const tableByName = new Map(tableInfo.map((table) => [table.name, table]));
  for (const table of objects.filter((object) => object.type === "table")) {
    if (!table.sql || /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(table.sql))
      throw new Error(
        "A virtual or uninspectable SQLite table prevents safe pre-upgrade backup verification.",
      );
    const info = tableByName.get(table.name);
    if (!info || info.type !== "table")
      throw new Error(
        "A SQLite table could not be inspected for pre-upgrade backup verification.",
      );
    const columns = db
      .prepare("SELECT name,pk,hidden FROM pragma_table_xinfo(?)")
      .all(table.name) as Array<{ name: string; pk: number; hidden: number }>;
    if (!columns.length || columns.some((column) => column.hidden === 1))
      throw new Error("A SQLite table has uninspectable columns.");
    const names = new Set(columns.map((column) => column.name.toLowerCase()));
    let query: string;
    if (info.wr) {
      const keys = columns
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk);
      if (!keys.length)
        throw new Error("A SQLite table has no inspectable ordering key.");
      query = `SELECT * FROM ${quoteIdentifier(table.name)} ORDER BY ${keys.map((key) => quoteIdentifier(key.name)).join(",")}`;
    } else {
      const rowid = ["rowid", "_rowid_", "oid"].find(
        (alias) => !names.has(alias),
      );
      if (!rowid)
        throw new Error("A SQLite table hides all implicit rowid aliases.");
      let alias = "__helm_backup_rowid__";
      while (names.has(alias.toLowerCase())) alias += "_";
      query = `SELECT ${rowid} AS ${quoteIdentifier(alias)}, * FROM ${quoteIdentifier(table.name)} ORDER BY ${rowid}`;
    }
    value(table.name);
    const statement = db.prepare(query);
    statement.setReadBigInts(true);
    for (const row of statement.iterate() as Iterable<Record<string, unknown>>)
      record(row);
    value("end-table");
  }
  return digest.digest("hex");
}
/** Must run before any writes in the locked transaction. */
export function verifySnapshotMatchesLockedSource(
  source: DatabaseSync,
  path: string,
): void {
  const copy = new DatabaseSync(path, { readOnly: true });
  try {
    if (logicalFingerprint(source) !== logicalFingerprint(copy))
      throw new Error(
        "Pre-upgrade snapshot differs from the locked source database.",
      );
  } finally {
    copy.close();
  }
}
function safeDirectory(path: string) {
  let created = false;
  try {
    mkdirSync(path, { mode: 0o700 });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  )
    throw new Error(
      "Pre-upgrade backup directory must be an owner-only directory.",
    );
  if (created) {
    const parent = openSync(dirname(path), "r");
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
  }
}
/** The caller must hold BEGIN IMMEDIATE (or EXCLUSIVE) through the subsequent
 * workspace commit. A second read-only SQLite connection takes a consistent
 * snapshot of committed pages, including WAL, without seeing staged writes.
 * In-memory databases have no durable source to back up. */
export function createPreUpgradeBackup(
  db: DatabaseSync,
  reason: string,
  at = new Date(),
): string | null {
  const source = mainPath(db);
  if (!source) return null;
  const directory = join(
    dirname(source),
    `${basename(source)}.pre-upgrade-backups`,
  );
  safeDirectory(directory);
  const stem = `${at.toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`,
    destination = join(directory, `${stem}.sqlite`),
    manifestPath = destination + ".manifest.json";
  let reserved = false,
    manifestCreated = false;
  try {
    const reserve = openSync(destination, "wx", 0o600);
    reserved = true;
    try {
      fchmodSync(reserve, 0o600);
    } finally {
      closeSync(reserve);
    }
    const original = new DatabaseSync(source, { readOnly: true });
    let expected: Workspace;
    try {
      expected = rawWorkspace(original);
      original.prepare("VACUUM INTO ?").run(destination);
    } finally {
      original.close();
    }
    const copy = new DatabaseSync(destination, { readOnly: true });
    try {
      integrity(copy);
      const restored = rawWorkspace(copy);
      if (
        restored.revision !== expected.revision ||
        restored.body !== expected.body
      )
        throw new Error(
          "Pre-upgrade backup workspace differs from the committed original.",
        );
    } finally {
      copy.close();
    }
    verifySnapshotMatchesLockedSource(db, destination);
    syncFile(destination);
    const body = JSON.parse(expected.body) as { schemaVersion?: unknown },
      manifest: PreUpgradeManifest = {
        format: "helm-pre-upgrade-backup",
        version: 1,
        createdAt: at.toISOString(),
        reason,
        revision: expected.revision,
        schemaVersion:
          typeof body.schemaVersion === "number" ? body.schemaVersion : 1,
        workspaceSha256: hash(expected.body),
        sha256: fileHash(destination),
      };
    const fd = openSync(manifestPath, "wx", 0o600);
    manifestCreated = true;
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify(manifest, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const dir = openSync(directory, "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    return destination;
  } catch (error) {
    if (manifestCreated)
      try {
        unlinkSync(manifestPath);
      } catch {}
    if (reserved)
      try {
        unlinkSync(destination);
      } catch {}
    throw new Error(
      "Pre-upgrade backup failed; no workspace upgrade was committed.",
      { cause: error },
    );
  }
}
/** Verify a snapshot without invoking a potentially incompatible schema reader. */
export function verifyPreUpgradeBackup(path: string): PreUpgradeManifest {
  const manifest = JSON.parse(
    readFileSync(path + ".manifest.json", "utf8"),
  ) as PreUpgradeManifest;
  if (
    manifest.format !== "helm-pre-upgrade-backup" ||
    manifest.version !== 1 ||
    manifest.sha256 !== fileHash(path)
  )
    throw new Error("Pre-upgrade backup checksum or manifest is invalid.");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    integrity(db);
    const row = rawWorkspace(db);
    if (
      row.revision !== manifest.revision ||
      hash(row.body) !== manifest.workspaceSha256
    )
      throw new Error(
        "Pre-upgrade backup workspace does not match its manifest.",
      );
    return manifest;
  } finally {
    db.close();
  }
}

/** Restore the verified snapshot file only into a new path. The result intentionally
 * retains every account/session and must be handled as a private recovery copy. */
export function restorePreUpgradeBackup(
  source: string,
  destination: string,
): PreUpgradeManifest {
  const manifest = verifyPreUpgradeBackup(source);
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    try {
      lstatSync(destination + suffix);
      throw new Error(
        "The restore destination or a SQLite sidecar already exists.",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  let src: number | undefined,
    dst: number | undefined,
    created = false;
  try {
    src = openSync(source, "r");
    dst = openSync(destination, "wx", 0o600);
    created = true;
    fchmodSync(dst, 0o600);
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(src, buffer, 0, buffer.length, null);
      if (!n) break;
      let offset = 0;
      while (offset < n) offset += writeSync(dst, buffer, offset, n - offset);
    }
    fsyncSync(dst);
    closeSync(dst);
    dst = undefined;
    closeSync(src);
    src = undefined;
    if (fileHash(destination) !== manifest.sha256)
      throw new Error("Restored backup checksum mismatch.");
    const db = new DatabaseSync(destination, { readOnly: true });
    try {
      integrity(db);
      const row = rawWorkspace(db);
      if (
        row.revision !== manifest.revision ||
        hash(row.body) !== manifest.workspaceSha256
      )
        throw new Error("Restored workspace does not match its manifest.");
    } finally {
      db.close();
    }
    const dir = openSync(dirname(destination), "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    return manifest;
  } catch (error) {
    if (dst !== undefined) closeSync(dst);
    if (src !== undefined) closeSync(src);
    if (created)
      try {
        unlinkSync(destination);
      } catch {}
    throw error;
  }
}
