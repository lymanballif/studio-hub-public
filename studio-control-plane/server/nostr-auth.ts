import { createHash } from "node:crypto";
import type express from "express";
import type { Person, StudioState } from "../shared/types.js";

const P = BigInt(
  "0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f",
);
const N = BigInt(
  "0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141",
);
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const THREE = BigInt(3);
const SEVEN = BigInt(7);

type Point = { x: bigint; y: bigint } | null;

function mod(value: bigint, modulo = P) {
  const result = value % modulo;
  return result >= ZERO ? result : result + modulo;
}

function pow(base: bigint, exponent: bigint) {
  let result = ONE;
  let factor = mod(base);
  let power = exponent;
  while (power > ZERO) {
    if (power % TWO === ONE) result = mod(result * factor);
    factor = mod(factor * factor);
    power /= TWO;
  }
  return result;
}

function inverse(value: bigint) {
  return pow(value, P - TWO);
}

function addPoints(left: Point, right: Point): Point {
  if (!left) return right;
  if (!right) return left;
  if (left.x === right.x) {
    if (mod(left.y + right.y) === ZERO) return null;
    const slope = mod((THREE * left.x * left.x) * inverse(TWO * left.y));
    const x = mod(slope * slope - TWO * left.x);
    return { x, y: mod(slope * (left.x - x) - left.y) };
  }
  const slope = mod((right.y - left.y) * inverse(right.x - left.x));
  const x = mod(slope * slope - left.x - right.x);
  return { x, y: mod(slope * (left.x - x) - left.y) };
}

function multiply(point: NonNullable<Point>, scalar: bigint): Point {
  let result: Point = null;
  let current: Point = point;
  let remaining = scalar;
  while (remaining > ZERO) {
    if (remaining % TWO === ONE) result = addPoints(result, current);
    current = addPoints(current, current);
    remaining /= TWO;
  }
  return result;
}

const GENERATOR = {
  x: BigInt(
    "0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  ),
  y: BigInt(
    "0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8",
  ),
};

function sha256Hex(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function taggedHash(tag: string, value: Buffer) {
  const tagHash = createHash("sha256").update(tag).digest();
  return createHash("sha256").update(tagHash).update(tagHash).update(value).digest();
}

function liftX(x: bigint): NonNullable<Point> | null {
  if (x >= P) return null;
  const ySquared = mod(pow(x, THREE) + SEVEN);
  const y = pow(ySquared, (P + ONE) / BigInt(4));
  if (pow(y, TWO) !== ySquared) return null;
  return { x, y: y % TWO === ZERO ? y : P - y };
}

function verifySchnorr(signatureHex: string, publicKeyHex: string, messageHex: string) {
  if (!/^[0-9a-f]{128}$/.test(signatureHex)) return false;
  if (!/^[0-9a-f]{64}$/.test(publicKeyHex)) return false;
  if (!/^[0-9a-f]{64}$/.test(messageHex)) return false;
  const r = BigInt(`0x${signatureHex.slice(0, 64)}`);
  const s = BigInt(`0x${signatureHex.slice(64)}`);
  if (r >= P || s >= N) return false;
  const point = liftX(BigInt(`0x${publicKeyHex}`));
  if (!point) return false;
  const challenge = BigInt(
    `0x${taggedHash(
      "BIP0340/challenge",
      Buffer.concat([
        Buffer.from(signatureHex.slice(0, 64), "hex"),
        Buffer.from(publicKeyHex, "hex"),
        Buffer.from(messageHex, "hex"),
      ]),
    ).toString("hex")}`,
  ) % N;
  const result = addPoints(
    multiply(GENERATOR, s),
    multiply(point, N - challenge),
  );
  return !!result && result.y % TWO === ZERO && result.x === r;
}

function eventId(event: {
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}) {
  return sha256Hex(
    JSON.stringify([
      0,
      event.pubkey,
      event.created_at,
      event.kind,
      event.tags,
      event.content,
    ]),
  );
}

function configuredActors() {
  const entries = new Map<string, string>();
  for (const entry of (process.env.STUDIO_NOSTR_ACTORS ?? "").split(",")) {
    const [pubkey, target] = entry.trim().split(":", 2).map((part) => part.trim());
    if (/^[0-9a-f]{64}$/.test(pubkey) && target)
      entries.set(pubkey, target.toLowerCase());
  }
  return entries;
}

function allowedProxyHosts() {
  const hosts = new Set<string>();
  for (const value of (process.env.STUDIO_ALLOWED_ORIGINS ?? "").split(",")) {
    try {
      hosts.add(new URL(value.trim()).host);
    } catch {}
  }
  return hosts;
}

function loopbackHost(host: string) {
  return /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(:\d+)?$/.test(host);
}

function actorTarget(request: express.Request, event: {
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}) {
  const method = event.tags.find((tag) => tag[0] === "method")?.[1];
  if (method !== request.method.toUpperCase()) return null;
  const rawUrl = event.tags.find((tag) => tag[0] === "u")?.[1];
  if (!rawUrl) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const requestTarget = request.originalUrl || request.url;
  const signedTarget = `${url.pathname}${url.search}`;
  if (
    signedTarget !== requestTarget &&
    signedTarget !== `/studio-api${requestTarget}`
  )
    return null;
  const host = request.headers.host;
  const development = process.env.NODE_ENV !== "production";
  if (
    url.host !== host &&
    !(development && loopbackHost(url.host)) &&
    !allowedProxyHosts().has(url.host)
  )
    return null;
  if (!["GET", "HEAD"].includes(request.method)) {
    const payload = event.tags.find((tag) => tag[0] === "payload")?.[1];
    const body = request.body === undefined ? "" : JSON.stringify(request.body);
    if (!payload || payload !== sha256Hex(body)) return null;
  }
  return configuredActors().get(event.pubkey) ?? null;
}

/** Resolve a Buzz-signed NIP-98-style identity proof to its configured studio person. */
export function buzzIdentityActor(
  request: express.Request,
  state: StudioState,
  now: Date,
): Person | null {
  const header = request.headers["x-buzz-identity"];
  const encoded = Array.isArray(header) ? header[0] : header;
  if (!encoded || encoded.length > 20000) return null;
  let event: {
    id?: unknown;
    pubkey?: unknown;
    created_at?: unknown;
    kind?: unknown;
    tags?: unknown;
    content?: unknown;
    sig?: unknown;
  };
  try {
    event = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (
    typeof event.id !== "string" ||
    typeof event.pubkey !== "string" ||
    typeof event.created_at !== "number" ||
    event.kind !== 27235 ||
    !Array.isArray(event.tags) ||
    typeof event.content !== "string" ||
    typeof event.sig !== "string" ||
    Math.abs(now.getTime() / 1000 - event.created_at) > 300
  )
    return null;
  const tags = event.tags.filter(
    (tag): tag is string[] =>
      Array.isArray(tag) && tag.every((part) => typeof part === "string"),
  );
  if (tags.length !== event.tags.length) return null;
  if (!configuredActors().has(event.pubkey)) return null;
  const candidate = {
    pubkey: event.pubkey,
    created_at: event.created_at,
    kind: 27235,
    tags,
    content: event.content,
  };
  const id = eventId(candidate);
  if (event.id !== id || !verifySchnorr(event.sig, event.pubkey, id))
    return null;
  const target = actorTarget(request, candidate);
  if (!target) return null;
  return (
    state.people.find(
      (person) =>
        person.active !== false &&
        (person.id === target || person.email?.toLowerCase() === target),
    ) ?? null
  );
}
