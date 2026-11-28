import { z } from "zod";
import type { PreparedStepInput } from "../../shared/ontology-actions.js";
import {
  preparedActionSchemas,
  normalizePreparedSteps,
} from "../ontology/actions.js";

// Reuse command-owned schemas and refinements. These templates never gain new
// actions, commercial fields, membership changes or approval capabilities.
export const deliveryInputSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().min(0),
    summary: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .default("Prepare project delivery work"),
    workPackages: z
      .array(
        z
          .object({
            deliverable: z.union([
              z
                .object({
                  create: preparedActionSchemas["deliverable.create"].omit({
                    projectId: true,
                  }),
                })
                .strict(),
              z
                .object({ existingId: z.string().trim().min(1).max(200) })
                .strict(),
            ]),
            assignments: z
              .array(
                preparedActionSchemas["assignment.create"].omit({
                  projectId: true,
                  deliverableId: true,
                }),
              )
              .min(1)
              .max(12),
          })
          .strict(),
      )
      .min(1)
      .max(6),
    projectUpdate: preparedActionSchemas["project.update"]
      .omit({ id: true })
      .optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.workPackages.reduce(
        (n, item) =>
          n + item.assignments.length + ("create" in item.deliverable ? 1 : 0),
        input.projectUpdate ? 1 : 0,
      ) <= 20,
    "A delivery plan supports at most twenty changes.",
  );

export function deliverySteps(
  input: z.infer<typeof deliveryInputSchema>,
): PreparedStepInput[] {
  const steps: unknown[] = [];
  if (input.projectUpdate)
    steps.push({
      key: "project",
      action: "project.update",
      payload: { id: input.projectId, ...input.projectUpdate },
    });
  input.workPackages.forEach((item, index) => {
    const key = `package${index + 1}`;
    if ("create" in item.deliverable)
      steps.push({
        key,
        action: "deliverable.create",
        payload: { ...item.deliverable.create, projectId: input.projectId },
      });
    const deliverableId =
      "existingId" in item.deliverable
        ? item.deliverable.existingId
        : { $ref: `${key}.result.id` };
    item.assignments.forEach((work, at) =>
      steps.push({
        key: `work${index + 1}_${at + 1}`,
        action: "assignment.create",
        payload: { ...work, projectId: input.projectId, deliverableId },
      }),
    );
  });
  return normalizePreparedSteps(steps);
}
