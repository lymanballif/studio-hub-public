import { randomUUID } from "node:crypto";
import type { Person, StudioState } from "../shared/types.js";
import {
  canManageGovernmentBids,
  type GovernmentBid,
} from "../shared/government-bids.js";
import { bidTransition } from "../shared/editorial-state-machine.js";
import {
  bidCreateSchema,
  bidMoveSchema,
  bidRecordSchema,
  bidUpdateSchema,
  validateBid,
} from "./government-bid-schemas.js";
import { friendlyMessage } from "./validation-messages.js";
type Fail = (message: string, status?: number) => never;
export function authorizeGovernmentBidReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  fail: Fail,
) {
  if (!action.startsWith("government-bid.")) return false;
  if (!canManageGovernmentBids(actor))
    fail(
      "An internal Partner or Operations person with financial access is required to manage government bids",
      403,
    );
  if (
    action !== "government-bid.create" &&
    !state.governmentBids?.some((bid) => bid.id === payload.id)
  )
    fail("Government bid not found", 404);
  return true;
}
export function applyGovernmentBidAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (!action.startsWith("government-bid.")) return null;
  authorizeGovernmentBidReplay(
    state,
    actor,
    action,
    (raw as Record<string, unknown>) ?? {},
    fail,
  );
  const schema =
    action === "government-bid.create"
      ? bidCreateSchema
      : action === "government-bid.update"
        ? bidUpdateSchema
        : action === "government-bid.move"
          ? bidMoveSchema
          : null;
  if (!schema) fail("Unknown government bid action", 400);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) fail(friendlyMessage(parsed.error.issues));
  const input = parsed.data;
  const bids = state.governmentBids ?? [];
  const at = now.toISOString();
  const previous =
    "id" in input
      ? (bids.find((bid) => bid.id === input.id) ??
        fail("Government bid not found", 404))
      : undefined;
  if (
    previous &&
    "expectedBidRevision" in input &&
    input.expectedBidRevision !== previous.revision
  )
    fail(
      "This bid changed while you were editing. Close and reopen it to load the latest saved bid.",
      409,
    );
  if (!previous && bids.length >= 2000)
    fail("The government pipeline has reached 2,000 bids");
  let candidate: GovernmentBid;
  if (previous) {
    const {
      id: _,
      expectedBidRevision: __,
      beforeId: ___,
      afterId: ____,
      ...patch
    } = input as zMovePatch;
    if (!Object.keys(patch).length)
      fail("Provide at least one field to update");
    candidate = {
      ...previous,
      ...patch,
      updatedAt: at,
      revision: previous.revision + 1,
    };
  } else
    candidate = {
      ...input,
      ownerId: "ownerId" in input ? (input.ownerId ?? null) : actor.id,
      currency: state.studio.currency,
      id: randomUUID(),
      createdAt: at,
      updatedAt: at,
      revision: 1,
    } as GovernmentBid;
  candidate = bidRecordSchema.parse(candidate);
  validateBid(candidate, state, fail);
  // Preserve historical attribution when a teammate later leaves or becomes external.
  // Only newly assigned people must currently be active internal team members.
  const newAssignments = [
    ...(candidate.ownerId !== previous?.ownerId ? [candidate.ownerId] : []),
    ...candidate.contributorIds.filter(
      (id) => !previous?.contributorIds.includes(id),
    ),
  ];
  for (const memberId of newAssignments) {
    if (!memberId) continue;
    const member = state.people.find((person) => person.id === memberId);
    if (!member || member.type === "Contractor")
      fail("Choose an internal team member for this bid");
    if (member.active === false) fail("Choose an active team member");
  }
  let next = previous
    ? bids.map((bid) => (bid.id === previous.id ? candidate : bid))
    : [candidate, ...bids];
  if (action === "government-bid.move") {
    const transition = bidTransition(candidate, "move");
    if (!transition.ok) return fail(transition.message, transition.status);
    const { beforeId, afterId } = input as zMovePatch;
    if (beforeId && afterId) fail("Choose one destination anchor");
    const anchorId = beforeId ?? afterId;
    const anchor = anchorId
      ? next.find((bid) => bid.id === anchorId)
      : undefined;
    if (
      anchorId &&
      (!anchor ||
        anchor.id === candidate.id ||
        anchor.stage !== candidate.stage ||
        anchor.lifecycle !== "Open")
    )
      fail("The destination changed. Refresh the board and try again.", 409);
    next = next.filter((bid) => bid.id !== candidate.id);
    const position = anchor
      ? next.findIndex((bid) => bid.id === anchor.id) + (afterId ? 1 : 0)
      : next.length;
    next.splice(position, 0, candidate);
  }
  state.governmentBids = next;
  state.schemaVersion = Math.max(state.schemaVersion ?? 1, 7);
  return {
    result: { id: candidate.id },
    projectId: null,
    text: `${previous ? "Updated" : "Created"} government bid: ${candidate.name}`,
    audience: "finance" as const,
  };
}
type zMovePatch = Partial<GovernmentBid> & {
  id: string;
  expectedBidRevision: number;
  beforeId?: string | null;
  afterId?: string | null;
};
