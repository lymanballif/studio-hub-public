import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AgentRunStatus } from "../../shared/agent-runs.js";
import { transitionAgentRun } from "./run-state.js";
import { dispatchTransition, effectTransition } from "./ledger-state.js";

/** Restore never revives standing authority or dispatches old queued work. */
export function pauseRestoredAgentExecution(
  db: DatabaseSync,
  now = new Date(),
) {
  const exists = (name: string) =>
    !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(name);
  if (exists("agent_execution_meta"))
    db.prepare("UPDATE agent_execution_meta SET epoch=? WHERE id=1").run(
      randomUUID(),
    );
  if (exists("agent_grants"))
    db.prepare("UPDATE agent_grants SET revoked_at=COALESCE(revoked_at,?)").run(
      now.getTime(),
    );
  if (!exists("helm_agent_runs")) return;
  const hasProviderLedger = exists("helm_agent_provider_dispatches");
  if (hasProviderLedger)
    db.prepare(
      "UPDATE helm_agent_provider_dispatches SET status=?,error_code='AGENT_PROVIDER_RESTORE_UNCERTAIN' WHERE status='dispatching'",
    ).run(dispatchTransition("dispatching", { type: "interrupt" }));
  const hasToolLedger = exists("helm_agent_tool_turns");
  if (hasToolLedger)
    db.prepare(
      "UPDATE helm_agent_tool_turns SET status=?,error_code='AGENT_PROVIDER_RESTORE_UNCERTAIN' WHERE status='dispatching'",
    ).run(dispatchTransition("dispatching", { type: "interrupt" }));
  const rows = db
    .prepare(
      "SELECT id,body,status FROM helm_agent_runs WHERE status NOT IN ('succeeded','failed','cancelled')",
    )
    .all() as { id: string; body: string; status: AgentRunStatus }[];
  for (const row of rows) {
    const body = JSON.parse(row.body) as Record<string, unknown>;
    const external =
      (hasProviderLedger &&
        db
          .prepare(
            "SELECT 1 FROM helm_agent_provider_dispatches WHERE run_id=? AND status IN ('uncertain','late')",
          )
          .get(row.id)) ||
      (hasToolLedger &&
        db
          .prepare(
            "SELECT 1 FROM helm_agent_tool_turns WHERE run_id=? AND status IN ('uncertain','late')",
          )
          .get(row.id));
    const status = transitionAgentRun(row.status, {
      type: "restore",
      externalOutcomeUncertain: !!external,
    });
    body.error = external
      ? {
          code: "AGENT_PROVIDER_RESTORE_UNCERTAIN",
          message:
            "An external request may have executed before restore. It will not be sent again.",
        }
      : {
          code: "AGENT_RUN_RESTORE_PAUSED",
          message:
            "Backup restored. Create a new delegation and review a fresh run before continuing.",
        };
    db.prepare(
      "UPDATE helm_agent_runs SET status=?,body=?,updated_at=?,lease_owner=NULL,lease_until=NULL,fence=fence+1 WHERE id=?",
    ).run(status, JSON.stringify(body), now.getTime(), row.id);
    if (exists("helm_agent_run_steps"))
      db.prepare(
        "UPDATE helm_agent_run_steps SET status=?,error=? WHERE run_id=? AND status NOT IN ('succeeded','failed','cancelled')",
      ).run(status, JSON.stringify(body.error), row.id);
    if (exists("helm_agent_effects"))
      db.prepare(
        "UPDATE helm_agent_effects SET status=? WHERE run_id=? AND status IN ('pending','executing')",
      ).run(effectTransition("pending", "cancel"), row.id);
    if (exists("helm_agent_run_events"))
      db.prepare(
        "INSERT INTO helm_agent_run_events(id,run_id,created_at,type,message) VALUES(?,?,?,?,?)",
      ).run(
        randomUUID(),
        row.id,
        now.getTime(),
        status,
        external
          ? "Restored external request remains uncertain and will not be redispatched."
          : "Restored work is paused; previous grants and execution leases are invalid.",
      );
  }
}
