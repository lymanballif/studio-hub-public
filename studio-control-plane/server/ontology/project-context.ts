import { z } from "zod";
import { DomainError, visibleState } from "../domain.js";
import {
  isCurrentAssignmentReview,
  assignmentDecisions,
} from "../../shared/assignment-decisions.js";
import { effectiveCoverage } from "../../shared/agreement-coverage.js";
import { canAccessFinance, canPlanProject } from "../../shared/permissions.js";
import type { Person, StudioState } from "../../shared/types.js";
import type { ObjectRef, OntologyTypeName } from "../../shared/ontology.js";
import { ontologyStudioId, ontologyVersion } from "./registry.js";

export const projectContextSchema = z
  .object({
    projectId: z.string().trim().min(1).max(200),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

const excerpt = (value: string, max = 600) => value.slice(0, max);

/** A read-only, closed project DTO. Derive every fact after the existing permission projection. */
export function projectContext(
  rawState: StudioState,
  actor: Person,
  projectId: string,
  options: { selfIdentity?: boolean; limit?: number } = {},
) {
  return projectContextFromProjection(
    visibleState(rawState, actor, options),
    actor,
    projectId,
    { limit: options.limit },
  );
}

/** Trusted internal core for the assistant's already-projected snapshot. Never accept a client-controlled projection bypass. */
export function projectContextFromProjection(
  view: StudioState,
  actor: Person,
  projectId: string,
  options: { limit?: number } = {},
) {
  const input = projectContextSchema.safeParse({
    projectId,
    limit: options.limit,
  });
  if (!input.success)
    throw new DomainError(
      400,
      "Choose a project ID and a whole-number limit from 1 to 100.",
    );
  const limit = input.data.limit ?? 20;
  const bounded = <T>(items: T[]) => ({
    items: items.slice(0, limit),
    total: items.length,
    returned: Math.min(items.length, limit),
    limit,
    truncated: items.length > limit,
    pagination: "not-supported" as const,
  });
  const project = view.projects.find(
    (item) => item.id === input.data.projectId,
  );
  if (!project) throw new DomainError(404, "Project unavailable");
  const ref = (type: OntologyTypeName, id: string): ObjectRef => ({
    studioId: ontologyStudioId(view),
    type,
    id,
  });
  const personRef = (id: string | null) =>
    id && view.people.some((person) => person.id === id)
      ? ref("StudioPerson", id)
      : null;
  const deliverables = view.deliverables.filter(
    (item) => item.projectId === project.id,
  );
  const assignments = view.assignments.filter(
    (item) => item.projectId === project.id,
  );
  const taskIds = new Set(assignments.map((item) => item.id));
  const deliverableIds = new Set(deliverables.map((item) => item.id));
  const reviews = view.reviews.filter(
    (item) => item.projectId === project.id && taskIds.has(item.assignmentId),
  );
  const sources = view.sources.filter((item) => item.projectId === project.id);
  const time = view.timeEntries.filter((item) => item.projectId === project.id);
  const open = assignments.filter(
    (item) => !item.abandoned && item.status !== "Done",
  );
  const currentReviews = reviews.filter((review) =>
    isCurrentAssignmentReview(
      assignments.find((task) => task.id === review.assignmentId)!,
      review,
    ),
  );
  const blocked = open.filter((item) => item.blocker.trim());
  const overdue = open.filter(
    (item) => item.dueDate !== null && item.dueDate < view.studio.today,
  );
  const unmet = deliverables.flatMap((deliverable) =>
    deliverable.obligations
      .filter((item) => !item.satisfied)
      .map((item) => ({
        deliverable: ref("Deliverable", deliverable.id),
        obligationId: item.id,
        label: excerpt(item.label, 240),
        evidence: excerpt(item.evidence, 240),
        textTruncated: item.label.length > 240 || item.evidence.length > 240,
        deliverableRevision: deliverable.revision,
      })),
  );
  const knownRemainingHours = open.reduce(
    (sum, task) => sum + (task.remainingHours ?? 0),
    0,
  );
  const unknownRemainingAssignments = open.filter(
    (task) => task.remainingHours === null,
  ).length;
  const staleRemainingAssignments = open.filter((task) => {
    const updated = Date.parse(task.remainingUpdatedAt);
    return (
      !Number.isFinite(updated) ||
      Date.parse(view.studio.today) - updated > 7 * 86400000
    );
  }).length;
  // Undelivered work with no open plan is not zero remaining work, even when no obligations were entered.
  const unplannedDeliverables = deliverables.filter(
    (deliverable) =>
      deliverable.status !== "Delivered" &&
      !open.some((task) => task.deliverableId === deliverable.id),
  );
  const unplannedProject =
    project.status !== "Completed" && assignments.length === 0;
  const completeRemainingEstimate =
    unknownRemainingAssignments === 0 &&
    unplannedDeliverables.length === 0 &&
    !unplannedProject;
  const peopleIds = new Set([
    project.commercialOwnerId,
    project.creativeOwnerId,
    project.deliveryOwnerId,
    ...project.memberIds,
    ...assignments.flatMap((task) => [task.makerId, task.reviewerId]),
  ]);
  return {
    functionVersion: 1,
    ontologyVersion,
    asOfRevision: view.revision,
    asOfDate: view.studio.today,
    timezone: view.studio.timezone,
    scope: {
      kind: "visible-project" as const,
      project: ref("Project", project.id),
      totals:
        "Exact for the current permission-filtered project snapshot; lists may be truncated.",
    },
    project: {
      ref: ref("Project", project.id),
      reference: project.reference ?? null,
      revision: project.revision,
      name: project.name,
      description: excerpt(project.description),
      purpose: excerpt(project.purpose),
      direction: excerpt(project.direction),
      brief: excerpt(project.brief),
      textTruncated: [
        project.description,
        project.purpose,
        project.direction,
        project.brief,
      ].some((value) => value.length > 600),
      phase: project.phase,
      status: project.status,
      health: project.health,
      removed: Boolean(project.removedAt),
      startDate: project.startDate ?? null,
      agreedDate: project.agreedDate,
      forecastDate: project.forecastDate,
      owners: {
        commercial: personRef(project.commercialOwnerId),
        creative: personRef(project.creativeOwnerId),
        delivery: personRef(project.deliveryOwnerId),
      },
    },
    readiness: {
      canPlan: canPlanProject(actor, project),
      openAssignments: open.length,
      blockedAssignments: blocked.length,
      overdueAssignments: overdue.length,
      undatedOpenAssignments: open.filter((task) => task.dueDate === null)
        .length,
      pendingCurrentReviews: currentReviews.length,
      reviewsAwaitingActor: currentReviews.filter(
        (review) =>
          assignmentDecisions(
            view,
            actor,
            assignments.find((task) => task.id === review.assignmentId)!,
          ).canReview,
      ).length,
      unmetObligations: unmet.length,
      undeliveredDeliverables: deliverables.filter(
        (item) => item.status !== "Delivered",
      ).length,
      unplannedDeliverables: unplannedDeliverables.length,
      unplannedProject,
      basis:
        "Visible recorded assignments, current submitted versions and deliverable obligations. These signals are not a complete schedule or authorization to close the project.",
    },
    remainingEffort: {
      knownHours: knownRemainingHours,
      totalHours: completeRemainingEstimate ? knownRemainingHours : null,
      unknownAssignments: unknownRemainingAssignments,
      staleOrUndatedEstimates: staleRemainingAssignments,
      complete: completeRemainingEstimate,
      basis:
        "Current remaining hours on non-abandoned, unfinished assignments; missing planning and unknown effort remain unresolved. Stale estimates are counted but flagged.",
    },
    visibleTime: {
      entryCount: time.length,
      recordedHours: time.reduce((sum, entry) => sum + entry.hours, 0),
      billableHours: time
        .filter((entry) => entry.billable)
        .reduce((sum, entry) => sum + entry.hours, 0),
      basis:
        "All dates in the time entries visible to this actor for this project. This is not total studio effort, a completeness claim, billable revenue or available capacity; running and pending time are excluded.",
    },
    people: bounded(
      view.people
        .filter((person) => peopleIds.has(person.id))
        .map((person) => ({
          ref: ref("StudioPerson", person.id),
          name: person.name,
          title: person.title,
          active: person.active !== false,
        })),
    ),
    deliverables: bounded(
      deliverables.map((item) => ({
        ref: ref("Deliverable", item.id),
        reference: item.reference ?? null,
        revision: item.revision,
        title: item.title,
        description: excerpt(item.description),
        textTruncated: item.description.length > 600,
        status: item.status,
        dueDate: item.dueDate,
        obligations: {
          total: item.obligations.length,
          unmet: item.obligations.filter((obligation) => !obligation.satisfied)
            .length,
        },
      })),
    ),
    assignments: bounded(
      assignments.map((item) => ({
        ref: ref("Assignment", item.id),
        reference: item.reference ?? null,
        revision: item.revision,
        deliverable: deliverableIds.has(item.deliverableId)
          ? ref("Deliverable", item.deliverableId)
          : null,
        title: item.title,
        description: excerpt(item.description),
        textTruncated:
          item.description.length > 600 || item.blocker.length > 240,
        status: item.status,
        abandoned: Boolean(item.abandoned),
        maker: personRef(item.makerId),
        reviewer: personRef(item.reviewerId),
        dueDate: item.dueDate,
        reviewDate: item.reviewDate ?? null,
        remainingHours: item.remainingHours,
        remainingUpdatedAt: item.remainingUpdatedAt,
        blocker: excerpt(item.blocker, 240),
        version: item.version,
      })),
    ),
    blockers: bounded(
      blocked.map((item) => ({
        assignment: ref("Assignment", item.id),
        revision: item.revision,
        text: excerpt(item.blocker, 240),
        textTruncated: item.blocker.length > 240,
        dueDate: item.dueDate,
        maker: personRef(item.makerId),
      })),
    ),
    overdue: bounded(
      overdue.map((item) => ({
        assignment: ref("Assignment", item.id),
        revision: item.revision,
        dueDate: item.dueDate,
      })),
    ),
    unmetObligations: bounded(unmet),
    reviews: bounded(
      reviews.map((item) => ({
        ref: ref("Review", item.id),
        assignment: ref("Assignment", item.assignmentId),
        version: item.version,
        reviewer: personRef(item.reviewerId),
        status: item.status,
        current: isCurrentAssignmentReview(
          assignments.find((task) => task.id === item.assignmentId)!,
          item,
        ),
        artifactUrl: item.artifactUrl,
        note: excerpt(item.note, 240),
        decisionNote: excerpt(item.decisionNote, 240),
        textTruncated: item.note.length > 240 || item.decisionNote.length > 240,
        submittedAt: item.submittedAt,
        decidedAt: item.decidedAt,
      })),
    ),
    sources: bounded(
      sources.map((item) => ({
        ref: ref("Source", item.id),
        version: item.version,
        title: item.title,
        kind: item.kind,
        availability: item.availability,
        occurredAt: item.occurredAt,
        capturedAt: item.capturedAt,
        url: item.url,
        excerpt: item.content.slice(0, 400),
        excerptTruncated: item.content.length > 400,
      })),
    ),
    ...(canAccessFinance(actor)
      ? {
          commercialCoverage: bounded(
            assignments.flatMap((task) =>
              effectiveCoverage(view, task.id).map((link) => ({
                assignment: ref("Assignment", task.id),
                coverage: ref("AgreementCoverage", link.id),
                agreementId: link.agreementId,
                agreementVersionId: link.versionId,
                status: link.status,
                recordedAt: link.recordedAt,
              })),
            ),
          ),
        }
      : {}),
    limitations: [
      "Connected lists are bounded excerpts with exact visible totals; pagination is not implemented. Request a larger limit up to 100 or inspect individual records for omitted details.",
      "The dependency graph is incomplete; these records do not establish all downstream impacts or schedule feasibility.",
      "Production and review resource reservations are unsupported here. No global capacity or hidden leave is inferred.",
      "Time totals cover only visible saved entries and may omit other people, running timers, pending time and unrecorded work.",
      "Project health is recorded status, not a newly calculated risk score. Agreement dates and forecast dates retain different meanings.",
      "A submission version identifies the recorded review; an external artifact URL alone does not verify an immutable file version or access.",
    ],
  };
}
