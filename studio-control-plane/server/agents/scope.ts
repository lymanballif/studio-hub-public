import { randomUUID } from "node:crypto";
import type {
  PreparedChangeSet,
  PreparedStepInput,
} from "../../shared/ontology-actions.js";
import type { StudioState } from "../../shared/types.js";
import { DomainError } from "../domain.js";
import {
  preparedActionNames,
  resolvePreparedStepPayload,
} from "../ontology/actions.js";

/** Resolve scope from trusted executable plan data, never a caller-supplied
 * project list. Board anchors count too, including cross-project ordering. */
export function preparedPlanScope(
  state: StudioState,
  plan: Pick<PreparedChangeSet, "steps"> & {
    evidence?: { type: "Source" | "Review"; id: string }[];
  },
  allowedProjectIds?: readonly string[],
) {
  const projects = new Set<string>(),
    actions = new Set<(typeof preparedActionNames)[number]>(),
    results = new Map<string, Record<string, unknown>>();
  const tasks = new Map(
    state.assignments.map((row) => [row.id, row.projectId]),
  );
  const deliverables = new Map(
    state.deliverables.map((row) => [row.id, row.projectId]),
  );
  const requireProject = (value: unknown) => {
    if (
      typeof value !== "string" ||
      !state.projects.some((row) => row.id === value) ||
      (allowedProjectIds && !allowedProjectIds.includes(value))
    )
      throw new DomainError(
        403,
        "The requested work is outside this delegation.",
        "AGENT_GRANT_SCOPE_DENIED",
      );
    projects.add(value);
    return value;
  };
  for (const step of plan.steps) {
    if (!preparedActionNames.includes(step.action))
      throw new DomainError(
        403,
        "This action is outside the supported run scope.",
        "AGENT_SCOPE_ACTION_UNAVAILABLE",
      );
    const payload = resolvePreparedStepPayload(step, results),
      id = String(payload.id ?? ""),
      resultId = step.result.id;
    actions.add(step.action);
    if (step.action === "project.update") requireProject(id);
    else if (step.action === "deliverable.create") {
      const projectId = requireProject(payload.projectId);
      if (typeof resultId !== "string")
        throw new DomainError(422, "The prepared target has no identity.");
      deliverables.set(resultId, projectId);
    } else if (step.action === "deliverable.update")
      requireProject(deliverables.get(id));
    else if (step.action === "assignment.create") {
      const projectId = requireProject(payload.projectId);
      if (
        requireProject(deliverables.get(String(payload.deliverableId))) !==
          projectId ||
        typeof resultId !== "string"
      )
        throw new DomainError(
          403,
          "The assignment and deliverable scope do not match.",
          "AGENT_SCOPE_TARGET_UNAVAILABLE",
        );
      tasks.set(resultId, projectId);
    } else {
      requireProject(tasks.get(id));
      for (const anchor of [payload.beforeId, payload.afterId])
        if (typeof anchor === "string") requireProject(tasks.get(anchor));
    }
    results.set(step.key, step.result);
  }
  for (const ref of plan.evidence ?? [])
    requireProject(
      ref.type === "Source"
        ? state.sources.find((row) => row.id === ref.id)?.projectId
        : state.reviews.find((row) => row.id === ref.id)?.projectId,
    );
  return {
    projectIds: [...projects].sort(),
    actions: [...actions].sort(),
    steps: plan.steps.length,
  };
}

/** Validate target scope before running any domain simulator. Temporary IDs are
 * used only to resolve backward creation references and are never persisted. */
export function preparedInputScope(
  state: StudioState,
  steps: PreparedStepInput[],
  allowedProjectIds: readonly string[],
) {
  const results = new Map<string, Record<string, unknown>>();
  const prepared = steps.map((step) => {
    const payload = resolvePreparedStepPayload(step, results);
    const result = {
      id: step.action.endsWith(".create")
        ? `scope:${randomUUID()}`
        : String(payload.id),
    };
    results.set(step.key, result);
    return { ...step, result };
  });
  return preparedPlanScope(state, { steps: prepared }, allowedProjectIds);
}
