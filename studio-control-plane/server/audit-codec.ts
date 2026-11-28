import { gzipSync, gunzipSync } from "node:zlib";

/** Audit TEXT columns accept legacy JSON or this lossless, versioned envelope.
 * The workspace and HTTP payloads remain plain JSON. Do not discard old rows:
 * receipt authorization needs their complete original before-snapshot.
 */
export const AUDIT_SNAPSHOT_PREFIX = "helm-audit:v1:gzip:";
const namespace = "helm-audit:";
const minimumBytes = 4096;
// Larger snapshots remain legacy-compatible plain JSON. This bounds decompression
// independently of the compressed data's own declared size or compression ratio.
const maximumBytes = 128 * 1024 * 1024;

export function encodeAuditSnapshot(json: string): string {
  const bytes = Buffer.from(json, "utf8");
  if (bytes.length < minimumBytes || bytes.length > maximumBytes) return json;
  const encoded = `${AUDIT_SNAPSHOT_PREFIX}${bytes.length}:${gzipSync(bytes, { level: 1 }).toString("base64")}`;
  return Buffer.byteLength(encoded, "utf8") < bytes.length ? encoded : json;
}

export function decodeAuditSnapshot(stored: string): string {
  if (!stored.startsWith(namespace)) return stored;
  if (!stored.startsWith(AUDIT_SNAPSHOT_PREFIX))
    throw new Error("Unsupported audit snapshot encoding");
  const envelope = stored.slice(AUDIT_SNAPSHOT_PREFIX.length);
  const delimiter = envelope.indexOf(":");
  const sizeText = envelope.slice(0, delimiter),
    base64 = envelope.slice(delimiter + 1);
  const size = Number(sizeText);
  if (
    delimiter < 1 ||
    !/^[1-9]\d*$/.test(sizeText) ||
    !Number.isSafeInteger(size) ||
    size < minimumBytes ||
    size > maximumBytes ||
    base64.length === 0 ||
    base64.length > Math.ceil(maximumBytes / 3) * 4 ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  ) {
    throw new Error("Invalid audit snapshot envelope");
  }
  const compressed = Buffer.from(base64, "base64");
  if (compressed.toString("base64") !== base64)
    throw new Error("Invalid audit snapshot base64");
  const bytes = gunzipSync(compressed, { maxOutputLength: size });
  if (bytes.length !== size) throw new Error("Audit snapshot length mismatch");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
}
