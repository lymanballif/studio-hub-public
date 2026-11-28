import { randomUUID } from "node:crypto";
import type { StudioState, Person } from "../shared/types.js";
import { parseCommandInput } from "./commands.js";
export function applyRelocation(
  s: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: (message: string, status?: number) => never,
) {
  if (action !== "assignment.relocate" && action !== "deliverable.relocate")
    return null;
  const p = parseCommandInput(action, raw, fail),
    kind = action === "assignment.relocate" ? "task" : "deliverable",
    record =
      kind === "task"
        ? s.assignments.find((t) => t.id === p.id)
        : s.deliverables.find((d) => d.id === p.id);
  if (!record) fail("Work unavailable", 404);
  const source = s.projects.find((q) => q.id === record.projectId)!,
    destination = s.projects.find((q) => q.id === p.projectId);
  if (!destination) fail("Destination unavailable", 404);
  if (source.removedAt)
    fail("Restore the source project before moving its work", 409);
  if (destination.removedAt)
    fail("Restore the destination project before moving work there", 409);
  const canPlan = (projectId: string) =>
    actor.active !== false &&
    actor.type !== "Contractor" &&
    (["Partner", "Operations"].includes(actor.role) ||
      s.projects.find((p) => p.id === projectId)?.deliveryOwnerId === actor.id);
  if (!canPlan(source.id) || !canPlan(destination.id))
    fail("Planning access to both source and destination is required", 403);
  if (source.id === destination.id) fail("Choose another project");
  const tasks =
      kind === "task"
        ? [s.assignments.find((t) => t.id === record.id)!]
        : s.assignments.filter((t) => t.deliverableId === record.id),
    ids = tasks.map((t) => t.id);
  if (
    s.timers.some((t) => t.assignmentId && ids.includes(t.assignmentId)) ||
    (s.pendingTimeIntervals ?? []).some(
      (p) =>
        p.status === "needs-review" &&
        p.timer.assignmentId &&
        ids.includes(p.timer.assignmentId),
    )
  )
    fail("Stop and resolve captured timers before relocating this work", 409);
  const targetDeliverable =
    "deliverableId" in p
      ? s.deliverables.find((d) => d.id === p.deliverableId)
      : null;
  if (
    kind === "task" &&
    (!targetDeliverable || targetDeliverable.projectId !== destination.id)
  )
    fail("Choose a deliverable in the destination project");
  for (const t of tasks)
    for (const personId of [t.makerId, t.reviewerId].filter(Boolean)) {
      const person = s.people.find((p) => p.id === personId);
      if (
        !person ||
        person.active === false ||
        (person.type === "Contractor" &&
          !person.projectIds.includes(destination.id))
      )
        fail(
          "Every assigned maker and reviewer needs independent destination access. Reassign before relocating.",
        );
    }
  const timeEntryIds = s.timeEntries
      .filter(
        (t) =>
          (t.assignmentId && ids.includes(t.assignmentId)) ||
          (kind === "deliverable" && t.deliverableId === record.id),
      )
      .map((t) => t.id),
    reviewIds = s.reviews
      .filter((r) => ids.includes(r.assignmentId))
      .map((r) => r.id),
    coverageIds = (s.workCoverage ?? [])
      .filter(
        (c) =>
          (c.taskId && ids.includes(c.taskId)) ||
          (kind === "deliverable" && c.deliverableId === record.id),
      )
      .map((c) => c.id);
  (s.workRelocations ??= []).push({
    id: randomUUID(),
    kind,
    recordId: record.id,
    taskIds: ids,
    fromProjectId: source.id,
    toProjectId: destination.id,
    fromDeliverableIds: [...new Set(tasks.map((t) => t.deliverableId))],
    toDeliverableId: targetDeliverable?.id ?? null,
    timeEntryIds,
    reviewIds,
    coverageIds,
    invoiceCoverageIds: (s.invoiceCoverage ?? [])
      .filter((c) => c.taskId && ids.includes(c.taskId))
      .map((c) => c.id),
    actorId: actor.id,
    recordedAt: now.toISOString(),
    reason: p.reason,
  });
  for (const allocation of s.effortAllocations ?? [])
    if (ids.includes(allocation.taskId) && allocation.status !== "superseded")
      allocation.needsReview = true;
  for (const t of tasks) {
    t.projectId = destination.id;
    if (targetDeliverable) t.deliverableId = targetDeliverable.id;
    t.revision++;
  }
  if (kind === "deliverable") {
    record.projectId = destination.id;
    record.revision++;
  }
  source.revision++;
  destination.revision++;
  if (destination.status === "Completed") destination.status = "Active";
  return {
    result: { id: record.id },
    projectId: source.id,
    text: "Relocated work with historical attribution retained",
    audience: "project" as const,
  };
}
