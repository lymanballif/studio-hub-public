import { isClosedOpportunityLifecycle } from "./relationships.js";
import type { Opportunity } from "./types.js";

type Patch = {
  stage?: Opportunity["stage"];
  lifecycle?: Opportunity["lifecycle"];
  closeReason?: Opportunity["closeReason"];
  reopenReason?: string;
  expectedOpportunityRevision?: number;
};
type Result =
  | { ok: true; stageChanged: boolean; clearClose: boolean }
  | { ok: false; message: string };

/** Stage and lifecycle are independent. Outcome corrections remain supported. */
export function opportunityTransition(
  previous: Opportunity | null,
  patch: Patch,
): Result {
  const closed = (value: Opportunity["lifecycle"] | undefined) =>
    !!value && isClosedOpportunityLifecycle(value);
  if (
    previous &&
    patch.lifecycle &&
    !closed(patch.lifecycle) &&
    closed(previous.lifecycle) &&
    !patch.reopenReason?.trim()
  )
    return {
      ok: false,
      message: "Record a reason to reopen this opportunity.",
    };
  if (
    previous &&
    patch.lifecycle !== undefined &&
    patch.lifecycle !== previous.lifecycle &&
    patch.expectedOpportunityRevision === undefined
  )
    return {
      ok: false,
      message: "Reopen the opportunity before changing its status.",
    };
  if (
    closed(patch.lifecycle) &&
    (!previous || previous.lifecycle !== patch.lifecycle) &&
    !patch.closeReason
  )
    return {
      ok: false,
      message: "Choose a reason for closing this opportunity.",
    };
  if (
    previous &&
    closed(previous.lifecycle) &&
    patch.closeReason === null &&
    !(patch.lifecycle && !closed(patch.lifecycle))
  )
    return { ok: false, message: "Keep a reason on a closed opportunity." };
  return {
    ok: true,
    stageChanged:
      !!previous && patch.stage !== undefined && patch.stage !== previous.stage,
    clearClose:
      !!previous &&
      !!patch.lifecycle &&
      patch.lifecycle !== previous.lifecycle &&
      !closed(patch.lifecycle),
  };
}
