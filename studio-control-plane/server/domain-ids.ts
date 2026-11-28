import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

// Ordinary commands retain random IDs. A server-owned prepared plan supplies a
// private seed so its validation and commit allocate the exact same identities.
const allocations = new AsyncLocalStorage<{ seed: string; next: number }>();
export function domainId(): string {
  const scope = allocations.getStore();
  if (!scope) return randomUUID();
  const bytes = createHash("sha256")
    .update(`${scope.seed}:${scope.next++}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
export function withPreparedIds<T>(seed: string, work: () => T): T {
  return allocations.run({ seed, next: 0 }, work);
}
