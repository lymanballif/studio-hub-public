import { randomUUID } from "node:crypto";
import { canAccessFinance } from "../shared/permissions.js";
import type {
  AssistantComponent,
  AssistantNativeComponentKind,
} from "../shared/assistant-components.js";
import type { Person, StudioState } from "../shared/types.js";
import { parseReferences, resolveWork } from "../shared/work-references.js";
import { DomainError } from "./domain.js";

type Context = {
  message: string;
  route?: string;
  projectId?: string;
  assignmentId?: string;
  opportunityId?: string;
  aliases?: Record<string, string>;
};
/** Only call with the actor's visibleState, including for model-selected components. Opening one never writes. */
export function assistantComponent(
  kind: AssistantNativeComponentKind,
  state: StudioState,
  actor: Person,
  context: Context,
): AssistantComponent {
  const id = randomUUID();
  const [page, recordId] = (context.route ?? "").split("?")[0]!.split("/");
  if (kind === "time-tracker") {
    const references = parseReferences(context.message);
    const resolved = references.length
      ? resolveWork(state, context.message, {
          kind: "task",
          aliases: context.aliases,
        })
      : null;
    if (resolved && resolved.status !== "resolved")
      throw new DomainError(
        422,
        "Choose the intended task before opening its timer.",
      );
    const assignmentId = context.assignmentId ?? resolved?.candidates[0]?.id;
    const task = assignmentId
      ? state.assignments.find((row) => row.id === assignmentId)
      : undefined;
    if (assignmentId && !task) throw new DomainError(404, "Task unavailable.");
    const named = state.projects.filter((row) =>
      context.message.toLowerCase().includes(row.name.toLowerCase()),
    );
    const projectId =
      task?.projectId ??
      context.projectId ??
      (named.length === 1
        ? named[0]!.id
        : page === "projects"
          ? recordId
          : undefined);
    const project = projectId
      ? state.projects.find((row) => row.id === projectId)
      : undefined;
    if (projectId && !project)
      throw new DomainError(404, "Project unavailable.");
    if (context.projectId && task && task.projectId !== context.projectId)
      throw new DomainError(422, "Choose a task in the selected project.");
    return {
      id,
      kind,
      projectId: project?.id ?? null,
      assignmentId: task?.id ?? null,
      note: task?.title ?? "",
    };
  }
  if (!canAccessFinance(actor))
    throw new DomainError(
      403,
      "An internal Partner with financial access must record package approval.",
    );
  const names = state.organizations.filter((row) =>
    context.message.toLowerCase().includes(row.name.toLowerCase()),
  );
  const opportunityId = context.opportunityId;
  if (
    opportunityId &&
    !state.opportunities.some((row) => row.id === opportunityId)
  )
    throw new DomainError(404, "Opportunity unavailable.");
  // Explicit record context narrows the choices. Ambiguous names remain a choice; never silently pick a package.
  const proposal =
    page === "proposals"
      ? state.proposals?.find((row) => row.id === recordId)
      : undefined;
  const clientId =
    names.length === 1
      ? names[0]!.id
      : page === "clients" || page === "companies"
        ? recordId
        : proposal?.organizationId;
  const offers = state.offers.filter(
    (offer) =>
      offer.status === "Issued" &&
      offer.issuedAt &&
      offer.artifactText &&
      (!opportunityId || offer.opportunityId === opportunityId) &&
      (!clientId ||
        state.opportunities.some(
          (row) =>
            row.id === offer.opportunityId && row.organizationId === clientId,
        )),
  );
  return {
    id,
    kind,
    opportunityId: opportunityId ?? null,
    offerIds: offers.slice(0, 100).map((row) => row.id),
    expectedRevision: state.revision,
    evidence: "",
    request: context.message,
    ...(context.route ? { route: context.route } : {}),
  };
}
