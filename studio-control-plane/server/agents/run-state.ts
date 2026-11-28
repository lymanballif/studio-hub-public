import type { AgentRunStatus } from "../../shared/agent-runs.js";

/** Run status is persisted separately from the provider and effect ledgers.
 * Those ledgers still decide whether a retry or a result is safe. */
export type AgentRunEvent =
  | { type: "claim" }
  | { type: "retry" }
  | { type: "finish"; status: Exclude<AgentRunStatus, "queued" | "running"> }
  | { type: "restore"; externalOutcomeUncertain: boolean };

const finishTargets: Record<AgentRunStatus, readonly AgentRunStatus[]> = {
  queued: ["failed", "blocked", "paused", "uncertain", "cancelled"],
  running: [
    "waiting-review",
    "succeeded",
    "failed",
    "blocked",
    "paused",
    "uncertain",
    "cancelled",
  ],
  "waiting-review": ["succeeded", "uncertain", "cancelled"],
  failed: ["uncertain", "cancelled"],
  blocked: ["uncertain", "cancelled"],
  paused: ["uncertain", "cancelled"],
  uncertain: ["uncertain", "cancelled"],
  cancelled: [],
  succeeded: [],
};

/** Invalid transitions indicate a programming error, not a user-facing validation.
 * Authorization, leases, retry budgets, and external dispatch guards are checked
 * by the caller in the same transaction as the persisted transition. */
export function transitionAgentRun(
  from: AgentRunStatus,
  event: AgentRunEvent,
): AgentRunStatus {
  if (event.type === "claim" && (from === "queued" || from === "running"))
    return "running";
  if (
    event.type === "retry" &&
    ["running", "failed", "blocked", "paused"].includes(from)
  )
    return "queued";
  if (event.type === "finish" && finishTargets[from].includes(event.status))
    return event.status;
  if (
    event.type === "restore" &&
    !["succeeded", "failed", "cancelled"].includes(from)
  ) {
    return event.externalOutcomeUncertain ? "uncertain" : "paused";
  }
  throw new Error(`Invalid agent run transition: ${from} via ${event.type}`);
}
