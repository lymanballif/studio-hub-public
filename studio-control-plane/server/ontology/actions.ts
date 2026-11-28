import { z } from "zod";
import type { Person } from "../../shared/types.js";
import {
  preparedActionNames,
  type PreparedActionName,
  type PreparedStepInput,
  type SymbolicReference,
} from "../../shared/ontology-actions.js";
import { commands, commandCatalog, type CommandName } from "../commands.js";
import { DomainError } from "../domain.js";

export { preparedActionNames };
export const ontologyActionVersion = 1;
/** A version changes when preparation semantics or its accepted fields change. */
export const preparedActionVersions = Object.fromEntries(
  preparedActionNames.map((name) => [name, 1]),
) as Record<PreparedActionName, number>;
const pick = (
  name: PreparedActionName,
  fields: readonly string[],
): z.ZodObject => {
  const schema: z.ZodObject = commands[name].schema;
  for (const field of fields)
    if (!Object.hasOwn(schema.shape, field))
      throw new Error(`Prepared action field does not exist: ${name}.${field}`);
  // Zod's generic mask also excludes numeric keys. The runtime field check above
  // establishes this string-keyed subset before narrowing its static mask type.
  return schema
    .pick(Object.fromEntries(fields.map((field) => [field, true])) as never)
    .strict();
};

/** These schemas retain command-owned refinements, transforms and defaults. */
export const preparedActionSchemas: Record<PreparedActionName, z.ZodObject> = {
  "assignment.create": pick("assignment.create", [
    "projectId",
    "deliverableId",
    "title",
    "description",
    "makerId",
    "reviewerId",
    "dueDate",
    "reviewDate",
    "estimatedHours",
    "remainingHours",
    "blocker",
  ]),
  "assignment.update": pick("assignment.update", [
    "id",
    "title",
    "description",
    "makerId",
    "reviewerId",
    "dueDate",
    "reviewDate",
    "estimatedHours",
    "remainingHours",
    "blocker",
    "status",
    "supersedeVersion",
  ]),
  "assignment.move": pick("assignment.move", [
    "id",
    "status",
    "beforeId",
    "afterId",
    "makerId",
    "blocker",
  ]),
  "deliverable.create": pick("deliverable.create", [
    "projectId",
    "title",
    "description",
    "dueDate",
    "obligations",
  ]),
  "deliverable.update": pick("deliverable.update", [
    "id",
    "title",
    "description",
    "dueDate",
    "reason",
  ]),
  "project.update": pick("project.update", [
    "id",
    "phase",
    "health",
    "startDate",
    "forecastDate",
  ]),
};
// Current domain branches return an identity and the domain wrapper adds the
// available work reference. Board moves also return status/moved. Execution
// tests verify these output contracts against all six real command paths.
const identityResultSchema = z
  .object({
    id: commands["assignment.update"].schema.shape.id,
    reference: z.string().optional(),
  })
  .strict();
export const preparedActionResultSchemas: Record<
  PreparedActionName,
  z.ZodObject
> = {
  "assignment.create": identityResultSchema,
  "assignment.update": identityResultSchema,
  "assignment.move": identityResultSchema.extend({
    status: commands["assignment.move"].schema.shape.status,
    moved: z.boolean(),
  }),
  "deliverable.create": identityResultSchema,
  "deliverable.update": identityResultSchema,
  "project.update": identityResultSchema,
};
const idFields = new Set([
  "id",
  "projectId",
  "deliverableId",
  "makerId",
  "reviewerId",
  "beforeId",
  "afterId",
]);
const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const refPattern = /^([A-Za-z][A-Za-z0-9_-]{0,63})\.result\.id$/;
const reservedKeys = new Set(["constructor", "prototype", "__proto__"]);
const stepKey = z
  .string()
  .regex(keyPattern)
  .refine((key) => !reservedKeys.has(key));
export const symbolicReferenceSchema = z
  .object({ $ref: z.string().regex(refPattern) })
  .strict();
export const preparedStepInputSchema = z
  .object({
    key: stepKey,
    action: z.enum(preparedActionNames),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();
const stepEnvelope = preparedStepInputSchema;
const stepsEnvelope = z.array(stepEnvelope).min(1).max(20);
const invalid = (
  message = "Provide 1 to 20 supported steps with valid command payloads.",
): never => {
  throw new DomainError(422, message, "PREPARED_STEPS_INVALID");
};
const isReference = (value: unknown): value is SymbolicReference =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.hasOwn(value, "$ref");
const unchangedKeys = new Set(["id", "reason", "supersedeVersion"]);

/** No authorization is granted here. The coordinator must run domain validation
 * against current authority at both preparation and commit. */
export function normalizePreparedSteps(raw: unknown): PreparedStepInput[] {
  const input = stepsEnvelope.safeParse(raw);
  if (!input.success) return invalid();
  const seen = new Set<string>();
  return input.data.map((step) => {
    if (seen.has(step.key))
      return invalid("Prepared step keys must be unique.");
    const payload = { ...step.payload },
      references = new Map<string, SymbolicReference>();
    for (const [field, value] of Object.entries(payload)) {
      if (!isReference(value)) continue;
      const parsed = symbolicReferenceSchema.safeParse(value);
      if (!parsed.success || !idFields.has(field))
        return invalid(
          "Symbolic references are allowed only in supported identity fields.",
        );
      const dependency = refPattern.exec(parsed.data.$ref)![1]!;
      if (!seen.has(dependency))
        return invalid(
          "Symbolic references must target an earlier step result.id.",
        );
      references.set(field, parsed.data);
      // Each current identity validator is an ordinary nonempty bounded string.
      // Real IDs are resolved and revalidated before each domain execution.
      payload[field] = "PREPARED_REFERENCE";
    }
    const parsed = preparedActionSchemas[step.action].safeParse(payload);
    if (!parsed.success)
      return invalid(`Invalid or unsupported fields for ${step.action}.`);
    const normalized = structuredClone(
      Object.fromEntries(
        Object.entries(parsed.data).filter(([, value]) => value !== undefined),
      ),
    ) as PreparedStepInput["payload"];
    if (
      step.action.endsWith(".update") &&
      !Object.keys(normalized).some((key) => !unchangedKeys.has(key))
    )
      return invalid("An update step must change a supported field.");
    for (const [field, reference] of references)
      normalized[field] = { $ref: reference.$ref };
    seen.add(step.key);
    return { key: step.key, action: step.action, payload: normalized };
  });
}

/** Results contains prior step.result values, never an untrusted model object. */
export function resolvePreparedStepPayload(
  step: PreparedStepInput,
  results:
    | ReadonlyMap<string, Record<string, unknown>>
    | Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  if (!preparedActionNames.includes(step.action)) return invalid();
  const payload: Record<string, unknown> = { ...step.payload };
  for (const [field, value] of Object.entries(payload)) {
    if (!isReference(value)) continue;
    const parsed = symbolicReferenceSchema.safeParse(value);
    if (!parsed.success || !idFields.has(field))
      return invalid("Invalid prepared identity reference.");
    const key = refPattern.exec(parsed.data.$ref)![1]!;
    const result =
      results instanceof Map
        ? results.get(key)
        : Object.hasOwn(results, key)
          ? (results as Record<string, Record<string, unknown>>)[key]
          : undefined;
    if (
      !result ||
      !Object.hasOwn(result, "id") ||
      typeof result.id !== "string" ||
      !result.id
    )
      return invalid("The referenced step did not return a usable identity.");
    payload[field] = result.id;
  }
  const parsed = preparedActionSchemas[step.action].safeParse(payload);
  if (!parsed.success)
    return invalid(
      "A resolved prepared step no longer matches its command schema.",
    );
  return structuredClone(parsed.data);
}

const policies: Record<
  PreparedActionName,
  {
    targets: { field: string; type: string }[];
    effects: string[];
    authority: string;
  }
> = {
  "assignment.create": {
    targets: [
      { field: "projectId", type: "Project" },
      { field: "deliverableId", type: "Deliverable" },
      { field: "makerId", type: "StudioPerson" },
      { field: "reviewerId", type: "StudioPerson" },
    ],
    effects: [
      "Creates an assignment and work reference.",
      "May reopen its deliverable commitment and invalidate completion evidence; completed projects must be reopened separately.",
    ],
    authority:
      "Existing project planning authority; active maker and reviewer with project access.",
  },
  "assignment.update": {
    targets: [
      { field: "id", type: "Assignment" },
      { field: "makerId", type: "StudioPerson" },
      { field: "reviewerId", type: "StudioPerson" },
    ],
    effects: [
      "Updates selected work fields and revision.",
      "May reopen commitments, change remaining effort and supersede pending reviews under existing domain rules.",
    ],
    authority:
      "Existing maker/planner authority and field-specific contractor limits; state-dependent review and estimate rules.",
  },
  "assignment.move": {
    targets: [
      { field: "id", type: "Assignment" },
      { field: "beforeId", type: "Assignment" },
      { field: "afterId", type: "Assignment" },
      { field: "makerId", type: "StudioPerson" },
    ],
    effects: [
      "Changes lifecycle status, blocker, position or maker.",
      "May supersede pending reviews or reopen commitments; moving does not create an artifact approval.",
    ],
    authority:
      "Existing assignment move authority; reassignment requires project planning authority.",
  },
  "deliverable.create": {
    targets: [{ field: "projectId", type: "Project" }],
    effects: [
      "Creates a deliverable, completion obligations and work reference.",
      "Completed projects must be reopened separately before new work is planned.",
    ],
    authority:
      "Existing project planning authority; removed projects cannot receive new work.",
  },
  "deliverable.update": {
    targets: [{ field: "id", type: "Deliverable" }],
    effects: [
      "Changes title, description or due date with a reason.",
      "Scope changes may reopen commitments and invalidate completion evidence.",
    ],
    authority:
      "Existing project planning authority; obligation editing is excluded from preparation.",
  },
  "project.update": {
    targets: [{ field: "id", type: "Project" }],
    effects: [
      "Changes phase, health, start date or forecast date.",
      "Preserves contractual dates, commercial fields, memberships and ownership.",
    ],
    authority:
      "Existing project planning authority and current date/lifecycle rules.",
  },
};
const preparedName = (name: CommandName): name is PreparedActionName =>
  (preparedActionNames as readonly string[]).includes(name);
const jsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });

/** Metadata for every currently agent-discoverable command is generated, not
 * hand-copied. Only the explicit subset supports atomic preparation. */
export const ontologyActionDefinitions = commandCatalog().map((command) => {
  const name = command.name;
  if (!preparedName(name))
    return {
      ...command,
      version: 1,
      prepareEligible: false,
      authority:
        "Current domain authorization is required; catalog visibility grants no authority.",
    };
  const schema = preparedActionSchemas[name];
  const referenceShape = Object.fromEntries(
    Object.entries(schema.shape).map(([field, validator]) => [
      field,
      idFields.has(field)
        ? z.union([validator as z.ZodType, symbolicReferenceSchema])
        : validator,
    ]),
  );
  return {
    ...command,
    version: preparedActionVersions[name],
    prepareEligible: true,
    allowedFields: Object.keys(schema.shape),
    preparedInputSchema: jsonSchema(z.object(referenceShape).strict()),
    resultSchema: jsonSchema(preparedActionResultSchemas[name]),
    ...policies[name],
    executionClass: "atomic-local" as const,
    authorityCheckedAt: ["prepare", "commit"],
    reviewPolicy: {
      chat: "explicit-user-confirmation",
      api: "explicit-write-authorized-commit",
    },
    autonomy:
      "Preparation grants no execution authority. Application requires current account or scoped workflow authority; human-review plans require signed-in owner approval.",
    catalogGrantsAuthority: false,
  };
});
export const actionDefinitions = ontologyActionDefinitions;
export function ontologyActionCatalog(actor: Person) {
  return actor.active === false
    ? []
    : structuredClone(ontologyActionDefinitions);
}
