import { z } from "zod";
import {
  agentSpecialistRoles,
  agentSpecialistActions,
  type AgentSpecialistRole,
} from "../../shared/agent-runs.js";
import type {
  PreparedChangeSet,
  PreparedStepInput,
} from "../../shared/ontology-actions.js";
import { DomainError } from "../domain.js";
import { normalizePreparedSteps } from "../ontology/actions.js";

export const specialistActions = agentSpecialistActions;
export const coordinationInputSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    task: z.string().trim().min(1).max(1000),
    model: z.string().trim().min(1).max(200),
    specialists: z
      .array(
        z
          .object({
            role: z.enum(agentSpecialistRoles),
            task: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .min(2)
      .max(3)
      .refine(
        (items) =>
          new Set(items.map((item) => item.role)).size === items.length,
        "Specialist roles must be unique.",
      ),
    maxTurns: z.number().int().min(1).max(12).default(4),
    maxToolCalls: z.number().int().min(1).max(12).default(8),
    maxPlanSteps: z.number().int().min(1).max(20).default(12),
    maxSpecialistPlanSteps: z.number().int().min(1).max(20).default(6),
    maxOutputTokens: z.number().int().min(1).max(4000).default(2000),
  })
  .strict();

export function specialistTask(
  task: string,
  role: AgentSpecialistRole,
  focus: string,
) {
  return `Shared request: ${task}\nYour specialist role: ${role}. ${focus}\nPrepare only changes within your assigned actions. Use verified project identities and evidence. Other specialists work independently; do not assume their output or create authority. A signed-in person reviews the combined plan.`;
}

const conflict = (): never => {
  throw new DomainError(
    409,
    "Specialists proposed overlapping or conflicting work. Start a fresh request with separate responsibilities.",
    "AGENT_COORDINATION_CONFLICT",
  );
};

/** Preserve each specialist's dependency order and isolate its symbolic IDs.
 * No model adjudicates disagreements or silently selects a winning proposal. */
export function mergeSpecialistPlans(
  plans: Pick<PreparedChangeSet, "steps">[],
  maxSteps: number,
): PreparedStepInput[] {
  const steps: PreparedStepInput[] = [],
    writes = new Map<
      string,
      Map<string, { specialist: number; value: string }>
    >();
  const creations = new Map<string, number>();
  for (const [index, plan] of plans.entries()) {
    const normalized = normalizePreparedSteps(
      plan.steps.map(({ key, action, payload }) => ({ key, action, payload })),
    );
    const keys = new Map(
      normalized.map((step, at) => [step.key, `s${index + 1}_${at + 1}`]),
    );
    for (const step of normalized) {
      const payload = structuredClone(step.payload);
      for (const [field, value] of Object.entries(payload)) {
        if (
          value &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          typeof value.$ref === "string"
        ) {
          const key = value.$ref.slice(0, -".result.id".length),
            replacement = keys.get(key);
          if (!replacement) return conflict();
          payload[field] = { $ref: `${replacement}.result.id` };
        }
      }
      const type = step.action.split(".")[0]!;
      if (step.action.endsWith(".create")) {
        const identity = JSON.stringify([
          type,
          payload.projectId,
          String(payload.title).trim().toLowerCase(),
        ]);
        if (creations.has(identity) && creations.get(identity) !== index)
          return conflict();
        creations.set(identity, index);
      } else {
        const target = JSON.stringify([type, payload.id]);
        const fields = Object.entries(payload).filter(
          ([field]) => !["id", "reason", "supersedeVersion"].includes(field),
        );
        const recorded =
          writes.get(target) ??
          new Map<string, { specialist: number; value: string }>();
        if (recorded.get("*") && recorded.get("*")!.specialist !== index)
          return conflict();
        if (
          step.action === "assignment.move" &&
          [...recorded.values()].some((write) => write.specialist !== index)
        )
          return conflict();
        for (const [field, value] of fields) {
          const previous = recorded.get(field),
            serialized = JSON.stringify(value);
          if (
            previous &&
            previous.specialist !== index &&
            previous.value !== serialized
          )
            return conflict();
          if (!previous || previous.specialist === index)
            recorded.set(field, { specialist: index, value: serialized });
        }
        if (step.action === "assignment.move")
          recorded.set("*", { specialist: index, value: "move" });
        writes.set(target, recorded);
      }
      steps.push({ key: keys.get(step.key)!, action: step.action, payload });
    }
  }
  if (steps.length > maxSteps)
    throw new DomainError(
      409,
      "The combined plan exceeds its reviewed step limit.",
      "AGENT_COORDINATION_PLAN_LIMIT",
    );
  return normalizePreparedSteps(steps);
}
