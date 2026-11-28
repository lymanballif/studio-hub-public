import type { DatabaseSync } from "node:sqlite";
import type { StudioState } from "../shared/types.js";
import { OPPORTUNITY_CLOSE_DATE_SCHEMA_VERSION } from "../shared/schema-versions.js";
import { relationshipDate } from "../shared/relationships.js";
import { decodeAuditRow } from "./audit-store.js";

const decided = new Set(["Won", "Lost", "Declined", "Abandoned"]);

/** The server owns decision dates. Stage edits and unrelated saves never date a legacy outcome. */
export function recordOpportunityCloseDates(
  state: StudioState,
  previous: ReadonlyMap<string, string>,
  now: Date,
) {
  for (const opportunity of state.opportunities) {
    if (previous.get(opportunity.id) === opportunity.lifecycle) continue;
    if (decided.has(opportunity.lifecycle))
      opportunity.closedOn = relationshipDate(
        now.toISOString(),
        state.studio.timezone,
      );
    else if (opportunity.closedOn !== undefined) opportunity.closedOn = null;
  }
}

/** Recover only actual, audited outcome changes. Import timestamps and offer
 * authorizations do not establish when a sales decision happened. Audit history
 * stays immutable; absent or unreadable evidence remains unknown in Finance. */
export function backfillOpportunityCloseDates(
  db: DatabaseSync,
  state: StudioState,
  sourceSchemaVersion = state.schemaVersion ?? 1,
) {
  if (sourceSchemaVersion >= OPPORTUNITY_CLOSE_DATE_SCHEMA_VERSION) return;
  const pending = new Map(
    state.opportunities
      .filter((o) => decided.has(o.lifecycle) && o.closedOn === undefined)
      .map((o) => [o.id, o]),
  );
  let recovered = 0;
  if (pending.size) {
    const rows = db.prepare(
      "SELECT created_at,before_body,after_body FROM audit_log WHERE action IN ('opportunity.update','opportunity.convert','opportunity.win','proposal.win') ORDER BY revision DESC LIMIT 5000",
    );
    for (const raw of rows.iterate()) {
      if (!pending.size) break;
      const row = raw as {
        created_at: string;
        before_body: string;
        after_body: string;
      };
      try {
        const before = JSON.parse(
          decodeAuditRow(db, row.before_body),
        ) as StudioState;
        const after = JSON.parse(
          decodeAuditRow(db, row.after_body),
        ) as StudioState;
        const previous = new Map(
          before.opportunities.map((o) => [o.id, o.lifecycle]),
        );
        for (const opportunity of after.opportunities) {
          const current = pending.get(opportunity.id),
            prior = previous.get(opportunity.id);
          if (!current || !prior || prior === opportunity.lifecycle) continue;
          if (
            current.lifecycle === opportunity.lifecycle &&
            Number.isFinite(Date.parse(row.created_at))
          ) {
            current.closedOn = relationshipDate(
              row.created_at,
              state.studio.timezone,
            );
            recovered++;
          }
          pending.delete(opportunity.id);
        }
      } catch {
        // This row may contain a reopen or newer decision for any pending record.
        // Do not fall through to an older, potentially superseded outcome.
        break;
      }
    }
  }
  if (recovered)
    state.schemaVersion = Math.max(
      state.schemaVersion ?? 1,
      OPPORTUNITY_CLOSE_DATE_SCHEMA_VERSION,
    );
}
