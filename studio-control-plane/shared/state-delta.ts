import type { StudioState } from "./types.js";

export interface StateDelta {
  baseRevision: number;
  revision: number;
  serverTime: string;
  changed: Partial<StudioState>;
  removedKeys?: (keyof StudioState)[];
}

export interface DeltaActionResponse {
  delta: StateDelta;
  receipt: import("./types.js").Receipt;
  serverTime?: string;
}

/** Compute a top-level collection delta between two projected StudioState
 * snapshots. Unchanged top-level arrays/objects are omitted from the wire
 * payload so routine saves transfer only the slices that actually changed. */
export function computeStateDelta(
  before: StudioState,
  after: StudioState,
  serverTime: string,
): StateDelta {
  const changed: Record<string, unknown> = {};
  const removedKeys: (keyof StudioState)[] = [];
  const beforeRec = before as unknown as Record<string, unknown>;
  const afterRec = after as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)]);

  for (const key of keys) {
    if (key === "serverTime" || key === "revision") continue;
    const prev = beforeRec[key];
    const next = afterRec[key];
    if (next === undefined) {
      if (prev !== undefined) removedKeys.push(key as keyof StudioState);
      continue;
    }
    if (prev === next) continue;
    if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(next))
      continue;
    changed[key] = next;
  }

  return {
    baseRevision: before.revision,
    revision: after.revision,
    serverTime,
    changed: changed as Partial<StudioState>,
    ...(removedKeys.length ? { removedKeys } : {}),
  };
}

/** Apply a StateDelta onto the client's current StudioState, preserving exact
 * referential identity for every unchanged collection. Returns null if the
 * client's base revision does not match (caller should fall back to refresh). */
export function applyStateDelta(
  current: StudioState,
  delta: StateDelta,
): StudioState | null {
  if (current.revision !== delta.baseRevision) return null;
  const next = {
    ...current,
    ...delta.changed,
    revision: delta.revision,
    serverTime: delta.serverTime,
  } as Record<string, unknown>;
  if (delta.removedKeys) {
    for (const key of delta.removedKeys) delete next[key as string];
  }
  return next as unknown as StudioState;
}

/** Structural sharing for full StudioState snapshots: reuse the previous
 * reference for any top-level collection whose serialized content is identical.
 * Prevents selector consumers from re-rendering when unrelated slices change. */
export function shareUnchangedCollections(
  previous: StudioState | null,
  next: StudioState,
): StudioState {
  if (!previous) return next;
  const prevRec = previous as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;
  let reused = false;
  const merged: Record<string, unknown> = { ...nextRec };
  for (const key of Object.keys(nextRec)) {
    if (key === "revision" || key === "serverTime") continue;
    const prevVal = prevRec[key];
    const nextVal = nextRec[key];
    if (prevVal === nextVal || prevVal === undefined || nextVal === undefined)
      continue;
    if (
      typeof prevVal === "object" &&
      typeof nextVal === "object" &&
      JSON.stringify(prevVal) === JSON.stringify(nextVal)
    ) {
      merged[key] = prevVal;
      reused = true;
    }
  }
  return reused ? (merged as unknown as StudioState) : next;
}
