import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { gzipSync, gunzipSync } from "node:zlib";
import { decodeAuditSnapshot, encodeAuditSnapshot } from "./audit-codec.js";

/**
 * P-03: content-addressed audit snapshots.
 *
 * A workspace snapshot is stored as a small manifest. Every large top-level
 * collection is split at content-defined boundaries into chunks that live once in
 * `audit_chunks`, keyed by the SHA-256 of their exact text. Consecutive snapshots
 * share all unchanged chunks, so a write stores only the few chunks it touched
 * instead of two complete copies of the workspace.
 *
 * Decoding returns the exact original JSON text: snapshots are always produced
 * by JSON.stringify, and JSON.stringify(JSON.parse(text)) reproduces such text.
 * Every chunk is verified against its address. Missing, altered or malformed
 * data fails closed; it is never treated as an empty collection.
 *
 * Legacy plain JSON and `helm-audit:v1:gzip:` rows remain readable unchanged.
 */
export const AUDIT_CAS_PREFIX = "helm-audit:v2:cas:";
const minimumCollection = 64; // smaller arrays stay inline in the manifest
const boundaryMask = 0x3f; // ~64 records per chunk on average
const maximumChunkRecords = 512;
const maximumChunkBytes = 2 * 1024 * 1024;
const maximumSnapshotBytes = 256 * 1024 * 1024;

type Manifest = {
  v: 2;
  bytes: number;
  root: string;
  chunks: Record<string, string[]>;
};
type Memo = { json: string; stored: string; hashes: string[] };

const sha = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("base64url");

export function createAuditStore(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS audit_chunks (hash TEXT PRIMARY KEY, bytes INTEGER NOT NULL, body BLOB NOT NULL)",
  );
  const exists = db.prepare("SELECT 1 FROM audit_chunks WHERE hash=?");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO audit_chunks (hash,bytes,body) VALUES (?,?,?)",
  );
  const select = db.prepare("SELECT bytes,body FROM audit_chunks WHERE hash=?");
  // The previous write's after-snapshot is usually the next write's before-snapshot.
  // A memo hit is reused only after its chunks are confirmed present, because the
  // transaction that wrote them may have rolled back.
  let memo: Memo | undefined;

  function storeChunk(text: string): string {
    const hash = sha(text);
    if (!exists.get(hash))
      insert.run(
        hash,
        Buffer.byteLength(text, "utf8"),
        gzipSync(Buffer.from(text, "utf8"), { level: 1 }),
      );
    return hash;
  }

  function chunkCollection(
    items: unknown[],
    hashes: string[],
    texts: string[],
  ): string[] {
    const result: string[] = [];
    let current: string[] = [],
      bytes = 0;
    const flush = () => {
      if (!current.length) return;
      const hash = storeChunk(`[${current.join(",")}]`);
      result.push(hash);
      hashes.push(hash);
      current = [];
      bytes = 0;
    };
    for (const item of items) {
      const text = JSON.stringify(item) ?? "null"; // JSON.stringify writes null for undefined array members
      texts.push(text);
      current.push(text);
      bytes += text.length;
      // Boundaries depend only on a record's own content, so an insertion or
      // removal changes the chunk around it, not every chunk after it.
      const boundary =
        (createHash("sha1").update(text, "utf8").digest()[0]! &
          boundaryMask) ===
        0;
      if (
        boundary ||
        current.length >= maximumChunkRecords ||
        bytes >= maximumChunkBytes
      )
        flush();
    }
    flush();
    return result;
  }

  function encodeValue(
    json: string,
    value: Record<string, unknown>,
  ): Memo | undefined {
    const root: Record<string, unknown> = {},
      chunks: Record<string, string[]> = {},
      hashes: string[] = [],
      rebuilt: string[] = [];
    for (const [key, item] of Object.entries(value)) {
      if (Array.isArray(item) && item.length >= minimumCollection) {
        const texts: string[] = [];
        root[key] = null;
        chunks[key] = chunkCollection(item, hashes, texts);
        rebuilt.push(`${JSON.stringify(key)}:[${texts.join(",")}]`);
      } else {
        root[key] = item;
        const text = JSON.stringify(item);
        if (text !== undefined) rebuilt.push(`${JSON.stringify(key)}:${text}`);
      }
    }
    // The decoded text is the same serialization; if the caller's object does not
    // serialize to exactly `json`, refuse this format rather than store a lossy row.
    if (`{${rebuilt.join(",")}}` !== json) return undefined;
    const manifest: Manifest = {
      v: 2,
      bytes: Buffer.byteLength(json, "utf8"),
      root: JSON.stringify(root),
      chunks,
    };
    return {
      json,
      stored:
        AUDIT_CAS_PREFIX +
        gzipSync(Buffer.from(JSON.stringify(manifest), "utf8"), {
          level: 6,
        }).toString("base64"),
      hashes,
    };
  }

  /** Encode a snapshot. `value` may be supplied when the caller already holds the parsed object. */
  function encode(json: string, value?: unknown): string {
    if (
      memo &&
      memo.json === json &&
      memo.hashes.every((hash) => exists.get(hash))
    )
      return memo.stored;
    const parsed = value ?? JSON.parse(json);
    // Only plain workspace objects benefit; anything else keeps the v1 format.
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      Buffer.byteLength(json, "utf8") > maximumSnapshotBytes
    )
      return encodeAuditSnapshot(json);
    const encoded = encodeValue(json, parsed as Record<string, unknown>);
    if (!encoded) return encodeAuditSnapshot(json);
    memo = encoded;
    return encoded.stored;
  }

  function readChunk(hash: string): unknown[] {
    const row = select.get(hash) as
      | { bytes: number; body: Uint8Array }
      | undefined;
    if (!row) throw new Error("Audit snapshot chunk is missing");
    if (
      !Number.isSafeInteger(row.bytes) ||
      row.bytes < 2 ||
      row.bytes > maximumChunkBytes * 2
    )
      throw new Error("Invalid audit snapshot chunk");
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(gunzipSync(row.body, { maxOutputLength: row.bytes }));
    if (Buffer.byteLength(text, "utf8") !== row.bytes || sha(text) !== hash)
      throw new Error("Audit snapshot chunk does not match its address");
    const items = JSON.parse(text);
    if (!Array.isArray(items)) throw new Error("Invalid audit snapshot chunk");
    return items;
  }

  function decodeManifest(stored: string): {
    value: Record<string, unknown>;
    bytes: number;
  } {
    const base64 = stored.slice(AUDIT_CAS_PREFIX.length);
    if (
      !base64 ||
      base64.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
    )
      throw new Error("Invalid audit snapshot envelope");
    const manifest = JSON.parse(
      gunzipSync(Buffer.from(base64, "base64"), {
        maxOutputLength: 64 * 1024 * 1024,
      }).toString("utf8"),
    ) as Manifest;
    if (
      manifest?.v !== 2 ||
      typeof manifest.root !== "string" ||
      !manifest.chunks ||
      typeof manifest.chunks !== "object" ||
      !Number.isSafeInteger(manifest.bytes) ||
      manifest.bytes > maximumSnapshotBytes
    )
      throw new Error("Invalid audit snapshot manifest");
    const root = JSON.parse(manifest.root) as Record<string, unknown>;
    if (!root || typeof root !== "object" || Array.isArray(root))
      throw new Error("Invalid audit snapshot manifest");
    for (const [key, hashes] of Object.entries(manifest.chunks)) {
      if (
        !Object.hasOwn(root, key) ||
        root[key] !== null ||
        !Array.isArray(hashes) ||
        hashes.some(
          (hash) =>
            typeof hash !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(hash),
        )
      )
        throw new Error("Invalid audit snapshot manifest");
      root[key] = hashes.flatMap(readChunk);
    }
    return { value: root, bytes: manifest.bytes };
  }

  /** Decode any stored audit snapshot (legacy plain JSON, v1 gzip or v2 content-addressed). */
  function decode(stored: string): string {
    if (!stored.startsWith(AUDIT_CAS_PREFIX))
      return decodeAuditSnapshot(stored);
    const { value, bytes } = decodeManifest(stored);
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json, "utf8") !== bytes)
      throw new Error("Audit snapshot length mismatch");
    return json;
  }

  return { encode, decode };
}
export type AuditStore = ReturnType<typeof createAuditStore>;

/** Row-aware decoding for tools that open a database directly. */
export function decodeAuditRow(db: DatabaseSync, stored: string): string {
  return stored.startsWith(AUDIT_CAS_PREFIX)
    ? createAuditStore(db).decode(stored)
    : decodeAuditSnapshot(stored);
}
