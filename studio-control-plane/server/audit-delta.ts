import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";

/** A self-contained, before-relative audit snapshot. This codec is not yet
 * integrated into audit storage; callers must retain the exact before snapshot. */
export const AUDIT_DELTA_PREFIX = "helm-audit:v2:delta:";
const LIMIT = 128 * 1024 * 1024,
  BLOCK = 4096,
  BASE = 31,
  MAX_OPS = 200_000;
type Operation = ["copy", number, number] | ["data", string];
type Delta = {
  before: string;
  after: string;
  size: number;
  operations: Operation[];
};
const hash = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const validHash = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const utf8 = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  if (
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !==
    value
  )
    throw new Error("Audit snapshot is not valid UTF-8 text");
  if (bytes.length > LIMIT)
    throw new Error("Audit snapshot exceeds delta limit");
  return bytes;
};

/** Independently encode an exact after snapshot against its row's before
 * snapshot. Fixed source blocks and rolling target matching keep insertions
 * from invalidating all later matches. Both texts are checked against digests for accidental corruption. */
export function encodeAuditDelta(before: string, after: string): string {
  const source = utf8(before),
    target = utf8(after),
    index = new Map<number, number[]>();
  let power = 1;
  for (let i = 1; i < BLOCK; i++) power = Math.imul(power, BASE);
  const blockHash = (bytes: Buffer, start: number) => {
    let result = 0;
    for (let i = 0; i < BLOCK; i++)
      result = (Math.imul(result, BASE) + bytes[start + i]) | 0;
    return result;
  };
  for (let offset = 0; offset + BLOCK <= source.length; offset += BLOCK) {
    const key = blockHash(source, offset),
      bucket = index.get(key) ?? [];
    if (bucket.length < 32) bucket.push(offset);
    index.set(key, bucket);
  }
  const operations: Operation[] = [];
  let at = 0,
    literal = 0,
    rolling = target.length >= BLOCK ? blockHash(target, 0) : 0;
  while (at + BLOCK <= target.length) {
    let found = -1;
    for (const candidate of index.get(rolling) ?? []) {
      if (
        source
          .subarray(candidate, candidate + BLOCK)
          .equals(target.subarray(at, at + BLOCK))
      ) {
        found = candidate;
        break;
      }
    }
    if (found >= 0) {
      if (at > literal)
        operations.push([
          "data",
          target.subarray(literal, at).toString("base64"),
        ]);
      let length = BLOCK;
      while (
        found + length < source.length &&
        at + length < target.length &&
        source[found + length] === target[at + length]
      )
        length++;
      operations.push(["copy", found, length]);
      at += length;
      literal = at;
      if (at + BLOCK <= target.length) rolling = blockHash(target, at);
    } else {
      const previous = at++;
      if (at + BLOCK <= target.length)
        rolling =
          (Math.imul((rolling - Math.imul(target[previous], power)) | 0, BASE) +
            target[at + BLOCK - 1]) |
          0;
    }
    if (operations.length > MAX_OPS)
      throw new Error("Audit delta has too many operations");
  }
  if (literal < target.length)
    operations.push(["data", target.subarray(literal).toString("base64")]);
  const delta: Delta = {
    before: hash(source),
    after: hash(target),
    size: target.length,
    operations,
  };
  return (
    AUDIT_DELTA_PREFIX +
    gzipSync(Buffer.from(JSON.stringify(delta)), { level: 1 }).toString(
      "base64",
    )
  );
}

/** Recover only against the exact original before snapshot; corrupt or
 * truncated data, invalid references and excessive expansion fail closed. */
export function decodeAuditDelta(before: string, encoded: string): string {
  const source = utf8(before);
  if (!encoded.startsWith(AUDIT_DELTA_PREFIX))
    throw new Error("Unsupported audit delta");
  const base64 = encoded.slice(AUDIT_DELTA_PREFIX.length);
  if (
    !base64 ||
    base64.length > Math.ceil((LIMIT * 2) / 3) * 4 ||
    base64.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  )
    throw new Error("Invalid audit delta encoding");
  const compressed = Buffer.from(base64, "base64");
  if (compressed.toString("base64") !== base64)
    throw new Error("Invalid audit delta encoding");
  const bytes = gunzipSync(compressed, { maxOutputLength: LIMIT * 2 });
  const delta: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  );
  if (!delta || typeof delta !== "object" || Array.isArray(delta))
    throw new Error("Invalid audit delta");
  const { before: expected, after, size, operations } = delta as Partial<Delta>;
  if (
    !validHash(expected) ||
    !validHash(after) ||
    expected !== hash(source) ||
    !Number.isSafeInteger(size) ||
    size! < 0 ||
    size! > LIMIT ||
    !Array.isArray(operations) ||
    operations.length > MAX_OPS ||
    Object.keys(delta).sort().join(",") !== "after,before,operations,size"
  )
    throw new Error("Invalid audit delta metadata");
  const parts: Buffer[] = [];
  let count = 0;
  for (const op of operations) {
    if (!Array.isArray(op)) throw new Error("Invalid audit delta operation");
    let part: Buffer;
    if (
      op[0] === "copy" &&
      op.length === 3 &&
      Number.isSafeInteger(op[1]) &&
      Number.isSafeInteger(op[2]) &&
      op[1] >= 0 &&
      op[2] > 0 &&
      op[1] <= source.length &&
      op[2] <= source.length - op[1]
    )
      part = source.subarray(op[1], op[1] + op[2]);
    else if (
      op[0] === "data" &&
      op.length === 2 &&
      typeof op[1] === "string" &&
      op[1].length % 4 === 0 &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(op[1])
    ) {
      part = Buffer.from(op[1], "base64");
      if (part.toString("base64") !== op[1])
        throw new Error("Invalid audit delta data");
    } else throw new Error("Invalid audit delta operation");
    count += part.length;
    if (count > size!) throw new Error("Audit delta exceeds declared size");
    parts.push(part);
  }
  if (count !== size) throw new Error("Audit delta length mismatch");
  const result = Buffer.concat(parts, count);
  if (hash(result) !== after) throw new Error("Audit delta checksum mismatch");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    result,
  );
}
