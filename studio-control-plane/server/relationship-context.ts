import type { Contact } from "../shared/crm.js";
import type { Organization, Person, StudioState } from "../shared/types.js";
import { canAccessFinance } from "../shared/permissions.js";
import {
  assertOperationalReviewRoom,
  operationalReview,
  safeWorkflowText,
} from "./operational-review.js";

type Fail = (message: string, status?: number) => never;
export function validateRelationshipPatch(
  state: StudioState,
  actor: Person,
  input: Record<string, unknown>,
  fail: Fail,
  collection: "organizations" | "contacts",
  record?: Organization | Contact,
): void {
  if (input.relationshipOwnerId) {
    const owner = state.people.find((p) => p.id === input.relationshipOwnerId);
    if (!owner || owner.active === false || owner.type !== "Employee")
      fail("Choose an active internal relationship owner.");
  }
  if (
    ["relationshipNotes", "nextFollowUp"].some(
      (key) => key in input && safeWorkflowText(input[key]),
    )
  )
    assertOperationalReviewRoom(state, [{ collection, id: record?.id }]);
  if (record && !canAccessFinance(actor))
    for (const key of ["relationshipNotes", "nextFollowUp"] as const) {
      if (
        key in input &&
        record[key] &&
        operationalReview(state, collection, record)?.fields[key] !==
          record[key]
      )
        fail(
          "This relationship context needs Partner review before it can be replaced.",
          409,
        );
    }
}
