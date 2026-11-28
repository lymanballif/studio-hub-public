import {
  proposalHandoffStaffing,
  handoffPhaseDates,
  type HandoffPhase,
} from "../shared/proposal-staffing.js";
import {
  timerTransition,
  captureTransition,
  weekTransition,
  isLockedWeekState,
} from "../shared/time-state-machine.js";
import { defaultAvatarColor } from "../shared/avatar-colors.js";
import {
  applyCrmRecordsAction,
  authorizeCrmRecordsAction,
  validateCrmRecordsState,
} from "./crm-records.js";
import {
  projectCrmRecords,
  projectCrmDirectoryAliases,
} from "../shared/crm-records.js";
import {
  applyGrowthAction,
  authorizeGrowthAction,
  recordOpportunityGrowthEvent,
  validateCrmGrowthState,
} from "./crm-growth.js";
import { projectCrmGrowth } from "../shared/crm-growth.js";
import type { CrmCaptureLookup } from "../shared/crm-capture.js";
import {
  applyCaptureImport,
  authorizeCaptureImport,
} from "./crm-capture-import.js";
import { localTimeInstant, zonedDateTime } from "../shared/time-entry.js";
import { commitTimeImport } from "./time-import.js";
import { defaultBillable, timeRates } from "../shared/time-settings.js";
import {
  assertContractorAction,
  assertAccessReview,
  prepareContractorPersonPatch,
  removeContractorProjectMembership,
  projectContractorOnboarding,
  publishContractorIdentity,
  updateContractorOnboarding,
} from "./contractor-onboarding.js";
import { settleContractorAccessTime } from "./contractor-time.js";
import { applyFollowUp, authorizeFollowUp } from "./follow-ups.js";
import { projectTimeOff } from "../shared/time-off.js";
import { applyTimeOffAction, authorizeTimeOffReplay } from "./time-off.js";
import { proposalOfferDraft } from "../shared/proposal-offer.js";
import { offerTransition, handoffTransition } from "../shared/sales-handoff.js";
import {
  isClosedOpportunityLifecycle,
  relationshipDate,
} from "../shared/relationships.js";
import {
  applyRelationshipAction,
  authorizeRelationshipAction,
  validateRelationshipCompanyPatch,
  validateSourceCompany,
} from "./relationships.js";
import { recordAuthorizedOfferCoverage } from "./agreement-sources.js";
import { effectiveCoverage } from "../shared/agreement-coverage.js";
import { validateCommercialReferences } from "./commercial-validation.js";
import { applyRelocation } from "./work-relocation.js";
import { applyCommercialAction } from "./agreement-coverage.js";
import {
  captureAttribution,
  sameTimeTarget,
} from "../shared/work-attribution.js";
import {
  intervalPlan,
  closeInterval,
  postInterval,
  intervalConflict,
  stopInterval,
  timerAttributionIssue,
  IntervalValidationError,
} from "./time-intervals.js";
import { planTimeEntryEdit } from "./time-entry-edit.js";
import {
  captureTimeDisplay,
  projectContractorTimeHistory,
  unresolvedTimeForWeek,
} from "./contractor-time.js";
import {
  initializeWorkReferences,
  synchronizeWorkReferences,
  reserveClientCode,
  assertAllocationAvailable,
} from "./work-references.js";
import { clientCodeSuggestions } from "../shared/work-references.js";
import {
  applyContactAction,
  authorizeContactAction,
  applyCompanyContactPatch,
} from "./crm.js";
import { migrateCompanyContacts } from "./crm-migration.js";
import {
  canUseOfficeHours,
  projectOfficeHours,
} from "../shared/office-hours.js";
import {
  applyOfficeHoursAction,
  authorizeOfficeHoursReplay,
} from "./office-hours.js";
import { canReadMixtapes } from "../shared/mixtapes.js";
import { applyMixtapeAction, authorizeMixtapeReplay } from "./mixtapes.js";
import { canAccessPersonalDetails } from "../shared/person-details.js";
import { applyProposalAction, authorizeProposalReplay } from "./proposals.js";
import {
  operationalRecords,
  operationalId,
  operationalReview,
  operationalSourceHash,
  operationalFieldAllowed,
  publishOperationalFields,
  safeWorkflowText,
  invalidateOperationalReviews,
  projectOperationalState,
  captureWorkflowPublications,
  publishWorkflowMutation,
} from "./operational-review.js";
import { operationalState } from "../shared/operational-state.js";
import {
  privateFinancialRecord,
  financialNarrative,
  financialArtifact,
  redactFinancialText,
  scrubFinancialExtensions,
} from "./financial-privacy.js";
import {
  canAccessFinance,
  canPlanProject,
  contractorTaskPatchAllowed,
} from "../shared/permissions.js";
import { canReadGovernmentBids } from "../shared/government-bids.js";
import {
  applyGovernmentBidAction,
  authorizeGovernmentBidReplay,
} from "./government-bids.js";
import { rateOn, loadedRate, relationshipOf } from "../shared/person-rates.js";
import { canReadProposals, resolveProposalRates } from "../shared/proposals.js";
import {
  assignmentDecisions,
  reviewDecision,
} from "../shared/assignment-decisions.js";
import {
  commitmentTransition,
  transitionAssignment,
} from "./assignment-machine.js";
import {
  projectTransition,
  changeTransition,
  deliverableTransition,
  eventTransition,
} from "../shared/work-lifecycle.js";
import { applyWinAction } from "./opportunity-wins.js";
import { recordOpportunityCloseDates } from "./opportunity-close-dates.js";
import { opportunityTransition } from "../shared/opportunity-state-machine.js";
import { attachmentBytes, attachmentType } from "./task-attachments.js";
import { parseCommandInput } from "./commands.js";
import { createHash } from "node:crypto";
import { domainId } from "./domain-ids.js";
import type {
  StudioState,
  Person,
  Project,
  Assignment,
  AssignmentStatus,
  TimeEntry,
  Timer,
  RecordedInterval,
} from "../shared/types.js";
import {
  assignmentStatusLabel,
  boardOrderBetween,
  compareKanbanAssignments,
  kanbanColumn,
  sortKanbanAssignments,
} from "../shared/kanban.js";
import { weekStart } from "../shared/calculations.js";
import { promoteStudioSchema, restorableTimer } from "./studio-data.js";
import {
  applyFinanceAction,
  authorizeFinanceReplay,
  type ExternalLookup,
} from "./finance-domain.js";
import {
  applyConnectorAction,
  type ActivityLookup,
} from "./connector-imports.js";
import { authorizeRevenuePlan, saveRevenuePlan } from "./revenue-plan.js";
import { saveProjectFinancials } from "./project-financials.js";

export class DomainError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public recovery?: string,
  ) {
    super(message);
  }
}
export const domainErrorBody = (error: DomainError) => ({
  error: error.message,
  ...(error.code ? { code: error.code } : {}),
  ...(error.recovery ? { recovery: error.recovery } : {}),
});
const fail = (message: string, status = 422): never => {
  throw new DomainError(status, message);
};
const id = domainId;
const reviewedIntervalPlan = (...args: Parameters<typeof intervalPlan>) => {
  try {
    return intervalPlan(...args);
  } catch (error) {
    if (error instanceof IntervalValidationError) return fail(error.message);
    throw error;
  }
};

function requirePatch(patch: Record<string, unknown>) {
  if (!Object.keys(patch).some((key) => key !== "id" && key !== "reason"))
    fail("Provide at least one field to update");
}
export const manages = (p: Person) =>
  p.active !== false &&
  p.type !== "Contractor" &&
  (p.role === "Partner" || p.role === "Operations");
const isPartner = (p: Person) =>
  p.active !== false && p.type !== "Contractor" && p.role === "Partner";
export const hasFinance = canAccessFinance;
function required(
  condition: unknown,
  message = "You do not have permission to do that",
): asserts condition {
  if (!condition) fail(message, 403);
}
function authorizeWeekReview(
  state: StudioState,
  actor: Person,
  personId: unknown,
  reason: unknown,
) {
  required(manages(actor));
  if ((personId ?? actor.id) !== actor.id) return;
  required(
    isPartner(actor) &&
      state.people.filter((person) => isPartner(person)).length === 1,
    "Ask another reviewer to approve or return your week",
  );
  if (typeof reason !== "string" || !reason.trim())
    fail(
      "A reason is required to review your own week as the only active Partner",
    );
}
function find<T extends { id: string }>(items: T[], key: string): T {
  return items.find((i) => i.id === key) ?? fail("Record not found", 404);
}
export function canProject(actor: Person, projectId: string) {
  return (
    actor.active !== false &&
    (actor.type !== "Contractor" || actor.projectIds.includes(projectId))
  );
}
const getProject = (state: StudioState, actor: Person, projectId: string) => {
  required(canProject(actor, projectId));
  return find(state.projects, projectId);
};
const canPlan = canPlanProject;
function mayEditTime(state: StudioState, actor: Person, personId: string) {
  const owner = state.people.find((person) => person.id === personId);
  return (
    actor.id === personId ||
    (manages(actor) &&
      !!owner &&
      (hasFinance(actor) ||
        owner.type === "Contractor" ||
        owner.role === "Designer"))
  );
}
function canEditTime(state: StudioState, actor: Person, personId: string) {
  required(
    mayEditTime(state, actor, personId),
    "You cannot edit this person’s time",
  );
}
function requireUnlocked(state: StudioState, personId: string, day: string) {
  if (state.studio.timeLockedThrough && day <= state.studio.timeLockedThrough)
    fail(
      `Time on or before ${state.studio.timeLockedThrough} is closed for billing. A finance Partner must reopen that period before it can change.`,
      409,
    );
  if (
    state.weekReviews.some(
      (w) =>
        w.personId === personId &&
        w.weekStart === weekStart(day) &&
        isLockedWeekState(w.status),
    )
  )
    fail(
      "This week is locked. Ask a reviewer to return it before making changes.",
      409,
    );
}
function existingPerson(state: StudioState, personId: string) {
  return find(state.people, personId);
}
function activePerson(state: StudioState, personId: string) {
  const person = existingPerson(state, personId);
  required(person.active !== false, "Choose an active person");
  return person;
}
function validateMaker(
  state: StudioState,
  projectId: string,
  personId: string,
) {
  const p = activePerson(state, personId);
  required(
    canProject(p, projectId),
    "This person does not have access to the project",
  );
}
function grantProjectMembers(
  state: StudioState,
  actor: Person,
  project: Project,
  reviewed = false,
) {
  project.memberIds = [
    ...new Set(
      [
        ...project.memberIds,
        project.commercialOwnerId,
        project.creativeOwnerId,
        project.deliveryOwnerId,
      ].filter((personId): personId is string => personId !== null),
    ),
  ];
  for (const personId of project.memberIds) {
    const person = existingPerson(state, personId);
    if (
      person.type === "Contractor" &&
      !person.projectIds.includes(project.id)
    ) {
      required(
        isPartner(actor),
        "Only a partner can grant access to an external collaborator",
      );
      required(
        person.active !== false,
        "Reactivate the contractor before granting project access",
      );
      required(
        reviewed,
        "Create the project, then review its contractor preview before granting external access",
      );
      person.projectIds.push(project.id);
      person.revision = (person.revision ?? 1) + 1;
    }
  }
}
function orderAtColumnEnd(
  state: StudioState,
  actor: Person,
  status: AssignmentStatus,
  assignmentId: string,
) {
  const column = sortKanbanAssignments(
    state.assignments.filter(
      (task) =>
        task.id !== assignmentId &&
        task.status === status &&
        canProject(actor, task.projectId),
    ),
  );
  try {
    return boardOrderBetween(column.at(-1) ?? null, null, assignmentId);
  } catch (error) {
    return fail(
      error instanceof Error
        ? error.message
        : "The board position could not be saved",
      409,
    );
  }
}
function addProposalStaffing(
  state: StudioState,
  actor: Person,
  project: Project,
  deliverableId: string,
  phase: HandoffPhase,
  at: string,
) {
  const weeks = `weeks ${phase.startWeek + 1} to ${phase.endWeek}`;
  for (const row of phase.staffing) {
    const assigned = row.status === "assign";
    const makerId = assigned ? row.personId! : project.deliveryOwnerId!;
    if (assigned && !project.memberIds.includes(makerId))
      project.memberIds.push(makerId);
    const title = assigned
      ? `${phase.name}: ${row.role}`
      : row.status === "needs-access"
        ? `Give ${row.name} access for ${phase.name}`
        : `Staff ${row.role} for ${phase.name}`;
    const description = assigned
      ? `Planned in the approved proposal: ${row.hours}h, ${weeks}.`
      : row.status === "needs-access"
        ? `${row.name} is planned for ${row.hours}h as ${row.role}, ${weeks}. Review their project access, then assign the work.`
        : `${row.hours}h planned for ${row.role}, ${weeks}. Choose who does it, then assign the work.`;
    const taskId = id();
    state.assignments.push({
      id: taskId,
      boardOrder: orderAtColumnEnd(state, actor, "To do", taskId),
      projectId: project.id,
      deliverableId,
      title: title.slice(0, 200),
      description,
      makerId,
      reviewerId:
        assigned && project.creativeOwnerId !== makerId
          ? project.creativeOwnerId
          : null,
      status: "To do",
      dueDate: assigned ? phase.dueDate : phase.startDate,
      estimatedHours: assigned ? row.hours : 0,
      remainingHours: assigned ? row.hours : 0,
      ...(!assigned && { unstaffedProposalHours: row.hours }),
      remainingUpdatedAt: at,
      blocker: "",
      version: 0,
      revision: 1,
    });
  }
}
function permittedBoardAnchor(state: StudioState, actor: Person, id: string) {
  return (
    state.assignments.find(
      (task) => task.id === id && canProject(actor, task.projectId),
    ) ??
    fail(
      "The board anchor is unavailable. Refresh before moving this card.",
      404,
    )
  );
}
function reopenCommitment(
  state: StudioState,
  project: Project,
  deliverableId: string,
  invalidateEvidence = true,
) {
  if (project.status === "Completed")
    fail("Reopen the completed project before changing its work.", 409);
  const deliverable = find(state.deliverables, deliverableId);
  const transition = commitmentTransition(
    project,
    deliverable,
    invalidateEvidence,
  );
  if (transition.kind === "blocked")
    fail("Reopen the completed project before changing its work.", 409);
  if (transition.kind === "reopen") {
    deliverable.status = "In progress";
    if (invalidateEvidence)
      deliverable.obligations.forEach((item) => {
        item.satisfied = false;
      });
    deliverable.revision++;
  }
}
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
function localDate(instant: number, timezone: string) {
  let formatter = dateFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateFormatters.set(timezone, formatter);
  }
  return formatter.format(new Date(instant));
}
export function splitTimer(start: number, stop: number, timezone: string) {
  const parts: { date: string; hours: number }[] = [];
  let cursor = start;
  while (cursor < stop) {
    const day = localDate(cursor, timezone);
    let boundary = stop;
    if (localDate(stop - 1, timezone) !== day) {
      let lo = cursor,
        hi = stop;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if (localDate(mid, timezone) === day) lo = mid;
        else hi = mid;
      }
      boundary = hi;
    }
    parts.push({ date: day, hours: (boundary - cursor) / 3600000 });
    cursor = boundary;
  }
  return parts;
}

// Browser clocks drift from the server's. A stop or switch the person just made
// is clamped into the running interval instead of being rejected for a small skew.
const TIMER_CLOCK_SKEW_MS = 5 * 60000;
function timerStartAt(eventAt: string | undefined, now: Date) {
  if (eventAt === undefined) return now.toISOString();
  const event = Date.parse(eventAt),
    current = now.getTime();
  if (
    !Number.isFinite(event) ||
    event < current - TIMER_CLOCK_SKEW_MS ||
    event > current + TIMER_CLOCK_SKEW_MS
  )
    fail("The start time must be within five minutes of the server clock.");
  return new Date(Math.min(event, current)).toISOString();
}
function timerCutoff(timer: Timer, eventAt: string | undefined, now: Date) {
  const start = Date.parse(timer.startedAt),
    cutoff = eventAt === undefined ? now.getTime() : Date.parse(eventAt);
  if (!Number.isFinite(start) || !Number.isFinite(cutoff))
    return eventAt ?? now.toISOString(); // The interval plan rejects it without dropping the timer.
  if (cutoff > now.getTime() + TIMER_CLOCK_SKEW_MS)
    fail("The stop time cannot be in the future.");
  if (cutoff < start - TIMER_CLOCK_SKEW_MS)
    fail("The stop time must be after the timer started.");
  let clamped = Math.min(now.getTime(), Math.max(start, cutoff));
  if (now.getTime() - start >= 60000 && clamped - start < 1000)
    clamped = now.getTime();
  return clamped === cutoff && eventAt !== undefined
    ? eventAt
    : new Date(clamped).toISOString();
}

export function visibleState(
  raw: StudioState,
  actor: Person,
  options: { selfIdentity?: boolean } = {},
): StudioState {
  required(actor.active !== false, "This account is inactive");
  const s = structuredClone(raw);
  delete s.migrationArchive;
  delete s.workReferenceRegistry;
  delete s.workRelocations;
  delete s.timeTrash;
  if (!manages(actor)) {
    delete s.togglMappings;
    delete s.importTombstones;
  } else if (s.togglMappings) {
    const people = new Set(s.people.map((person) => person.id)),
      projects = new Set(s.projects.map((project) => project.id)),
      tasks = new Set(s.assignments.map((task) => task.id));
    s.togglMappings = {
      people: Object.fromEntries(
        Object.entries(s.togglMappings.people).filter(([, id]) =>
          people.has(id),
        ),
      ),
      projects: Object.fromEntries(
        Object.entries(s.togglMappings.projects).filter(
          ([, id]) => id === null || projects.has(id),
        ),
      ),
      tasks: Object.fromEntries(
        Object.entries(s.togglMappings.tasks).filter(
          ([, id]) => id === null || tasks.has(id),
        ),
      ),
    };
  }
  s.timeReminders = s.timeReminders
    ? { [actor.id]: s.timeReminders[actor.id] }
    : undefined;
  s.timeFavorites = s.timeFavorites
    ? { [actor.id]: s.timeFavorites[actor.id] }
    : undefined;
  s.currentPersonId = actor.id;
  s.contacts ??= [];
  const recordsProjection = projectCrmRecords(raw, actor);
  if (recordsProjection) s.crmRecords = recordsProjection;
  else delete s.crmRecords;
  const growthProjection = projectCrmGrowth(raw, actor);
  if (growthProjection) s.crmGrowth = growthProjection;
  else delete s.crmGrowth;
  for (const person of s.people)
    person.financeAccess = canAccessFinance(person);
  s.followUpCompletions =
    actor.type === "Contractor" ? [] : (s.followUpCompletions ?? []);
  s.timeOff = projectTimeOff(s.timeOff, actor);
  s.officeHours = canUseOfficeHours(actor)
    ? projectOfficeHours(s.officeHours)
    : { guests: [], episodes: [] };
  s.mixtapeContributors = canReadMixtapes(actor)
    ? (s.mixtapeContributors ?? [])
    : [];
  s.mixtapeReleases = canReadMixtapes(actor) ? (s.mixtapeReleases ?? []) : [];
  if (!canReadMixtapes(actor)) delete s.mixtapeSettings;
  for (const person of s.people) person.rateAsOf = s.studio.today;
  s.proposals = canReadProposals(actor)
    ? (s.proposals ?? []).map((proposal) => {
        const projected = resolveProposalRates(
          proposal,
          s.people,
          s.studio.today,
        );
        delete projected.legacyMigrationOriginal;
        return projected;
      })
    : [];
  s.governmentBids = canReadGovernmentBids(actor)
    ? (s.governmentBids ?? [])
    : [];
  for (const person of s.people) {
    if (!canAccessPersonalDetails(actor, person.id))
      delete person.personalDetails;
    else if (person.personalDetails)
      delete (person.personalDetails as unknown as Record<string, unknown>)
        .pronouns;
  }
  if (!hasFinance(actor) || actor.type === "Contractor") delete s.revenuePlans;
  const permitted = new Set(
    s.projects.filter((p) => canProject(actor, p.id)).map((p) => p.id),
  );
  s.projects = s.projects.filter((p) => permitted.has(p.id));
  s.deliverables = s.deliverables.filter((p) => permitted.has(p.projectId));
  s.assignments = s.assignments.filter((p) => permitted.has(p.projectId));
  for (const task of s.assignments)
    if (task.commentReads)
      task.commentReads = task.commentReads[actor.id]
        ? { [actor.id]: task.commentReads[actor.id] }
        : {};
  s.reviews = s.reviews.filter((p) => permitted.has(p.projectId));
  s.changes = s.changes.filter((p) => permitted.has(p.projectId));
  const reviewIndex = new Map<
    string,
    NonNullable<StudioState["operationalReviews"]>[number]
  >();
  if (!hasFinance(actor))
    for (const review of raw.operationalReviews ?? [])
      if (
        review.collection === "sources" ||
        review.collection === "interactions"
      ) {
        const key = JSON.stringify([
          review.collection,
          review.recordId,
          review.sourceHash,
        ]);
        if (!reviewIndex.has(key)) reviewIndex.set(key, review);
      }
  const reviewed = (
    collection: "sources" | "interactions",
    record: Record<string, any>,
  ) =>
    reviewIndex.get(
      JSON.stringify([
        collection,
        operationalId(collection, record),
        operationalSourceHash(collection, record),
      ]),
    );
  s.sources = s.sources.filter(
    (p) =>
      (!p.projectId || permitted.has(p.projectId)) &&
      (actor.type !== "Contractor" || p.projectId != null) &&
      (hasFinance(actor) ||
        (p.audience !== "finance" &&
          reviewed("sources", p)?.fields.content !== undefined)),
  );
  s.interactions =
    actor.type === "Contractor"
      ? []
      : (s.interactions ?? []).filter(
          (i) =>
            (!i.projectId || permitted.has(i.projectId)) &&
            (hasFinance(actor) ||
              (i.audience !== "finance" &&
                reviewed("interactions", i)?.fields.summary !== undefined)),
        );
  if (actor.type === "Contractor") {
    for (const o of s.organizations) {
      delete o.relationshipTypes;
      delete o.relationshipNotes;
      delete o.relationshipOwnerId;
      delete o.nextFollowUp;
      delete o.nextFollowUpOn;
    }
    for (const c of s.contacts ?? []) {
      delete c.relationshipTypes;
      delete c.relationshipStatus;
      delete c.priority;
      delete c.relationshipOwnerId;
      delete c.nextFollowUp;
      delete c.nextFollowUpOn;
      delete c.relationshipNotes;
    }
    delete s.relationshipSettings;
  }
  s.activities = s.activities.filter(
    (p) =>
      (!p.projectId || permitted.has(p.projectId)) &&
      (actor.type !== "Contractor" || p.projectId != null) &&
      (hasFinance(actor) || !privateFinancialRecord(p)),
  );
  s.timeEntries = s.timeEntries.filter(
    (p) =>
      (p.personId === actor.id ||
        manages(actor) ||
        (hasFinance(actor) &&
          (actor.type !== "Contractor" || p.projectId !== null))) &&
      (p.personId === actor.id || !p.projectId || permitted.has(p.projectId)),
  );
  s.timers = s.timers.filter((p) => p.personId === actor.id || manages(actor));
  s.pendingTimeIntervals = (s.pendingTimeIntervals ?? []).filter(
    (p) =>
      (p.timer.personId === actor.id || manages(actor)) &&
      (p.timer.personId === actor.id ||
        !p.timer.projectId ||
        permitted.has(p.timer.projectId)),
  );
  const hideTimerTarget = (timer: Timer) => {
    if (timer.projectId && !permitted.has(timer.projectId)) {
      timer.projectId = null;
      timer.assignmentId = null;
      timer.deliverableId = null;
      timer.phase = null;
      delete timer.attribution;
      delete timer.attributionHistory;
    }
  };
  for (const timer of s.timers) hideTimerTarget(timer);
  for (const pending of s.pendingTimeIntervals) {
    for (const timer of [
      pending.timer,
      pending.originalTimer,
      pending.originalCapture?.timer,
      ...(pending.corrections ?? []).map((c) => c.timer),
    ])
      if (timer) hideTimerTarget(timer);
    for (const segment of pending.reviewedSegments ?? [])
      if (segment.projectId && !permitted.has(segment.projectId)) {
        segment.projectId = null;
        segment.assignmentId = null;
      }
  }
  if (!hasFinance(actor)) {
    delete s.timeSettings;
    delete s.agreements;
    delete s.workCoverage;
    delete s.billingObligations;
    delete s.invoiceCoverage;
    delete s.servicePeriods;
    delete s.effortAllocations;
    for (const time of [
      ...s.timeEntries,
      ...s.timers,
      ...s.pendingTimeIntervals.flatMap((p) => [
        p.timer,
        ...(p.originalTimer ? [p.originalTimer] : []),
        ...(p.originalCapture ? [p.originalCapture.timer] : []),
        ...(p.corrections ?? []).map((c) => c.timer),
      ]),
    ]) {
      if (time.personId !== actor.id) delete time.editHistory;
      delete time.costRateCents;
      delete time.billRateCents;
      delete time.billCurrency;
      delete time.importMetadata;
      if (time.attribution) {
        time.attribution.coverageIds = [];
        time.attribution.servicePeriodIds = [];
      }
      delete time.attributionHistory;
    }
  }
  s.weekReviews = s.weekReviews.filter(
    (p) => p.personId === actor.id || manages(actor),
  );
  s.events = s.events.filter(
    (e) =>
      actor.type !== "Contractor" ||
      (e.projectId
        ? permitted.has(e.projectId)
        : e.attendeeIds.includes(actor.id)),
  );
  if (actor.type === "Contractor") {
    s.opportunities = [];
    s.offers = [];
    s.organizations = s.organizations.filter((o) =>
      s.projects.some((p) => p.clientId === o.id),
    );
    s.people = s.people.filter(
      (p) =>
        p.id === actor.id ||
        s.projects.some((project) => project.memberIds.includes(p.id)),
    );
    s.people.forEach((p) => {
      p.projectIds = p.projectIds.filter((x) => permitted.has(x));
    });
  }
  if (actor.type === "Contractor") {
    const companyIds = new Set(s.organizations.map((company) => company.id));
    s.contacts = s.contacts
      .filter((contact) =>
        contact.affiliations.some(
          (link) =>
            link.status === "Current" && companyIds.has(link.organizationId),
        ),
      )
      .map((contact) => ({
        ...contact,
        notes: "",
        affiliations: contact.affiliations.filter(
          (link) =>
            link.status === "Current" && companyIds.has(link.organizationId),
        ),
      }));
  }
  if (!hasFinance(actor)) {
    for (const p of s.people) {
      delete p.costRateCents;
      delete p.rateSettings;
      delete p.rateHistory;
      delete p.rateAsOf;
    }
    for (const organization of s.organizations) delete organization.notes;
    for (const p of s.projects) {
      delete p.feeCents;
      delete p.baselineFeeCents;
      delete p.paymentTerms;
      p.description = p.operationalReviewedBy
        ? (p.operationalDescription ?? "")
        : "";
      p.purpose = p.operationalReviewedBy ? (p.operationalPurpose ?? "") : "";
      p.direction = p.operationalReviewedBy
        ? (p.operationalDirection ?? "")
        : "";
      p.brief = p.operationalReviewedBy ? (p.operationalBrief ?? "") : "";
      p.links = p.links.filter((link) => !privateFinancialRecord(link));
    }
    // Buying/authorization evidence is free text and can embed pricing even when
    // the corresponding numeric fields are hidden. Keep operational next actions.
    for (const o of s.opportunities) {
      delete o.valueCents;
      delete o.probability;
      o.source = "";
      o.description = o.operationalReviewedBy
        ? (o.sharedDescription ?? "")
        : "";
      if (o.lifecycle === "Historical")
        o.name =
          (s.organizations.find((org) => org.id === o.organizationId)?.name ??
            "Client") + " · historical engagement";
      o.nextAction = o.operationalReviewedBy ? (o.sharedNextAction ?? "") : "";
      if (financialNarrative(o.name) || financialArtifact(o.name))
        o.name = "Private commercial record";
    }
    for (const t of [...s.timeEntries, ...s.timers]) delete t.costRateCents;
    for (const d of s.deliverables)
      d.obligations.forEach((o) => {
        o.evidence = "";
        if (financialNarrative(o.label) || financialArtifact(o.label))
          o.label = "Completion requirement";
      });
    for (const c of s.changes) {
      delete c.feeCents;
      c.evidence = "";
      if (c.sourceId && !s.sources.some((source) => source.id === c.sourceId))
        c.sourceId = null;
    }
    // Commercial artifacts and authorization evidence can contain private fees.
    s.offers = [];
    s.invoices = [];
    s.invoicePayments = [];
    for (const organization of s.organizations)
      for (const contact of organization.contacts ?? [])
        contact.notes = redactFinancialText(contact.notes);
    for (const record of [...s.deliverables, ...s.assignments, ...s.changes]) {
      record.description = "";
      if (financialNarrative(record.title) || financialArtifact(record.title))
        record.title = "Private commercial record";
    }
    for (const task of s.assignments) {
      task.blocker = "";
      delete task.unstaffedProposalHours;
    }
    for (const review of s.reviews) {
      review.note = "";
      review.decisionNote = "";
    }
    for (const source of s.sources) {
      source.title = source.operationalTitle ?? "Project context";
      source.content = source.operationalContent ?? "";
      source.url = "";
    }
    for (const time of [...s.timeEntries, ...s.timers]) time.note = "";
    for (const event of s.events) {
      event.notes = "";
      if (financialNarrative(event.title) || financialArtifact(event.title))
        event.title = "Private studio event";
    }
    for (const week of s.weekReviews) week.reason = "";
    for (const activity of s.activities)
      activity.text = "Studio activity recorded";
    const editorial = {
      timeOff: s.timeOff,
      officeHours: s.officeHours,
      mixtapeContributors: s.mixtapeContributors,
      mixtapeReleases: s.mixtapeReleases,
      mixtapeSettings: s.mixtapeSettings,
    };
    delete s.timeOff;
    delete s.officeHours;
    delete s.mixtapeContributors;
    delete s.mixtapeReleases;
    delete s.mixtapeSettings;
    scrubFinancialExtensions(s);
    Object.assign(s, editorial);
  } else s.invoices = s.invoices.filter((p) => permitted.has(p.projectId));
  s.invoicePayments = (s.invoicePayments ?? []).filter((payment) =>
    s.invoices.some((invoice) => invoice.id === payment.invoiceId),
  );
  if (!hasFinance(actor)) {
    const privateProjects = new Set(
      raw.projects.filter((p) => p.offerId).map((p) => p.id),
    );
    for (const d of s.deliverables)
      if (privateProjects.has(d.projectId)) {
        d.description = "";
        d.obligations.forEach((o) => {
          o.label = "Completion requirement";
          o.evidence = "";
        });
      }
    for (const c of s.changes) {
      c.description = "";
      c.evidence = "";
    }
    for (const review of s.reviews)
      if (privateProjects.has(review.projectId)) {
        review.note = "";
        review.decisionNote = "";
        review.artifactUrl = "";
      }
    projectOperationalState(
      raw,
      s,
      actor,
      options.selfIdentity === false ? "published" : "visible",
    );
    const ownCaptures = new Map(
      (raw.pendingTimeIntervals ?? [])
        .filter((p) => p.timer.personId === actor.id)
        .map((p) => [p.id, p]),
    );
    for (const p of s.pendingTimeIntervals ?? []) {
      const original = ownCaptures.get(p.id);
      p.timer.note = original ? redactFinancialText(original.timer.note) : "";
      if (p.originalTimer)
        p.originalTimer.note = original?.originalTimer
          ? redactFinancialText(original.originalTimer.note)
          : "";
      for (const [i, segment] of (p.reviewedSegments ?? []).entries())
        segment.note = original?.reviewedSegments?.[i]?.note
          ? redactFinancialText(original.reviewedSegments[i].note!)
          : "";
    }
    projectContractorTimeHistory(s, raw, actor);
    const importedNotes = new Map(
      raw.timeEntries
        .filter(
          (entry) =>
            entry.personId === actor.id &&
            (entry.source === "Import" || entry.external?.provider === "toggl"),
        )
        .map((entry) => [entry.id, entry.note]),
    );
    for (const entry of s.timeEntries)
      if (importedNotes.has(entry.id))
        entry.note = importedNotes.get(entry.id)!;
    if (actor.type === "Contractor") {
      for (const o of s.organizations) {
        delete o.relationshipTypes;
        delete o.relationshipNotes;
        delete o.relationshipOwnerId;
        delete o.nextFollowUp;
        delete o.nextFollowUpOn;
      }
      for (const c of s.contacts ?? []) {
        delete c.relationshipTypes;
        delete c.relationshipStatus;
        delete c.priority;
        delete c.relationshipOwnerId;
        delete c.nextFollowUp;
        delete c.nextFollowUpOn;
        delete c.relationshipNotes;
      }
    }
    projectContractorOnboarding(raw, s, actor);
    s.crmDirectoryAliases = projectCrmDirectoryAliases(raw, s);
    return operationalState(s);
  }
  projectContractorOnboarding(raw, s, actor);
  return s;
}

// A retry may return its existing receipt only while its actor still has the authority
// to perform that kind of operation against the relevant current resources.
export function authorizeReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  original: StudioState,
) {
  required(actor.active !== false, "This account is inactive");
  assertContractorAction(actor, action, fail);
  if (authorizeCrmRecordsAction(state, actor, action, payload, fail)) return;
  if (
    authorizeGrowthAction(state, actor, action, payload, fail) ||
    authorizeCaptureImport(actor, action, fail)
  )
    return;
  if (action === "contractor.onboarding.update") {
    required(
      actor.type === "Contractor",
      "This guide is for your contractor account",
    );
    return;
  }
  if (authorizeFollowUp(actor, action, fail)) return;
  if (
    authorizeRelationshipAction(state, actor, action, payload, fail, original)
  )
    return;
  if (
    /^(agreement\.|coverage\.|billing\.obligation\.|invoice\.coverage\.|retainer\.)/.test(
      action,
    )
  ) {
    required(hasFinance(actor));
    return;
  }
  if (
    action.startsWith("engagement.") ||
    action === "source.link" ||
    action === "person.rate.schedule" ||
    action === "operational.publish" ||
    ([
      "source.create",
      "source.update",
      "project.update",
      "opportunity.update",
    ].includes(action) &&
      Object.keys(payload).some(
        (key) =>
          key.startsWith("operational") ||
          ["sharedDescription", "sharedNextAction"].includes(key),
      ))
  )
    required(
      hasFinance(actor),
      "Only Partners can publish reviewed operational summaries",
    );
  if (authorizeTimeOffReplay(state, actor, action, payload, fail)) return;
  if (authorizeOfficeHoursReplay(state, actor, action, payload, fail)) return;
  if (authorizeMixtapeReplay(state, actor, action, payload, fail)) return;
  if (authorizeProposalReplay(state, actor, action, payload, fail)) return;
  if (authorizeGovernmentBidReplay(state, actor, action, payload, fail)) return;
  if (action.startsWith("contact.")) {
    authorizeContactAction(state, actor, action, payload, fail);
    return;
  }
  if (action === "person.details.update") {
    required(
      canAccessPersonalDetails(actor, String(payload.id ?? "")),
      "Only this person or an internal Partner can edit their personal details",
    );
    find(state.people, String(payload.id ?? ""));
    return;
  }
  if (action === "time.import.batch") {
    if (payload.historical) required(isPartner(actor));
    if (actor.type === "Contractor")
      fail("Use personal time import for contractor accounts", 403);
    return;
  }
  if (action === "time.settings.update") {
    required(hasFinance(actor) && isPartner(actor));
    return;
  }
  if (action === "finance.plan.save") {
    authorizeRevenuePlan(actor, fail);
    return;
  }
  if (action === "finance.project.save") {
    required(hasFinance(actor));
    getProject(state, actor, String(payload.id ?? ""));
    return;
  }
  if (
    authorizeFinanceReplay(state, actor, action, payload, original, {
      fail,
      getProject,
    })
  )
    return;
  if (["timer.stop", "timer.discard", "timer.recover"].includes(action)) {
    const key = String(payload.id),
      timer =
        original.timers.find((t) => t.id === key) ??
        original.pendingTimeIntervals?.find((p) => p.timer.id === key)?.timer ??
        original.timeEntries.find((e) => e.sourceTimerId === key);
    required(timer, "The original timer closure is unavailable");
    if (action === "timer.recover") {
      required(manages(actor));
      canEditTime(state, actor, timer.personId);
    } else required(timer.personId === actor.id);
    return;
  }
  if (action.startsWith("time.pending.")) {
    const pending = find(state.pendingTimeIntervals ?? [], String(payload.id));
    canEditTime(state, actor, pending.timer.personId);
    if (pending.capture || action === "time.pending.correct")
      required(
        manages(actor),
        "Captured access-removal time requires an internal reviewer",
      );
    if (
      action === "time.pending.reconcile" &&
      (Array.isArray(payload.segments) ||
        payload.reviewedTimezone !== undefined)
    )
      required(
        actor.id === pending.timer.personId,
        "Only the timer owner can confirm worked intervals",
      );
    if (pending.timer.projectId)
      getProject(state, actor, pending.timer.projectId);
    return;
  }
  if (action === "time.restore") {
    const deleted = original.timeTrash?.find(
      (item) => item.kind === "entry" && item.record.id === payload.id,
    );
    if (deleted) canEditTime(state, actor, deleted.record.personId);
  }
  if (action === "time.bulk" && Array.isArray(payload.ids)) {
    for (const key of payload.ids) {
      const entry =
        original.timeEntries.find((item) => item.id === key) ??
        original.timeTrash?.find(
          (item) => item.kind === "entry" && item.record.id === key,
        )?.record;
      if (entry) canEditTime(state, actor, entry.personId);
    }
  }
  if (action === "week.finalize-inactive") {
    required(manages(actor));
    required(
      find(state.people, String(payload.personId)).active === false,
      "Administrative finalization is only for inactive people",
    );
    return;
  }
  if (action === "assignment.relocate" || action === "deliverable.relocate") {
    required(actor.type !== "Contractor");
    const moved = original.workRelocations?.find(
      (r) => r.recordId === payload.id,
    );
    const source =
      action === "assignment.relocate"
        ? original.assignments.find((t) => t.id === payload.id)?.projectId
        : original.deliverables.find((d) => d.id === payload.id)?.projectId;
    required(
      source &&
        canPlan(actor, getProject(state, actor, source)) &&
        canPlan(actor, getProject(state, actor, String(payload.projectId))),
    );
    return;
  }
  const key = typeof payload.id === "string" ? payload.id : "";
  if (
    action === "assignment.comment" ||
    action === "assignment.comments.read" ||
    action === "assignment.comment.react"
  ) {
    const task = find(state.assignments, key);
    getProject(state, actor, task.projectId);
    return;
  }
  let projectId =
    typeof payload.projectId === "string" ? payload.projectId : null;
  const assignment = original.assignments.find((t) => t.id === key);
  const review = original.reviews.find((r) => r.id === key);
  const time = original.timeEntries.find((t) => t.id === key);
  const timer = original.timers.find((t) => t.id === key);
  const change = original.changes.find((c) => c.id === key);
  const deliverable = original.deliverables.find((d) => d.id === key);
  const event = original.events.find((e) => e.id === key);
  const source = original.sources.find((s) => s.id === key);
  if (action.startsWith("project.") && action !== "project.create")
    projectId = key;
  projectId =
    projectId ??
    assignment?.projectId ??
    review?.projectId ??
    time?.projectId ??
    timer?.projectId ??
    change?.projectId ??
    deliverable?.projectId ??
    event?.projectId ??
    source?.projectId ??
    null;
  const project = projectId ? getProject(state, actor, projectId) : null;
  if (action === "organization.create" || action === "organization.update")
    required(manages(actor) && actor.type !== "Contractor");
  if (action === "studio.update" || action.startsWith("person.")) {
    required(isPartner(actor));
    if (
      "costRateCents" in payload ||
      "rateSettings" in payload ||
      ("relationship" in payload &&
        original.people.some((p) => p.id === key && p.rateSettings)) ||
      (action === "studio.update" &&
        payload.currency &&
        payload.currency !== original.studio.currency)
    )
      required(hasFinance(actor));
  }
  if (
    action === "project.create" ||
    ["offer.create", "offer.revise"].includes(action)
  )
    required(manages(actor) && hasFinance(actor));
  if (
    [
      "offer.from-proposal",
      "offer.issue",
      "offer.authorize",
      "opportunity.convert",
      "opportunity.win",
    ].includes(action)
  )
    required(isPartner(actor) && hasFinance(actor));
  if (action.startsWith("opportunity.") && action !== "opportunity.convert") {
    required(manages(actor));
    const previous = original.opportunities.find((o) => o.id === key);
    if (
      "valueCents" in payload ||
      "probability" in payload ||
      (action === "opportunity.update" && "currency" in payload) ||
      (action === "opportunity.update" && "source" in payload) ||
      (action === "opportunity.create" && payload.source)
    )
      required(hasFinance(actor));
  }
  if (
    [
      "assignment.create",
      "project.update",
      "project.phase",
      "project.reopen",
      "project.close",
      "project.delete",
      "project.restore",
      "deliverable.create",
      "deliverable.update",
      "deliverable.complete",
      "deliverable.obligation",
    ].includes(action)
  ) {
    required(project && canPlan(actor, project));
  }
  if (action === "project.update" && project) {
    if (
      "brief" in payload &&
      (project.offerId ||
        project.agreedDate !== null ||
        project.feeCents != null ||
        project.baselineFeeCents != null)
    )
      fail(
        "A known commercial baseline cannot be rewritten through a context update",
        409,
      );
    const previous = original.projects.find((item) => item.id === key);
    if (
      "commercialOwnerId" in payload &&
      payload.commercialOwnerId !== previous?.commercialOwnerId
    )
      required(isPartner(actor));
    if (previous) {
      const next = new Set([
        ...(Array.isArray(payload.memberIds)
          ? payload.memberIds
          : previous.memberIds),
        payload.commercialOwnerId === undefined
          ? previous.commercialOwnerId
          : payload.commercialOwnerId,
        payload.creativeOwnerId === undefined
          ? previous.creativeOwnerId
          : payload.creativeOwnerId,
        payload.deliveryOwnerId === undefined
          ? previous.deliveryOwnerId
          : payload.deliveryOwnerId,
      ]);
      if (
        state.people.some(
          (person) =>
            person.type === "Contractor" &&
            next.has(person.id) !== previous.memberIds.includes(person.id),
        )
      )
        required(isPartner(actor));
    }
  }
  if (action === "assignment.move") {
    required(
      assignment && project && state.assignments.some((t) => t.id === key),
    );
    required(
      contractorTaskPatchAllowed(
        actor,
        state.assignments.find((t) => t.id === key)!,
        action,
        payload,
      ),
      "Contractors can change only their own task progress.",
    );
    if ("makerId" in payload) {
      required(
        project && canPlan(actor, project),
        "Only the delivery owner or a studio manager can reassign work",
      );
      validateMaker(state, assignment!.projectId, String(payload.makerId));
    }
    for (const anchor of [payload.beforeId, payload.afterId])
      if (typeof anchor === "string")
        permittedBoardAnchor(state, actor, anchor);
  }
  if (action === "assignment.update") {
    const currentTask = state.assignments.find((t) => t.id === key);
    required(
      currentTask &&
        contractorTaskPatchAllowed(actor, currentTask, action, payload),
      "Contractors can change only their own task progress.",
    );
    required(
      assignment &&
        project &&
        (Object.keys(payload).every((k) =>
          ["id", "status", "blocker"].includes(k),
        ) ||
          canPlan(actor, project) ||
          state.assignments.find((t) => t.id === key)?.makerId === actor.id),
    );
    if (project && !canPlan(actor, project))
      required(
        ![
          "makerId",
          "reviewerId",
          "deliverableId",
          "dueDate",
          "reviewDate",
          "estimatedHours",
        ].some((k) => k in payload),
      );
  }
  if (action === "assignment.submit")
    required(
      assignment &&
        (manages(actor) ||
          state.assignments.find((t) => t.id === key)?.makerId === actor.id),
    );
  if (action === "assignment.review") {
    const task =
      review && state.assignments.find((t) => t.id === review.assignmentId);
    required(review && task?.reviewerId === actor.id);
    required(
      task!.makerId !== actor.id && review!.submittedBy !== actor.id,
      "A person cannot review their own submitted work",
    );
  }
  if (action === "change.approve") {
    required(
      change &&
        project &&
        (isPartner(actor) ||
          (canPlan(actor, project) &&
            change.classification !== "Additional scope" &&
            change.feeCents === 0)),
    );
    if (change?.feeCents) required(hasFinance(actor));
  }
  if (action === "change.create" && payload.feeCents)
    required(hasFinance(actor));
  if (action.startsWith("time.")) {
    canEditTime(
      state,
      actor,
      (payload.personId as string | undefined) ?? time?.personId ?? actor.id,
    );
    if (time?.projectId) getProject(state, actor, time.projectId);
  }
  if (action.startsWith("timer.") && timer) {
    required(timer.personId === actor.id);
    if (action === "timer.update" && timer.projectId)
      getProject(state, actor, timer.projectId);
  }
  if (action === "week.submit")
    required(!payload.personId || payload.personId === actor.id);
  if (action === "week.approve" || action === "week.return")
    authorizeWeekReview(state, actor, payload.personId, payload.reason);
  if (action === "event.update" || action === "event.delete")
    required(event && (event.organizerId === actor.id || isPartner(actor)));
  if (action === "source.create" && payload.audience === "finance")
    required(hasFinance(actor));
  if (action === "source.update") {
    required(source);
    required(project ? canPlan(actor, project) : manages(actor));
    if (source.audience === "finance") required(hasFinance(actor));
  }
  if ((action === "source.create" || action === "activity.note") && !projectId)
    required(actor.type !== "Contractor");
}

function retainsHistoricalTime(
  state: StudioState,
  previous: Partial<TimeEntry> | null | undefined,
  projectId: string | null,
  assignmentId: string | null | undefined,
) {
  return Boolean(
    previous?.id &&
      previous.projectId === projectId &&
      previous.assignmentId === (assignmentId ?? null) &&
      previous.attribution?.projectId === projectId &&
      previous.attribution?.assignmentId === (assignmentId ?? null) &&
      state.workRelocations?.some(
        (m) =>
          m.fromProjectId === projectId &&
          m.timeEntryIds.includes(previous.id!) &&
          (!assignmentId || m.taskIds.includes(assignmentId)),
      ),
  );
}

function timeMetadata(
  state: StudioState,
  projectId: string | null,
  assignmentId: string | null | undefined,
  input: { phase?: string | null; deliverableId?: string | null },
  previous?:
    | (Pick<
        TimeEntry,
        "projectId" | "assignmentId" | "phase" | "deliverableId"
      > &
        Partial<Pick<TimeEntry, "id" | "attribution">>)
    | null,
) {
  const task = assignmentId ? find(state.assignments, assignmentId) : null;
  const historical = retainsHistoricalTime(
    state,
    previous,
    projectId,
    assignmentId,
  );
  if (task && task.projectId !== projectId && !historical)
    fail("Assignment does not belong to this project");
  const sameProject = previous?.projectId === projectId;
  const sameAssignment =
    sameProject && previous?.assignmentId === (assignmentId ?? null);
  const phase =
    input.phase !== undefined
      ? input.phase
      : sameProject
        ? (previous?.phase ?? null)
        : null;
  // Saved attribution describes work when it happened. Moving a task later must
  // not silently relabel an existing entry during an unrelated correction.
  const deliverableId =
    input.deliverableId !== undefined
      ? input.deliverableId
      : sameAssignment
        ? (previous?.deliverableId ?? null)
        : (task?.deliverableId ?? null);
  const retainsSavedAttribution =
    sameAssignment && deliverableId === (previous?.deliverableId ?? null);
  if (deliverableId) {
    const deliverable = find(state.deliverables, deliverableId);
    if (
      !projectId ||
      (deliverable.projectId !== projectId &&
        !(historical && retainsSavedAttribution))
    )
      fail("Deliverable does not belong to this project");
    if (
      task &&
      task.deliverableId !== deliverableId &&
      !retainsSavedAttribution
    )
      fail("Assignment and deliverable do not match");
  }
  return { phase, deliverableId };
}

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("")
    .toUpperCase();
const handoffProjectPalette = [
  "#d98c57",
  "#718a6a",
  "#70939c",
  "#bc8b9a",
  "#8e91bd",
  "#c5caaf",
  "#b4c3d6",
  "#d8b3a6",
  "#b5c9bd",
  "#b9b4d2",
  "#d5c69c",
  "#c5bcab",
  "#b8c6d1",
  "#c69a78",
  "#809b8b",
  "#9e7e9c",
];
function handoffProjectColor(s: StudioState, opportunityId: string) {
  let seed = 0;
  for (const character of opportunityId)
    seed = (seed * 31 + character.charCodeAt(0)) >>> 0;
  const used = new Set(
    s.projects.map((project) => project.color.toLowerCase()),
  );
  for (let offset = 0; offset < handoffProjectPalette.length; offset++) {
    const color =
      handoffProjectPalette[(seed + offset) % handoffProjectPalette.length]!;
    if (!used.has(color)) return color;
  }
  for (let offset = 0; offset < 0x1000000; offset++) {
    const value = (seed + offset) & 0xffffff;
    const color = `#${value.toString(16).padStart(6, "0")}`;
    if (!used.has(color)) return color;
  }
  return fail("No distinct project colors remain", 409);
}
function hasMonetaryHistory(s: StudioState) {
  return (
    (s.governmentBids ?? []).some((bid) => bid.valueCents != null) ||
    (s.revenuePlans?.length ?? 0) > 0 ||
    (s.proposals ?? []).some(
      (p) =>
        p.budgetCents != null ||
        p.planningSnapshot != null ||
        p.expenses.some((e) =>
          Object.values(e.amounts).some((v) => v != null && v > 0),
        ) ||
        p.phases.some((f) => f.effort.some((e) => e.costRateCents != null)) ||
        p.options.some((o) => o.priceCents != null) ||
        p.retainers.some(
          (r) =>
            r.priceCents != null ||
            r.effort.some((e) => e.costRateCents != null) ||
            r.expenses.some((e) => e.amountCents != null),
        ),
    ) ||
    s.people.some(
      (p) => p.costRateCents != null || p.rateSettings?.amountCents != null,
    ) ||
    s.projects.some(
      (p) =>
        p.feeCents != null ||
        p.baselineFeeCents != null ||
        p.paymentTerms !== undefined,
    ) ||
    s.opportunities.some((o) => o.valueCents != null) ||
    s.offers.length > 0 ||
    s.invoices.length > 0 ||
    s.changes.some((c) => c.feeCents != null && c.feeCents !== 0) ||
    [...s.timeEntries, ...s.timers].some((t) => t.costRateCents != null)
  );
}

function applyCoreAction(
  s: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now = new Date(),
  external?: ExternalLookup,
  activity?: ActivityLookup,
  capture?: CrmCaptureLookup,
): {
  result: Record<string, unknown>;
  projectId: string | null;
  text: string;
  audience: "studio" | "project" | "finance";
} {
  required(actor.active !== false, "This account is inactive");
  assertContractorAction(actor, action, fail);
  if (
    [
      "assignment.move",
      "assignment.update",
      "assignment.submit",
      "assignment.review",
      "deliverable.update",
      "deliverable.obligation",
      "deliverable.complete",
      "change.approve",
    ].includes(action) &&
    raw &&
    typeof raw === "object"
  ) {
    const key = String((raw as Record<string, unknown>).id ?? "");
    const review = s.reviews.find((item) => item.id === key),
      task = s.assignments.find(
        (item) => item.id === (review?.assignmentId ?? key),
      );
    const projectId =
      task?.projectId ??
      s.deliverables.find((item) => item.id === key)?.projectId ??
      s.changes.find((item) => item.id === key)?.projectId;
    if (
      projectId &&
      canProject(actor, projectId) &&
      s.projects.find((item) => item.id === projectId)?.removedAt
    )
      fail("Restore this project before changing its work", 409);
  }
  if (
    raw &&
    typeof raw === "object" &&
    (action.startsWith("offer.") || action === "opportunity.convert")
  ) {
    const input = raw as Record<string, unknown>;
    const opportunityId =
      action === "offer.from-proposal"
        ? s.proposals?.find((p) => p.id === input.proposalId)?.opportunityId
        : action === "offer.create"
          ? input.opportunityId
          : action === "opportunity.convert"
            ? input.id
            : s.offers.find((o) => o.id === input.id)?.opportunityId;
    const opportunity = s.opportunities.find((o) => o.id === opportunityId);
    if (opportunity && isClosedOpportunityLifecycle(opportunity.lifecycle))
      fail(
        "Reopen this opportunity before changing offers or creating a project.",
        409,
      );
  }
  if (raw && typeof raw === "object") {
    const p = raw as Record<string, unknown>,
      task = s.assignments.find((t) => t.id === p.id),
      delivery = s.deliverables.find((d) => d.id === p.id),
      change = s.changes.find((c) => c.id === p.id);
    const workAction = [
      "assignment.create",
      "assignment.update",
      "assignment.move",
      "assignment.submit",
      "deliverable.create",
      "deliverable.update",
      "deliverable.complete",
      "deliverable.obligation",
      "change.approve",
    ].includes(action);
    const projectId = action.endsWith(".create")
      ? p.projectId
      : (task?.projectId ?? delivery?.projectId ?? change?.projectId);
    if (
      workAction &&
      s.projects.some(
        (project) => project.id === projectId && project.removedAt,
      )
    )
      fail("Restore this project before changing its work", 409);
    if (
      workAction &&
      s.projects.some(
        (project) => project.id === projectId && project.status === "Completed",
      )
    )
      fail("Reopen the completed project before changing its work.", 409);
  }
  if (action === "project.update" && raw && typeof raw === "object") {
    const p = raw as Record<string, unknown>;
    if (
      s.projects.some(
        (project) => project.id === p.id && project.status === "Completed",
      ) &&
      p.status &&
      p.status !== "Completed"
    )
      fail("Use Reopen project and record a reason.", 409);
  }
  const records = applyCrmRecordsAction(s, actor, action, raw, fail, now);
  if (records) return records;
  const growth = applyGrowthAction(s, actor, action, raw, fail, now);
  if (growth) return growth;
  const captured = applyCaptureImport(s, actor, action, raw, {
    lookup: capture ?? (() => undefined),
    fail,
    at: now.toISOString(),
    apply: (next, payload) =>
      applyAction(s, actor, next, payload, now, external, activity, capture),
  });
  if (captured) return captured;
  const relocated = applyRelocation(s, actor, action, raw, now, fail);
  if (relocated) return relocated;
  const commercial = applyCommercialAction(s, actor, action, raw, now, fail);
  if (commercial) return commercial;
  const win = applyWinAction(
    s,
    actor,
    action,
    raw,
    now,
    fail,
    (next, command, payload) =>
      applyAction(
        next,
        actor,
        command,
        payload,
        now,
        external,
        activity,
        capture,
      ),
    (next, project, deliverableId, phase) =>
      addProposalStaffing(
        next,
        actor,
        project,
        deliverableId,
        phase,
        now.toISOString(),
      ),
  );
  if (win) {
    invalidateOperationalReviews(s);
    return win;
  }
  const proposal = applyProposalAction(s, actor, action, raw, now, fail);
  if (proposal) return proposal;
  const timeOff = applyTimeOffAction(s, actor, action, raw, now, fail);
  if (timeOff) return timeOff;
  const officeHours = applyOfficeHoursAction(s, actor, action, raw, now, fail);
  if (officeHours) return officeHours;
  const mixtape = applyMixtapeAction(s, actor, action, raw, now, fail);
  if (mixtape) return mixtape;
  const governmentBid = applyGovernmentBidAction(
    s,
    actor,
    action,
    raw,
    now,
    fail,
  );
  if (governmentBid) return governmentBid;
  const finance = applyFinanceAction(s, actor, action, raw, now, {
    fail,
    getProject,
    external,
  });
  if (finance) return finance;
  if (action === "time.import.batch")
    return commitTimeImport(
      s,
      actor,
      parseCommandInput(action, raw, fail),
      now,
      splitTimer,
    );
  const connector = applyConnectorAction(s, actor, action, raw, {
    fail,
    activity: activity ?? (() => undefined),
    apply: (next, payload) =>
      applyAction(s, actor, next, payload, now, external, activity, capture),
  });
  if (connector) return connector;
  const at = now.toISOString();
  const workflowBefore = captureWorkflowPublications(
    s,
    actor,
    action,
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {},
  );
  let result: Record<string, unknown> = {};
  let projectId: string | null = null;
  let activityText = "";
  let audience: "studio" | "project" | "finance" = "studio";
  const affected = (pid: string) => {
    getProject(s, actor, pid);
    projectId = pid;
    audience = "project";
  };
  switch (action) {
    case "contractor.onboarding.update": {
      result = updateContractorOnboarding(s, actor, raw, at, fail);
      activityText = "";
      break;
    }
    case "followup.complete":
    case "followup.reschedule": {
      result = applyFollowUp(s, actor, action, raw, fail, at);
      activityText =
        action === "followup.complete"
          ? "Completed a relationship follow-up"
          : "Rescheduled a relationship follow-up";
      break;
    }
    case "interaction.log":
    case "interaction.update":
    case "interaction.remove":
    case "relationship.settings.update":
    case "opportunity.move": {
      result = applyRelationshipAction(s, actor, action, raw, fail, at);
      activityText =
        action === "interaction.log"
          ? "Recorded a relationship touch"
          : action === "interaction.remove"
            ? "Removed a mistaken relationship touch"
            : "Updated relationship context";
      break;
    }
    case "contact.create":
    case "contact.update":
    case "contact.affiliation.add":
    case "contact.affiliation.update": {
      required(manages(actor));
      const input = parseCommandInput(action, raw, fail);
      result = applyContactAction(
        s,
        actor,
        action,
        input as Record<string, unknown>,
        fail,
        at,
      );
      activityText =
        action === "contact.create"
          ? "Added a business contact"
          : action === "contact.update"
            ? "Updated a business contact"
            : "Updated a contact company connection";
      break;
    }
    case "person.details.update": {
      const targetId =
        raw &&
        typeof raw === "object" &&
        "id" in raw &&
        typeof raw.id === "string"
          ? raw.id
          : "";
      required(
        canAccessPersonalDetails(actor, targetId),
        "Only this person or an internal Partner can edit their personal details",
      );
      const p = parseCommandInput(action, raw, fail),
        target = find(s.people, p.id);
      target.personalDetails = {
        ...target.personalDetails,
        ...p.personalDetails,
      };
      target.revision = (target.revision ?? 1) + 1;
      s.schemaVersion = Math.max(s.schemaVersion ?? 1, 5);
      result = { id: target.id };
      activityText = "Updated personal contact details and preferences";
      audience = "finance";
      break;
    }
    case "engagement.confirm": {
      required(
        hasFinance(actor),
        "Only Partners can confirm executed contracts",
      );
      const p = parseCommandInput(action, raw, fail);
      const organization = find(s.organizations, p.organizationId),
        opportunity = find(s.opportunities, p.opportunityId);
      if (opportunity.organizationId !== organization.id)
        fail("The opportunity belongs to another client");
      for (const pid of p.projectIds) {
        const project = getProject(s, actor, pid);
        if (project.clientId !== organization.id)
          fail("The project belongs to another client");
      }
      if (
        p.privateEvidence.signed_status !== "fully_executed" ||
        p.privateEvidence.engagement_id !== p.engagementKey ||
        p.privateEvidence.signed_date !== p.signedDate
      )
        fail(
          "Exact fully executed engagement and signing-date evidence are required",
        );
      if (JSON.stringify(p.privateEvidence).length > 100000)
        fail("Split oversized evidence into reviewed records");
      s.confirmedEngagements ??= [];
      const existing = s.confirmedEngagements.find(
        (e) => e.engagementKey === p.engagementKey,
      );
      if (
        existing &&
        (existing.organizationId !== p.organizationId ||
          existing.opportunityId !== p.opportunityId)
      )
        fail(
          "This engagement already belongs to another client or opportunity",
          409,
        );
      const record = {
        ...p,
        id: existing?.id ?? id(),
        outcome: "Confirmed contracted" as const,
        recordedBy: actor.id,
        recordedAt: existing?.recordedAt ?? at,
        revision: (existing?.revision ?? 0) + 1,
      };
      if (existing) Object.assign(existing, record);
      else s.confirmedEngagements.push(record);
      opportunity.confirmedContracted = true;
      opportunity.revision++;
      s.schemaVersion = Math.max(s.schemaVersion ?? 1, 5);
      result = {
        id: record.id,
        engagementKey: p.engagementKey,
        existing: Boolean(existing),
      };
      audience = "finance";
      activityText = "Recorded verified contract execution";
      break;
    }
    case "engagement.review-hold": {
      required(hasFinance(actor));
      const p = parseCommandInput(action, raw, fail);
      if (JSON.stringify(p.details).length > 100000)
        fail("Split oversized review evidence");
      s.contractReviewHolds ??= {};
      s.contractReviewHolds[p.key] = p.details;
      s.schemaVersion = Math.max(s.schemaVersion ?? 1, 5);
      result = { key: p.key };
      audience = "finance";
      activityText =
        "Preserved unresolved signature evidence for Partner review";
      break;
    }
    case "operational.publish": {
      required(
        hasFinance(actor),
        "Only Partners can publish reviewed operational summaries",
      );
      const p = parseCommandInput(action, raw, fail);
      const record =
        operationalRecords(s, p.collection).find(
          (r) => operationalId(p.collection, r) === p.id,
        ) ?? fail("Record not found", 404);
      if (p.sourceHash !== operationalSourceHash(p.collection, record))
        fail(
          "The source content changed. Review the current content before publishing.",
          409,
        );
      if (!Object.keys(p.fields).length)
        fail("Choose at least one field to publish");
      for (const [key, value] of Object.entries(p.fields)) {
        if (!operationalFieldAllowed(p.collection, record, key))
          fail("This field cannot be published");
        if (
          ((p.collection === "personalDetails" && key === "website") ||
            (p.collection === "reviews" && key === "artifactUrl")) &&
          value !== record[key]
        )
          fail("Review the exact current link URL");
        if (
          key.endsWith(".url") &&
          value !==
            (record.links ?? []).find(
              (link: { id: string }) => key === `links.${link.id}.url`,
            )?.url
        )
          fail("Review the exact current link URL");
      }
      publishOperationalFields(s, p.collection, record, p.fields, actor.id, at);
      result = { id: p.id };
      activityText = "Published reviewed operational context";
      audience = "finance";
      break;
    }
    case "finance.plan.save":
      return saveRevenuePlan(s, actor, raw, now, fail);
    case "finance.project.save":
      return saveProjectFinancials(
        s,
        actor,
        parseCommandInput(action, raw, fail),
        now,
        fail,
      );
    case "studio.update": {
      required(isPartner(actor));
      const p = parseCommandInput(action, raw, fail);
      requirePatch(p);
      if (p.currency && p.currency !== s.studio.currency) {
        required(hasFinance(actor));
        if (hasMonetaryHistory(s))
          fail(
            "The accounting currency cannot change after monetary values or rates are recorded. Keep original currencies and use an explicit migration.",
            409,
          );
      }
      Object.assign(s.studio, p);
      s.studio.today = localDate(now.getTime(), s.studio.timezone);
      result = { id: s.studio.id ?? "studio" };
      activityText = "Updated studio settings";
      break;
    }
    case "person.rate.schedule": {
      required(hasFinance(actor));
      const p = parseCommandInput(action, raw, fail),
        person = find(s.people, p.id);
      if ((person.revision ?? 1) !== p.expectedPersonRevision)
        fail("This rate card changed. Review it again.", 409);
      if (p.to && p.to <= p.from)
        fail("The end date must be after the start date.");
      if (p.settings.amountCents === null && !p.confirmRemoval)
        fail(
          "Confirm removing the rate after reviewing affected proposals.",
          409,
        );
      const history = person.rateHistory ?? [];
      if (history.length >= 1000) fail("Rate history limit reached.");
      const overlaps = history.filter(
        (r) => (!r.to || p.from < r.to) && (!p.to || r.from < p.to),
      );
      if (overlaps.some((r) => r.to !== null || r.from >= p.from))
        fail(
          "These dates overlap an existing rate. Choose a non-overlapping interval.",
          409,
        );
      const next = history.map((r) =>
        overlaps.includes(r) ? { ...r, to: p.from } : r,
      );
      next.push({
        from: p.from,
        to: p.to,
        relationship: p.relationship,
        settings: p.settings,
        costRateCents: loadedRate(p.relationship, p.settings),
        recordedBy: actor.id,
        recordedAt: at,
      });
      person.rateHistory = next;
      person.revision = (person.revision ?? 1) + 1;
      result = { id: person.id };
      audience = "finance";
      activityText = `Recorded effective rate from ${p.from}${p.to ? " until " + p.to : ""}`;
      break;
    }
    case "person.create":
    case "person.update": {
      required(
        isPartner(actor),
        "Only an internal partner can manage people and access",
      );
      const creating = action === "person.create";
      const p = (
        creating
          ? parseCommandInput("person.create", raw, fail)
          : parseCommandInput("person.update", raw, fail)
      ) as Record<string, any>;
      if (!creating) requirePatch(p);
      if ("costRateCents" in p)
        required(hasFinance(actor), "Cost rates require financial access");
      const target = creating ? null : existingPerson(s, p.id);
      const previousPerson = target ? structuredClone(target) : null;
      const previousIdentity = target
        ? operationalReview(s, "people", target)?.fields
        : undefined;
      if (
        target?.id === actor.id &&
        ((p.role !== undefined && p.role !== "Partner") ||
          p.active === false ||
          p.type === "Contractor")
      )
        fail(
          "Another active partner must change your role or deactivate your account",
          409,
        );
      prepareContractorPersonPatch(s, actor, p, target, fail);
      const nextRole = p.role ?? target?.role,
        nextType = p.type ?? target?.type;
      if (
        p.financeAccess === true &&
        (nextRole !== "Partner" || nextType !== "Employee")
      )
        fail("Financial access is private to internal Partners");
      if (p.rateSettings || (p.relationship && target?.rateSettings)) {
        required(hasFinance(actor), "Rate settings require financial access");
        const rate = p.rateSettings ?? target!.rateSettings;
        p.costRateCents = loadedRate(
          p.relationship ??
            (target
              ? relationshipOf(target)
              : p.type === "Contractor"
                ? "External contractor"
                : "Internal contractor"),
          rate,
        );
        p.rateSettings = rate;
      } else if ("costRateCents" in p && target?.rateSettings) {
        // Legacy hourly updates replace the rate assumptions rather than leaving a stale calculator.
        p.rateSettings = {
          ...target.rateSettings,
          basis: "Hourly rate",
          amountCents: p.costRateCents,
          annualTeamCostCents: 0,
        };
      }
      if (
        p.email &&
        s.people.some(
          (person) =>
            person.id !== target?.id && person.email?.toLowerCase() === p.email,
        )
      )
        fail("A person with this email already exists", 409);
      if (p.projectIds) {
        if (new Set(p.projectIds).size !== p.projectIds.length)
          fail("Project access contains duplicate projects");
        p.projectIds.forEach((pid: string) => find(s.projects, pid));
      }
      if (target) {
        if (p.personalDetails)
          p.personalDetails = {
            ...target.personalDetails,
            ...p.personalDetails,
          };
        const losesPartner =
          (p.role !== undefined && p.role !== "Partner") ||
          p.active === false ||
          p.type === "Contractor";
        if (target.id === actor.id && losesPartner)
          fail(
            "Another active partner must change your role or deactivate your account",
            409,
          );
        if (
          target.role === "Partner" &&
          target.type !== "Contractor" &&
          target.active !== false &&
          losesPartner &&
          !s.people.some(
            (person) =>
              person.id !== target.id &&
              person.active !== false &&
              person.role === "Partner" &&
              person.type !== "Contractor",
          )
        )
          fail("The studio must keep at least one active partner", 409);
        Object.assign(target, p, {
          initials: initials(p.name ?? target.name),
          revision: (target.revision ?? 1) + 1,
        });
        if (target.role !== "Partner" || target.type !== "Employee")
          target.financeAccess = false;
        if (target.type === "Contractor" && p.projectIds)
          for (const project of s.projects) {
            const included =
              target.active !== false && target.projectIds.includes(project.id);
            const before = project.memberIds.includes(target.id);
            if (included && !before) {
              project.memberIds.push(target.id);
              project.revision++;
            }
            if (
              !included &&
              (before ||
                [
                  project.commercialOwnerId,
                  project.creativeOwnerId,
                  project.deliveryOwnerId,
                ].includes(target.id))
            )
              removeContractorProjectMembership(
                s,
                target,
                project,
                at,
                actor.id,
              );
          }
        if (previousPerson)
          settleContractorAccessTime(s, previousPerson, target, at, actor.id);
        result = { id: target.id };
        activityText = `Updated person: ${target.name}${p.active === false ? " (deactivated)" : ""}`;
      } else {
        const person: Person = {
          ...p,
          id: id(),
          initials: initials(p.name),
          color: p.color ?? defaultAvatarColor(p.name),
          active: true,
          revision: 1,
        } as Person;
        s.people.push(person);
        if (person.type === "Contractor")
          for (const pid of person.projectIds) {
            const project = find(s.projects, pid);
            project.memberIds.push(person.id);
            project.revision++;
          }
        result = { id: person.id };
        activityText = `Added person: ${person.name}`;
      }
      const savedPerson = find(s.people, String(result.id));
      if (savedPerson.type === "Contractor") {
        publishContractorIdentity(
          s,
          savedPerson,
          actor.id,
          at,
          previousPerson && previousIdentity
            ? { person: previousPerson, fields: previousIdentity }
            : undefined,
        );
        if (p.contractorContactId) {
          const contact = find(s.people, p.contractorContactId);
          publishContractorIdentity(s, contact, actor.id, at);
        }
      }
      if ("costRateCents" in p) {
        s.proposals = (s.proposals ?? []).map((proposal) => {
          const next = resolveProposalRates(proposal, s.people, s.studio.today);
          return JSON.stringify(next) === JSON.stringify(proposal)
            ? proposal
            : { ...next, revision: proposal.revision + 1, updatedAt: at };
        });
        audience = "finance";
      }
      break;
    }
    case "organization.create": {
      required(manages(actor) && actor.type !== "Contractor");
      const p = parseCommandInput(action, raw, fail);
      validateRelationshipCompanyPatch(s, actor, p, fail);
      if (p.notes) required(hasFinance(actor));
      if (p.primaryContactId && (p.contactName || p.email || p.phoneNumber))
        fail("Choose an existing contact or enter a new contact, not both.");
      initializeWorkReferences(s);
      const organizationId = id(),
        code =
          p.code ??
          clientCodeSuggestions(
            p.name,
            s.workReferenceRegistry!.clientCodes.map((c) => c.code),
          )[0];
      if (!code) fail("Enter a recognizable three or four letter client code.");
      const organization = { ...p, id: organizationId, revision: 1 };
      s.organizations.push(organization);
      try {
        reserveClientCode(s, organizationId, code!);
      } catch (error) {
        const choices = clientCodeSuggestions(
          p.name,
          s.workReferenceRegistry!.clientCodes.map((c) => c.code),
        );
        fail(
          (error instanceof Error ? error.message : "Code unavailable") +
            (choices.length
              ? " Available suggestions: " + choices.join(", ")
              : ""),
        );
      }
      const primary = p.primaryContactId;
      delete organization.primaryContactId;
      migrateCompanyContacts(s, organization);
      if (primary !== undefined)
        applyCompanyContactPatch(
          s,
          organization,
          { primaryContactId: primary },
          fail,
        );
      result = { id: organizationId };
      activityText = `Created organization: ${p.name}`;
      break;
    }
    case "organization.update": {
      required(manages(actor) && actor.type !== "Contractor");
      const p = parseCommandInput(action, raw, fail) as { id: string } & Record<
        string,
        unknown
      >;
      requirePatch(p);
      if ("notes" in p) required(hasFinance(actor));
      const organization = find(s.organizations, p.id);
      validateRelationshipCompanyPatch(s, actor, p, fail, organization);
      if (
        p.expectedOrganizationRevision !== undefined &&
        p.expectedOrganizationRevision !== (organization.revision ?? 1)
      )
        fail("This company changed. Reopen it before saving.", 409);
      if (p.code !== undefined && p.code !== organization.code) {
        initializeWorkReferences(s);
        required(
          isPartner(actor),
          "Only an internal Partner can change a client code",
        );
        if (typeof p.reason !== "string" || !p.reason.trim())
          fail("Give a reason for changing this client code");
        reserveClientCode(s, organization.id, String(p.code));
      }
      const {
        expectedOrganizationRevision: _expected,
        reason: _reason,
        ...patch
      } = p;
      applyCompanyContactPatch(s, organization, patch, fail);
      const companyFields = Object.fromEntries(
        Object.entries(patch).filter(
          ([key]) =>
            ![
              "contactName",
              "email",
              "phoneNumber",
              "primaryContactId",
            ].includes(key),
        ),
      );
      Object.assign(organization, companyFields, {
        revision: (organization.revision ?? 1) + 1,
      });
      result = { id: organization.id };
      activityText = `Updated client: ${organization.name}`;
      break;
    }
    case "deliverable.create": {
      const p = parseCommandInput(action, raw, fail);
      const project = getProject(s, actor, p.projectId);
      required(canPlan(actor, project));
      if (project.removedAt)
        fail("Restore this project before planning new work", 409);
      const did = id();
      s.deliverables.push({
        ...p,
        id: did,
        status: "In progress",
        revision: 1,
        obligations: p.obligations.map((o) => ({
          id: id(),
          label: o.label,
          satisfied: false,
          evidence: "",
        })),
      });
      if (project.status === "Completed") project.status = "Active";
      project.revision++;
      result = { id: did };
      affected(project.id);
      activityText = `Planned deliverable: ${p.title}`;
      break;
    }
    case "deliverable.update": {
      const p = parseCommandInput(action, raw, fail);
      requirePatch(p);
      const d = find(s.deliverables, p.id);
      const project = getProject(s, actor, d.projectId);
      required(canPlan(actor, project));
      if (p.obligations) {
        const used = new Set<string>();
        for (const item of p.obligations) {
          if (item.id && !d.obligations.some((o) => o.id === item.id))
            fail("An obligation does not belong to this deliverable");
          if (item.id && used.has(item.id))
            fail("Duplicate obligation identity");
          if (item.id) used.add(item.id);
        }
      }
      const changedScope =
        (p.title !== undefined && p.title !== d.title) ||
        (p.description !== undefined && p.description !== d.description) ||
        (p.obligations !== undefined &&
          JSON.stringify(
            p.obligations.map((o) => ({ id: o.id, label: o.label })),
          ) !==
            JSON.stringify(
              d.obligations.map((o) => ({ id: o.id, label: o.label })),
            ));
      if (changedScope) reopenCommitment(s, project, d.id);
      if (p.title !== undefined) d.title = p.title;
      if (p.description !== undefined) d.description = p.description;
      if (p.dueDate !== undefined) d.dueDate = p.dueDate;
      if (p.obligations)
        d.obligations = p.obligations.map((item) => {
          const existing = d.obligations.find((o) => o.id === item.id);
          return existing && existing.label === item.label
            ? existing
            : {
                id: item.id ?? id(),
                label: item.label,
                satisfied: false,
                evidence: "",
              };
        });
      d.revision++;
      result = { id: d.id };
      affected(project.id);
      activityText = `Updated deliverable: ${d.title} · ${p.reason}`;
      break;
    }
    case "assignment.create": {
      const p = parseCommandInput(action, raw, fail);
      const project = getProject(s, actor, p.projectId);
      required(canPlan(actor, project));
      if (project.removedAt)
        fail("Restore this project before planning new work", 409);
      const deliverable = find(s.deliverables, p.deliverableId);
      if (deliverable.projectId !== p.projectId)
        fail("Deliverable belongs to another project");
      validateMaker(s, p.projectId, p.makerId);
      if (p.reviewerId) validateMaker(s, p.projectId, p.reviewerId);
      const task: Assignment = {
        ...p,
        id: id(),
        status: "To do",
        version: 0,
        revision: 1,
        remainingUpdatedAt: at,
      };
      task.boardOrder = orderAtColumnEnd(s, actor, task.status, task.id);
      s.assignments.push(task);
      reopenCommitment(s, project, deliverable.id);
      result = { id: task.id };
      affected(p.projectId);
      activityText = `Created assignment: ${p.title}`;
      break;
    }
    case "assignment.move": {
      const p = parseCommandInput(action, raw, fail);
      const task = find(s.assignments, p.id),
        project = getProject(s, actor, task.projectId);
      required(assignmentDecisions(s, actor, task).canMove);
      required(
        contractorTaskPatchAllowed(actor, task, action, p),
        "Contractors can change only their own task progress.",
      );
      if (
        actor.type === "Contractor" &&
        p.status === task.status &&
        (p.blocker === undefined || p.blocker.trim() === task.blocker)
      ) {
        result = { id: task.id, status: task.status, moved: false };
        affected(task.projectId);
        activityText = "";
        break;
      }
      const reassign = p.makerId !== undefined && p.makerId !== task.makerId;
      if (p.makerId !== undefined) {
        required(
          canPlan(actor, project),
          "Only the delivery owner or a studio manager can reassign work",
        );
        validateMaker(s, task.projectId, p.makerId);
      }
      if (
        p.beforeId === task.id ||
        p.afterId === task.id ||
        (p.beforeId && p.beforeId === p.afterId)
      )
        fail(
          "Choose distinct neighboring cards, excluding the card being moved.",
        );
      let before = p.beforeId
        ? permittedBoardAnchor(s, actor, p.beforeId)
        : null;
      let after = p.afterId ? permittedBoardAnchor(s, actor, p.afterId) : null;
      const blocker = p.blocker === undefined ? task.blocker : p.blocker.trim();
      const blockerChanged = blocker !== task.blocker;
      const abandoned = p.abandoned ?? Boolean(task.abandoned);
      const abandonmentChanged = abandoned !== Boolean(task.abandoned);
      const visualColumn = p.blocker !== undefined || p.abandoned !== undefined;
      const destination = visualColumn
        ? kanbanColumn({ status: p.status, blocker, abandoned })
        : p.status;
      const matchesColumn = (item: Assignment) =>
        (visualColumn ? kanbanColumn(item) : item.status) === destination;
      for (const anchor of [before, after])
        if (anchor && !matchesColumn(anchor))
          fail(
            "The target column changed. Refresh before moving this card.",
            409,
          );
      if (after && before && compareKanbanAssignments(after, before) >= 0)
        fail(
          "The neighboring card order changed. Refresh before moving this card.",
          409,
        );
      const column = sortKanbanAssignments(
        s.assignments.filter(
          (item) =>
            item.id !== task.id &&
            matchesColumn(item) &&
            canProject(actor, item.projectId),
        ),
      );
      if (before && !after)
        after =
          column[column.findIndex((item) => item.id === before!.id) - 1] ??
          null;
      else if (after && !before)
        before =
          column[column.findIndex((item) => item.id === after!.id) + 1] ?? null;
      else if (!before && !after) after = column.at(-1) ?? null;
      const alreadyPlaced =
        task.status === p.status &&
        (!after || compareKanbanAssignments(after, task) < 0) &&
        (!before || compareKanbanAssignments(task, before) < 0);
      if (
        alreadyPlaced &&
        !reassign &&
        !blockerChanged &&
        !abandonmentChanged
      ) {
        result = { id: task.id, status: task.status, moved: false };
        affected(task.projectId);
        activityText = `Kept assignment position: ${task.title}`;
        break;
      }
      let order: string;
      try {
        order = boardOrderBetween(after, before, task.id);
      } catch (error) {
        fail(
          error instanceof Error
            ? error.message
            : "The board position could not be saved",
          409,
        );
      }
      const previousStatus = task.status;
      const previousColumn = kanbanColumn(task);
      if (
        previousStatus !== p.status ||
        reassign ||
        blockerChanged ||
        (abandonmentChanged && !abandoned)
      )
        applyAction(
          s,
          actor,
          "assignment.update",
          {
            id: task.id,
            ...(previousStatus !== p.status ? { status: p.status } : {}),
            ...(reassign ? { makerId: p.makerId } : {}),
            ...(blockerChanged || (abandonmentChanged && !abandoned)
              ? { blocker }
              : {}),
          },
          now,
        );
      else task.revision++;
      if (p.abandoned !== undefined) task.abandoned = abandoned;
      task.boardOrder = order!;
      result = { id: task.id, status: task.status, moved: true };
      affected(task.projectId);
      activityText =
        previousColumn === kanbanColumn(task)
          ? `Reordered assignment: ${task.title}`
          : `Moved assignment to ${assignmentStatusLabel(kanbanColumn(task))}: ${task.title}`;
      break;
    }
    case "assignment.update": {
      const p = parseCommandInput(action, raw, fail) as {
        id: string;
        supersedeVersion?: number;
      } & Partial<Assignment>;
      requirePatch(p);
      const task = find(s.assignments, p.id);
      const project = getProject(s, actor, task.projectId);
      required(
        contractorTaskPatchAllowed(
          actor,
          task,
          action,
          p as Record<string, unknown>,
        ),
        "Contractors can change only their own task progress.",
      );
      required(
        Object.keys(p).every((key) =>
          ["id", "status", "blocker"].includes(key),
        ) || assignmentDecisions(s, actor, task).canEdit,
      );
      if (!canPlan(actor, project))
        required(
          ![
            "makerId",
            "reviewerId",
            "deliverableId",
            "dueDate",
            "reviewDate",
            "estimatedHours",
          ].some((k) => k in p),
          "Only the delivery owner can reassign or reschedule work",
        );
      if (p.makerId) validateMaker(s, task.projectId, p.makerId);
      if (p.reviewerId) validateMaker(s, task.projectId, p.reviewerId);
      if (
        p.deliverableId &&
        find(s.deliverables, p.deliverableId).projectId !== task.projectId
      )
        fail("Deliverable belongs to another project");
      if (
        "estimatedHours" in p &&
        p.estimatedHours !== task.estimatedHours &&
        (task.status !== "To do" ||
          task.version > 0 ||
          s.timeEntries.some((entry) => entry.assignmentId === task.id))
      )
        fail(
          "The original estimate is retained once work starts. Update remaining effort instead.",
          409,
        );
      const previousStatus = task.status;
      const wasDone = task.status === "Done";
      const reviewerChanged =
        "reviewerId" in p && p.reviewerId !== task.reviewerId;
      const scopeChanged = (
        ["title", "description", "deliverableId"] as const
      ).some((key) => key in p && p[key] !== task[key]);
      const pending = s.reviews.find(
        (r) => r.assignmentId === task.id && r.status === "Pending",
      );
      if (
        pending &&
        (scopeChanged || reviewerChanged) &&
        p.supersedeVersion !== pending.version
      )
        fail(`Confirm replacing version ${pending.version} under review.`, 409);
      delete p.supersedeVersion;
      const transition = transitionAssignment(task, {
        type: "update",
        patch: p,
        scopeChanged,
        reviewerChanged,
      });
      Object.assign(p, transition.patch);
      Object.assign(task, p, { revision: task.revision + 1 });
      if ("remainingHours" in p) task.remainingUpdatedAt = at;
      if (task.unstaffedProposalHours && (task.remainingHours ?? 0) > 0)
        task.unstaffedProposalHours = 0;
      if (task.status !== "To do") {
        const deliverable = find(s.deliverables, task.deliverableId);
        if (deliverable.status === "Not started") {
          deliverable.status = "In progress";
          deliverable.revision++;
        }
      }
      if (transition.supersedePending)
        for (const r of s.reviews.filter(
          (r) => r.assignmentId === task.id && r.status === "Pending",
        ))
          r.status = "Superseded";
      task.status = transition.statusAfterSupersession;
      if (task.status !== "Done")
        reopenCommitment(
          s,
          project,
          task.deliverableId,
          scopeChanged ||
            wasDone ||
            find(s.deliverables, task.deliverableId).status === "Delivered",
        );
      if (task.status !== previousStatus)
        task.boardOrder = orderAtColumnEnd(s, actor, task.status, task.id);
      result = { id: task.id };
      affected(task.projectId);
      activityText = `Updated assignment: ${task.title}`;
      break;
    }
    case "assignment.submit": {
      const p = parseCommandInput(action, raw, fail);
      const task = find(s.assignments, p.id);
      getProject(s, actor, task.projectId);
      const decision = assignmentDecisions(s, actor, task).submission;
      if (!decision.allowed) fail(decision.reason, decision.status);
      const reviewer = s.people.find((person) => person.id === task.reviewerId);
      if (
        !reviewer ||
        reviewer.active === false ||
        !canProject(reviewer, task.projectId)
      )
        fail(
          "Appoint an active reviewer with project access before submitting this work",
          422,
        );
      if (task.reviewerId === task.makerId || task.reviewerId === actor.id)
        fail(
          "Choose a reviewer other than the assignee and submitter before submitting this work.",
          422,
        );
      const pending = s.reviews.find(
        (r) => r.assignmentId === task.id && r.status === "Pending",
      );
      if (pending && p.supersedeVersion !== pending.version)
        fail(`Confirm replacing version ${pending.version} under review.`, 409);
      const transition = transitionAssignment(task, { type: "submit" });
      if (transition.supersedePending)
        for (const r of s.reviews.filter(
          (r) => r.assignmentId === task.id && r.status === "Pending",
        ))
          r.status = "Superseded";
      const project = find(s.projects, task.projectId);
      reopenCommitment(s, project, task.deliverableId);
      if (p.clearBlocker) task.blocker = "";
      task.boardOrder = orderAtColumnEnd(s, actor, "In review", task.id);
      Object.assign(task, transition.patch);
      task.revision++;
      const deliverable = find(s.deliverables, task.deliverableId);
      if (deliverable.status === "Not started") {
        deliverable.status = "In progress";
        deliverable.revision++;
      }
      const reviewId = id();
      s.reviews.push({
        id: reviewId,
        assignmentId: task.id,
        projectId: task.projectId,
        reviewerId: task.reviewerId,
        submittedBy: actor.id,
        version: task.version,
        artifactUrl: p.artifactUrl,
        note: p.note,
        status: "Pending",
        decisionNote: "",
        submittedAt: at,
        decidedAt: null,
      });
      result = { id: reviewId, version: task.version };
      affected(task.projectId);
      activityText = `Submitted ${task.title} · version ${task.version}`;
      break;
    }
    case "assignment.review": {
      const p = parseCommandInput(action, raw, fail);
      const review = find(s.reviews, p.id);
      const task = find(s.assignments, review.assignmentId);
      const project = getProject(s, actor, task.projectId);
      const decision = reviewDecision(actor, project, task, review, p.version);
      if (!decision.allowed) fail(decision.reason, decision.status);
      const transition = transitionAssignment(task, {
        type: "decide",
        decision: p.decision,
      });
      review.status = p.decision;
      review.decisionNote = p.note;
      review.decidedAt = at;
      Object.assign(task, transition.patch);
      task.remainingUpdatedAt = at;
      task.revision++;
      task.boardOrder = orderAtColumnEnd(s, actor, task.status, task.id);
      result = { id: review.id };
      affected(task.projectId);
      activityText = `${p.decision}: ${task.title} · version ${review.version}`;
      break;
    }
    case "project.create": {
      required(manages(actor));
      const p = parseCommandInput(action, raw, fail);
      required(
        hasFinance(actor),
        "Creating a commercial project requires financial access",
      );
      find(s.organizations, p.clientId);
      [
        p.commercialOwnerId,
        p.creativeOwnerId,
        p.deliveryOwnerId,
        ...p.memberIds,
      ]
        .filter((personId): personId is string => personId !== null)
        .forEach((x) => activePerson(s, x));
      if (
        p.startDate &&
        [p.agreedDate, p.forecastDate].some(
          (date) => date && date < p.startDate!,
        )
      )
        fail("The project start date must be on or before its delivery dates");
      const project: Project = {
        ...p,
        id: id(),
        status: "Active",
        baselineFeeCents: p.feeCents,
        revision: 1,
      };
      grantProjectMembers(s, actor, project);
      s.projects.push(project);
      const did = id();
      s.deliverables.push({
        id: did,
        projectId: project.id,
        title: "Agreed delivery package",
        description:
          "Define the applicable outputs and completion evidence before delivery.",
        status: "In progress",
        dueDate: p.agreedDate,
        obligations: [
          {
            id: "scope",
            label: "Agreed outputs completed",
            satisfied: false,
            evidence: "",
          },
          {
            id: "handoff",
            label: "Handoff evidence recorded",
            satisfied: false,
            evidence: "",
          },
        ],
        revision: 1,
      });
      result = { id: project.id };
      affected(project.id);
      activityText = `Created project: ${p.name}`;
      break;
    }
    case "project.delete":
    case "project.restore": {
      const p = parseCommandInput(action, raw, fail);
      const project = getProject(s, actor, p.id);
      required(canPlan(actor, project));
      if (action === "project.delete") {
        const transition = projectTransition(project, { type: "remove", at });
        if (!transition.ok) return fail(transition.message, transition.status);
        if (
          s.assignments.some(
            (task) =>
              task.projectId === project.id &&
              !task.abandoned &&
              task.status !== "Done",
          )
        )
          fail(
            "Move or finish the open tasks before removing this project",
            409,
          );
        if (
          s.timers.some((timer) => timer.projectId === project.id) ||
          (s.pendingTimeIntervals ?? []).some(
            (item) =>
              item.timer.projectId === project.id &&
              (item.status === "needs-review" ||
                item.status === "needs-correction"),
          )
        )
          fail(
            "Stop and resolve captured time before removing this project",
            409,
          );
        Object.assign(project, transition.next);
        activityText = `Removed project: ${project.name}`;
      } else {
        const transition = projectTransition(project, { type: "restore" });
        if (!transition.ok) return fail(transition.message, transition.status);
        project.status = transition.next.status;
        delete project.removedAt;
        delete project.statusBeforeRemoval;
        activityText = `Restored project: ${project.name}`;
      }
      project.revision++;
      result = { id: project.id };
      affected(project.id);
      break;
    }
    case "project.phase": {
      const p = parseCommandInput(action, raw, fail),
        project = getProject(s, actor, p.id);
      required(canPlan(actor, project));
      if (project.removedAt)
        fail("Restore this project before changing it", 409);
      const phase = project.proposalPlan?.phases.find(
        (phase) => phase.deliverableId === p.phaseId,
      );
      if (!phase) fail("Choose a phase from the accepted proposal");
      project.activePhaseId = phase!.deliverableId;
      project.phase = phase!.name;
      project.revision++;
      if (safeWorkflowText(project.phase))
        publishOperationalFields(
          s,
          "projects",
          project,
          { phase: project.phase },
          actor.id,
          at,
          true,
        );
      result = { id: project.id };
      affected(project.id);
      activityText = "Selected the current proposal phase";
      break;
    }
    case "project.update": {
      const p = parseCommandInput(action, raw, fail);
      requirePatch(p);
      const project = getProject(s, actor, p.id);
      required(canPlan(actor, project));
      if (project.removedAt)
        fail("Restore this project before changing it", 409);
      if (
        [
          "operationalDescription",
          "operationalPurpose",
          "operationalDirection",
          "operationalBrief",
        ].some((field) => field in p)
      ) {
        required(
          hasFinance(actor),
          "Only Partners can publish reviewed operational summaries",
        );
        Object.assign(p, {
          operationalReviewedBy: actor.id,
          operationalReviewedAt: at,
        });
      }
      if (
        project.proposalPlan &&
        p.phase !== undefined &&
        p.phase !== project.phase
      )
        fail(
          "Select a phase from the accepted proposal with project.phase",
          409,
        );
      const startDate =
          p.startDate === undefined ? project.startDate : p.startDate,
        forecastDate =
          p.forecastDate === undefined ? project.forecastDate : p.forecastDate;
      if (
        ("startDate" in p || "forecastDate" in p) &&
        startDate &&
        [project.agreedDate, forecastDate].some(
          (date) => date && date < startDate,
        )
      )
        fail("The project start date must be on or before its delivery dates");
      if (
        "brief" in p &&
        (project.offerId ||
          project.agreedDate !== null ||
          project.feeCents != null ||
          project.baselineFeeCents != null)
      )
        fail(
          "A known commercial baseline cannot be rewritten through a context update",
          409,
        );
      if (p.status) {
        const transition = projectTransition(project, {
          type: "set-status",
          status: p.status,
          reason: p.reason ?? "",
        });
        if (!transition.ok) return fail(transition.message, transition.status);
      }
      if (
        "commercialOwnerId" in p &&
        p.commercialOwnerId !== project.commercialOwnerId
      )
        required(
          isPartner(actor),
          "Only a partner can change commercial responsibility",
        );
      for (const field of [
        "commercialOwnerId",
        "creativeOwnerId",
        "deliveryOwnerId",
      ] as const)
        if (p[field] && p[field] !== project[field]) activePerson(s, p[field]!);
      if (p.memberIds) {
        if (new Set(p.memberIds).size !== p.memberIds.length)
          fail("Project membership contains duplicate people");
        p.memberIds.forEach((personId) =>
          project.memberIds.includes(personId)
            ? existingPerson(s, personId)
            : activePerson(s, personId),
        );
      }
      if (
        p.links &&
        new Set(p.links.map((link) => link.id)).size !== p.links.length
      )
        fail("Project links must have unique identities");
      const membershipChanged =
        p.memberIds !== undefined ||
        p.commercialOwnerId !== undefined ||
        p.creativeOwnerId !== undefined ||
        p.deliveryOwnerId !== undefined;
      const oldMembers = [...project.memberIds];
      // Explicit removal also removes descriptive ownership; owner synchronization
      // must never resurrect a contractor's old grant on a later project edit.
      if (p.memberIds)
        for (const personId of oldMembers) {
          const member = existingPerson(s, personId);
          if (member.type === "Contractor" && !p.memberIds.includes(personId))
            for (const field of [
              "commercialOwnerId",
              "creativeOwnerId",
              "deliveryOwnerId",
            ] as const)
              if (
                project[field] === personId &&
                (p[field] === undefined || p[field] === personId)
              )
                p[field] = null;
        }
      const nextMembers = new Set([
        ...(p.memberIds ?? project.memberIds),
        p.commercialOwnerId === undefined
          ? project.commercialOwnerId
          : p.commercialOwnerId,
        p.creativeOwnerId === undefined
          ? project.creativeOwnerId
          : p.creativeOwnerId,
        p.deliveryOwnerId === undefined
          ? project.deliveryOwnerId
          : p.deliveryOwnerId,
      ]);
      if (
        membershipChanged &&
        s.people.some(
          (person) =>
            person.type === "Contractor" &&
            nextMembers.has(person.id) !== oldMembers.includes(person.id),
        )
      )
        required(
          isPartner(actor),
          "Only a partner can change external collaborator access",
        );
      const newContractorGrants =
        membershipChanged &&
        s.people.some(
          (person) =>
            person.type === "Contractor" &&
            nextMembers.has(person.id) &&
            !person.projectIds.includes(project.id),
        );
      if (newContractorGrants) {
        required(
          isPartner(actor),
          "Only a partner can grant access to an external collaborator",
        );
        assertAccessReview(s, p, fail);
      }
      const { reason, accessReviewedRevision, ...updates } = p;
      Object.assign(project, updates, { revision: project.revision + 1 });
      if (membershipChanged) {
        for (const member of s.people.filter(
          (person) =>
            person.type === "Contractor" &&
            (oldMembers.includes(person.id) ||
              person.projectIds.includes(project.id)),
        ))
          if (!nextMembers.has(member.id)) {
            const previous = structuredClone(member);
            member.projectIds = member.projectIds.filter(
              (pid) => pid !== project.id,
            );
            member.revision = (member.revision ?? 1) + 1;
            removeContractorProjectMembership(s, member, project, at, actor.id);
            settleContractorAccessTime(s, previous, member, at, actor.id);
          }
        grantProjectMembers(s, actor, project, Boolean(newContractorGrants));
      }
      result = { id: project.id };
      affected(project.id);
      activityText = `Updated the current plan for ${project.name}${reason ? `: ${reason}` : ""}`;
      break;
    }
    case "source.create": {
      const p = parseCommandInput(action, raw, fail);
      validateSourceCompany(s, p, fail);
      if (p.organizationId)
        required(manages(actor) && actor.type !== "Contractor");
      if (p.projectId) affected(p.projectId);
      else required(actor.type !== "Contractor");
      if ("operationalContent" in p || "operationalTitle" in p) {
        required(
          hasFinance(actor),
          "Only Partners can publish reviewed operational summaries",
        );
        Object.assign(p, {
          operationalReviewedBy: actor.id,
          operationalReviewedAt: at,
        });
      }
      if (privateFinancialRecord(p)) {
        required(hasFinance(actor));
        p.audience = "finance";
      }
      if (!p.content && !p.url) fail("Add source content or a link");
      if (p.externalId && s.sources.some((x) => x.externalId === p.externalId))
        fail("This source identity already exists", 409);
      const sourceId = id();
      s.sources.push({
        ...p,
        id: sourceId,
        provider: "Manual",
        externalId: p.externalId ?? sourceId,
        author: p.author ?? actor.name,
        occurredAt: p.occurredAt ?? at,
        capturedAt: at,
        version: 1,
        availability: p.content ? "Readable" : "Link only",
      });
      result = { id: sourceId };
      activityText = `Added source: ${p.title}`;
      audience = p.audience;
      break;
    }
    case "source.link": {
      required(hasFinance(actor));
      const p = parseCommandInput(action, raw, fail),
        source = find(s.sources, p.id),
        opp = find(s.opportunities, p.opportunityId);
      if (isClosedOpportunityLifecycle(opp.lifecycle))
        fail("Reopen this opportunity before linking evidence.", 409);
      if (source.version !== p.expectedVersion)
        fail("Source changed. Review the latest version.", 409);
      const clientId =
        source.organizationId ??
        s.projects.find((project) => project.id === source.projectId)?.clientId;
      if (clientId && clientId !== opp.organizationId)
        fail("Source belongs to another client.");
      const offer = p.offerId ? find(s.offers, p.offerId) : null;
      if (offer && (offer.opportunityId !== opp.id || offer.status !== "Draft"))
        fail(
          "Only an offer draft for this opportunity can receive evidence.",
          409,
        );
      const target = offer ?? opp;
      if ((target.sourceLinks?.length ?? 0) >= 100)
        fail("Source link limit reached.");
      if (
        target.sourceLinks?.some(
          (link) => link.id === source.id && link.version === source.version,
        )
      )
        fail("This source version is already linked.", 409);
      (target.sourceLinks ??= []).push({
        id: source.id,
        version: source.version,
        title: source.title,
        content: source.content,
        url: source.url,
        linkedAt: at,
        linkedBy: actor.id,
      });
      opp.revision++;
      result = { id: source.id };
      audience = "finance";
      activityText = "Linked an exact source version to commercial work";
      break;
    }
    case "source.update": {
      const p = parseCommandInput(action, raw, fail);
      requirePatch(p);
      const source = find(s.sources, p.id);
      if (
        p.expectedVersion !== undefined &&
        p.expectedVersion !== source.version
      )
        fail(
          "This source changed. Load the latest version before editing.",
          409,
        );
      delete p.expectedVersion;
      requirePatch(p);
      if (source.capture)
        fail(
          "Captured evidence is retained exactly as reviewed. Add a separate note to correct its context.",
          409,
        );
      validateSourceCompany(s, { ...source, ...p }, fail);
      if (p.organizationId !== undefined)
        required(manages(actor) && actor.type !== "Contractor");
      if (source.projectId) {
        const project = getProject(s, actor, source.projectId);
        required(canPlan(actor, project));
        affected(project.id);
      } else required(manages(actor));
      if ("operationalContent" in p || "operationalTitle" in p) {
        required(
          hasFinance(actor),
          "Only Partners can publish reviewed operational summaries",
        );
        Object.assign(p, {
          operationalReviewedBy: actor.id,
          operationalReviewedAt: at,
        });
      }
      if (!hasFinance(actor))
        required(
          source.audience !== "finance",
          "Financial evidence is private to Partners",
        );
      if (privateFinancialRecord({ ...source, ...p }))
        required(hasFinance(actor));
      if (p.content !== undefined && !p.content && !source.url)
        fail("Add source content or a link");
      if (
        (p.content !== undefined || p.title !== undefined) &&
        !("operationalContent" in p || "operationalTitle" in p)
      ) {
        delete source.operationalReviewedBy;
        delete source.operationalReviewedAt;
      }
      if ((source.history?.length ?? 0) >= 1000)
        fail("This source has reached its correction history limit.");
      (source.history ??= []).push({
        version: source.version,
        title: source.title,
        content: source.content,
        occurredAt: source.occurredAt,
        changedBy: actor.id,
        changedAt: at,
      });
      Object.assign(source, p, { version: source.version + 1 });
      if (privateFinancialRecord(source)) source.audience = "finance";
      source.availability = source.content ? "Readable" : "Link only";
      result = { id: source.id };
      audience = source.audience;
      activityText = `Corrected source context: ${source.title}`;
      break;
    }
    case "opportunity.create":
    case "opportunity.update": {
      required(manages(actor));
      const isNew = action.endsWith("create");
      const p = (
        isNew
          ? parseCommandInput("opportunity.create", raw, fail)
          : parseCommandInput("opportunity.update", raw, fail)
      ) as Record<string, any>;
      if (!isNew) requirePatch(p);
      for (const key of ["contactId", "referrerContactId"])
        if (p[key] && !s.contacts?.some((contact) => contact.id === p[key]))
          fail("Choose an existing contact");
      const categoryClientId =
        p.organizationId ??
        (isNew ? "" : find(s.opportunities, p.id).organizationId);
      if (categoryClientId && p.category != null)
        fail(
          "Category comes from the linked client. Edit the client to change it.",
        );
      if ("valueCents" in p || "probability" in p) required(hasFinance(actor));
      if (p.organizationId) find(s.organizations, p.organizationId);
      if (p.ownerId) activePerson(s, p.ownerId);
      if ("sharedDescription" in p || "sharedNextAction" in p) {
        required(
          hasFinance(actor),
          "Only Partners can publish reviewed operational summaries",
        );
        Object.assign(p, {
          operationalReviewedBy: actor.id,
          operationalReviewedAt: at,
        });
      }
      if (
        !isNew &&
        p.expectedOpportunityRevision !== undefined &&
        p.expectedOpportunityRevision !== find(s.opportunities, p.id).revision
      )
        fail("This opportunity changed. Reopen it before saving.", 409);
      const transition = opportunityTransition(
        isNew ? null : find(s.opportunities, p.id),
        p,
      );
      if (!transition.ok) return fail(transition.message);
      if (isNew) {
        p.stageEnteredOn = relationshipDate(at, s.studio.timezone);
        if (p.source)
          required(
            hasFinance(actor),
            "Commercial buying evidence requires financial access",
          );
        p.id = id();
        s.opportunities.push({
          ...p,
          revision: 1,
          valueCents: p.valueCents ?? null,
          probability: p.probability ?? null,
        } as any);
      } else {
        const opp = find(s.opportunities, p.id);
        if (
          opp.convertedProjectId &&
          Object.keys(p).some(
            (key) =>
              ![
                "id",
                "expectedOpportunityRevision",
                "stage",
                "lifecycle",
                "closeReason",
                "closeNote",
                "reopenReason",
              ].includes(key),
          )
        )
          fail(
            "Only stage and status can change after project handoff. Open the project to manage the authorized work.",
          );
        if (
          p.organizationId !== undefined &&
          p.organizationId !== opp.organizationId &&
          s.offers.some(
            (offer) =>
              offer.opportunityId === opp.id &&
              (offer.status !== "Draft" || offer.proposalSource),
          )
        )
          fail(
            "An issued or prepared proposal offer is bound to this client. Create a separate opportunity for another organization.",
            409,
          );
        if (p.currency && p.currency !== opp.currency) {
          required(
            hasFinance(actor),
            "Changing a fee currency requires financial access",
          );
          if (
            s.revenuePlans?.some((plan) =>
              plan.opportunityBilling.some(
                (entry) => entry.opportunityId === opp.id,
              ),
            )
          )
            fail(
              "Remove this opportunity from saved revenue plans before changing its currency.",
              409,
            );
        }
        if ("source" in p)
          required(
            hasFinance(actor),
            "Commercial buying evidence is private to Partners",
          );
        if ("currency" in p)
          required(hasFinance(actor), "Fee currency is private to Partners");
        if (transition.stageChanged)
          opp.stageEnteredOn = relationshipDate(at, s.studio.timezone);
        if (transition.clearClose) {
          p.closeReason = null;
          p.closeNote = "";
        }
        delete p.expectedOpportunityRevision;
        delete p.reopenReason;
        Object.assign(opp, p, { revision: opp.revision + 1 });
      }
      if (categoryClientId) delete find(s.opportunities, p.id).category;
      result = { id: p.id };
      activityText = isNew
        ? "Created an opportunity"
        : (raw as { reopenReason?: string }).reopenReason
          ? `Reopened opportunity: ${(raw as { reopenReason: string }).reopenReason}`
          : "Updated an opportunity";
      audience = "studio";
      break;
    }
    case "offer.from-proposal": {
      required(isPartner(actor) && hasFinance(actor));
      const p = parseCommandInput(action, raw, fail);
      const proposal = find(s.proposals ?? [], p.proposalId),
        draft = proposalOfferDraft(proposal, s, p, fail);
      const offerId = id(),
        version =
          1 +
          Math.max(
            0,
            ...s.offers
              .filter((item) => item.opportunityId === draft.opportunityId)
              .map((item) => item.version),
          );
      s.offers.push({
        ...draft,
        id: offerId,
        status: "Draft",
        version,
        artifactHash: createHash("sha256")
          .update(draft.artifactText)
          .digest("hex"),
        issueEvidence: "",
        authorizationEvidence: "",
        authorizedBy: null,
        createdAt: at,
        issuedAt: null,
        authorizedAt: null,
      });
      result = { id: offerId };
      audience = "finance";
      activityText = "Created an exact offer from a prepared proposal package";
      break;
    }
    case "offer.revise": {
      required(manages(actor) && hasFinance(actor));
      const p = parseCommandInput(action, raw, fail),
        previous = find(s.offers, p.id);
      if (find(s.opportunities, previous.opportunityId).convertedProjectId)
        fail(
          "This opportunity is already handed off. Record a project change.",
          409,
        );
      if (
        ((p.scope !== undefined && p.scope !== previous.scope) ||
          (p.feeCents !== undefined && p.feeCents !== previous.feeCents)) &&
        !p.artifactText
      )
        fail(
          "Provide the complete revised offer text with scope or price changes",
        );
      const { id: _, ...patch } = p,
        offerId = id();
      const revised = {
        ...structuredClone(previous),
        ...patch,
        id: offerId,
        supersedesOfferId: previous.id,
        version:
          1 +
          Math.max(
            0,
            ...s.offers
              .filter((item) => item.opportunityId === previous.opportunityId)
              .map((item) => item.version),
          ),
        status: "Draft" as const,
        issueEvidence: "",
        authorizationEvidence: "",
        authorizedBy: null,
        createdAt: at,
        issuedAt: null,
        authorizedAt: null,
      };
      // A manually changed contract no longer certifies the prepared plan as its scope.
      if (
        revised.scope !== previous.scope ||
        revised.feeCents !== previous.feeCents ||
        revised.artifactText !== previous.artifactText
      )
        delete revised.proposalSource;
      revised.artifactHash = createHash("sha256")
        .update(revised.artifactText ?? "")
        .digest("hex");
      s.offers.push(revised);
      result = { id: offerId };
      audience = "finance";
      activityText = "Prepared an immutable revision of an offer";
      break;
    }
    case "offer.create": {
      required(hasFinance(actor) && manages(actor));
      const p = parseCommandInput(action, raw, fail);
      find(s.opportunities, p.opportunityId);
      const offerId = id();
      const version =
        1 +
        Math.max(
          0,
          ...s.offers
            .filter((o) => o.opportunityId === p.opportunityId)
            .map((o) => o.version),
        );
      s.offers.push({
        ...p,
        id: offerId,
        status: "Draft",
        version,
        artifactHash: createHash("sha256").update(p.artifactText).digest("hex"),
        issueEvidence: "",
        authorizationEvidence: "",
        authorizedBy: null,
        createdAt: at,
        issuedAt: null,
        authorizedAt: null,
      });
      result = { id: offerId };
      audience = "finance";
      activityText = "Prepared a new offer version";
      break;
    }
    case "offer.issue": {
      required(isPartner(actor) && hasFinance(actor));
      const p = parseCommandInput(action, raw, fail);
      const offer = find(s.offers, p.id),
        opp = find(s.opportunities, offer.opportunityId);
      const transition = offerTransition(offer, opp, { type: "issue" });
      if (!transition.ok) return fail(transition.message, transition.status);
      offer.artifactHash = createHash("sha256")
        .update(offer.artifactText!)
        .digest("hex");
      offer.status = transition.next.status;
      offer.issueEvidence = p.evidence;
      offer.issuedAt = at;
      if (opp.stage !== transition.next.opportunityStage)
        opp.stageEnteredOn = relationshipDate(at, s.studio.timezone);
      opp.stage = transition.next.opportunityStage;
      opp.revision++;
      result = { id: offer.id };
      audience = "finance";
      activityText =
        "Recorded external offer issuance evidence; no message sent";
      break;
    }
    case "offer.authorize": {
      required(isPartner(actor) && hasFinance(actor));
      const p = parseCommandInput(action, raw, fail);
      const offer = find(s.offers, p.id),
        opp = find(s.opportunities, offer.opportunityId);
      const transition = offerTransition(offer, opp, {
        type: "authorize",
        newerVersionExists: s.offers.some(
          (item) =>
            item.opportunityId === offer.opportunityId &&
            item.version > offer.version,
        ),
        acknowledgeOlderVersion: !!p.acknowledgeOlderVersion,
      });
      if (!transition.ok) return fail(transition.message, transition.status);
      offer.status = transition.next.status;
      offer.authorizationEvidence = p.evidence;
      offer.authorizedBy = actor.id;
      offer.authorizedAt = at;
      if (opp.stage !== transition.next.opportunityStage)
        opp.stageEnteredOn = relationshipDate(at, s.studio.timezone);
      opp.stage = transition.next.opportunityStage;
      opp.revision++;
      result = { id: offer.id };
      audience = "finance";
      activityText = "Recorded authorization against an issued offer version";
      break;
    }
    case "opportunity.convert": {
      required(isPartner(actor) && hasFinance(actor));
      const p = parseCommandInput(action, raw, fail);
      const opp = find(s.opportunities, p.id);
      const offer = find(s.offers, p.offerId);
      if (opp.convertedProjectId) {
        if (find(s.projects, opp.convertedProjectId).offerId !== offer.id)
          fail(
            "This opportunity was already converted from a different offer. Record a change to the existing agreement.",
            409,
          );
        result = { id: opp.convertedProjectId, existing: true };
        break;
      }
      const transition = handoffTransition(opp, offer, !!p.importProposalPlan);
      if (!transition.ok) return fail(transition.message, transition.status);
      activePerson(s, p.creativeOwnerId);
      activePerson(s, p.deliveryOwnerId);
      const billingYear = p.expectedBillingDate
        ? Number(p.expectedBillingDate.slice(0, 4))
        : null;
      if (billingYear !== null) {
        if (billingYear < 2000 || billingYear > 2100)
          fail("Expected billing date must be between 2000 and 2100");
        const existingPlan = s.revenuePlans?.find(
          (item) =>
            item.year === billingYear && item.currency === offer.currency,
        );
        if (
          existingPlan &&
          existingPlan.projectBilling.length +
            existingPlan.opportunityBilling.length >=
            1000
        )
          fail("A revenue plan can contain at most 1,000 billing references");
      }
      if (p.importProposalStaffing && !p.importProposalPlan)
        fail("Add the proposal phases to staff them from the proposal");
      // Checked before anything is written, so a stale team plan cannot leave a half-staffed project.
      const staffing =
        p.importProposalStaffing && offer.proposalSource
          ? proposalHandoffStaffing(s, offer.proposalSource)
          : null;
      if (staffing && !staffing.available) fail(staffing.reason, 409);
      const pid = id();
      const did = id();
      const memberIds = [
        ...new Set([actor.id, p.creativeOwnerId, p.deliveryOwnerId]),
      ];
      const converted: Project = {
        id: pid,
        name: p.name ?? opp.name,
        clientId: opp.organizationId,
        description: opp.description,
        purpose: opp.description,
        direction: "",
        phase: "Kickoff",
        status: "Active",
        health: "On track",
        color: handoffProjectColor(s, opp.id),
        commercialOwnerId: actor.id,
        creativeOwnerId: p.creativeOwnerId,
        deliveryOwnerId: p.deliveryOwnerId,
        memberIds,
        agreedDate: p.agreedDate,
        forecastDate: p.agreedDate,
        feeCents: offer.feeCents,
        baselineFeeCents: offer.feeCents,
        currency: offer.currency,
        brief: offer.scope,
        links: [],
        revision: 1,
        offerId: offer.id,
        opportunityId: opp.id,
      };
      grantProjectMembers(s, actor, converted);
      s.projects.push(converted);
      s.deliverables.push({
        id: did,
        projectId: pid,
        title: "Authorized scope",
        description: offer.scope,
        status: "Not started",
        dueDate: p.agreedDate,
        obligations: [
          {
            id: "outputs",
            label: "Authorized outputs complete",
            satisfied: false,
            evidence: "",
          },
          {
            id: "handoff",
            label: "Client acceptance and handoff evidence",
            satisfied: false,
            evidence: "",
          },
        ],
        revision: 1,
      });
      if (p.importProposalPlan && offer.proposalSource) {
        const source = offer.proposalSource,
          phaseIds: string[] = [];
        converted.startDate = source.startDate;
        for (const phase of source.phases) {
          const { dueDate } = handoffPhaseDates(
              source.startDate,
              phase.startWeek,
              phase.endWeek,
            ),
            phaseId = id();
          phaseIds.push(phaseId);
          s.deliverables.push({
            id: phaseId,
            projectId: pid,
            title: phase.name,
            description: phase.deliverables,
            status: "Not started",
            dueDate,
            obligations: [
              {
                id: "review-plan",
                label: "Confirm phase outputs and timing before production",
                satisfied: false,
                evidence: "",
              },
            ],
            revision: 1,
          });
        }
        if (staffing?.available)
          staffing.phases.forEach((phase, index) => {
            addProposalStaffing(
              s,
              actor,
              converted,
              phaseIds[index]!,
              phase,
              at,
            );
          });
      }
      const assignmentId = id();
      s.assignments.push({
        id: assignmentId,
        boardOrder: orderAtColumnEnd(s, actor, "To do", assignmentId),
        projectId: pid,
        deliverableId: did,
        title: "Confirm the delivery plan and kickoff requirements",
        description:
          "Confirm the approved brief, completion obligations, production and review capacity, and any start requirements before scheduling production.",
        makerId: p.deliveryOwnerId,
        reviewerId: p.creativeOwnerId,
        status: "To do",
        dueDate: p.kickoffDueDate ?? null,
        estimatedHours: p.kickoffEstimatedHours ?? null,
        remainingHours: p.kickoffEstimatedHours ?? null,
        remainingUpdatedAt: at,
        blocker: "",
        version: 0,
        revision: 1,
      });
      if (p.expectedBillingDate) {
        const year = billingYear!;
        const plans = (s.revenuePlans ??= []);
        const plan = plans.find(
          (item) => item.year === year && item.currency === offer.currency,
        );
        if (plan) {
          if (!plan.projectBilling.some((entry) => entry.projectId === pid))
            plan.projectBilling.push({
              projectId: pid,
              date: p.expectedBillingDate,
            });
          plan.updatedAt = at;
          plan.updatedBy = actor.id;
        } else
          plans.push({
            year,
            currency: offer.currency,
            goalCents: null,
            projectBilling: [{ projectId: pid, date: p.expectedBillingDate }],
            opportunityBilling: [],
            updatedAt: at,
            updatedBy: actor.id,
          });
      }
      promoteStudioSchema(s);
      opp.lifecycle = transition.next.lifecycle;
      opp.stage = transition.next.stage;
      opp.convertedProjectId = pid;
      opp.revision++;
      result = { id: pid };
      affected(pid);
      audience = "finance";
      activityText =
        "Converted the exact authorized offer into a project baseline";
      break;
    }
    case "change.create": {
      const p = parseCommandInput(action, raw, fail);
      affected(p.projectId);
      if (p.feeCents !== 0) required(hasFinance(actor));
      if (p.sourceId) {
        const src = find(s.sources, p.sourceId);
        required(visibleState(s, actor).sources.some((x) => x.id === src.id));
        if (src.projectId && src.projectId !== p.projectId)
          fail("Source belongs to another project");
      }
      const cid = id();
      s.changes.push({
        ...p,
        id: cid,
        status: "Proposed",
        createdBy: actor.id,
        approvedBy: null,
        createdAt: at,
      });
      result = { id: cid };
      activityText = `Proposed change: ${p.title}`;
      break;
    }
    case "change.approve": {
      const p = parseCommandInput(action, raw, fail);
      const change = find(s.changes, p.id);
      const project = getProject(s, actor, change.projectId);
      required(
        isPartner(actor) ||
          (canPlan(actor, project) &&
            change.classification !== "Additional scope" &&
            change.feeCents === 0),
      );
      const transition = changeTransition(change.status, "approve");
      if (!transition.ok) return fail(transition.message, transition.status);
      if (!project.deliveryOwnerId)
        fail("Assign a delivery owner before approving work");
      if (change.feeCents !== 0) {
        required(hasFinance(actor));
        if (project.feeCents == null)
          fail(
            "Resolve the unknown agreed fee before approving a fee amendment",
          );
        const amendedFee = project.feeCents! + change.feeCents!;
        if (amendedFee < 0) fail("An amendment cannot make the fee negative");
        project.feeCents = amendedFee;
      }
      change.status = transition.status;
      change.approvedBy = actor.id;
      change.evidence = p.evidence;
      project.revision++;
      const did = id();
      s.deliverables.push({
        id: did,
        projectId: project.id,
        title: change.title,
        description: change.description,
        status: "In progress",
        dueDate: change.requestedDate,
        obligations: [
          {
            id: "change-output",
            label: "Approved change delivered with evidence",
            satisfied: false,
            evidence: "",
          },
        ],
        revision: 1,
      });
      const assignmentId = id();
      s.assignments.push({
        id: assignmentId,
        boardOrder: orderAtColumnEnd(s, actor, "To do", assignmentId),
        projectId: project.id,
        deliverableId: did,
        title: change.title,
        description: change.description,
        makerId: project.deliveryOwnerId!,
        reviewerId: project.creativeOwnerId,
        status: "To do",
        dueDate: change.requestedDate,
        estimatedHours: change.hours,
        remainingHours: change.hours,
        remainingUpdatedAt: at,
        blocker: "",
        version: 0,
        revision: 1,
      });
      if (project.status === "Completed") project.status = "Active";
      result = { id: change.id };
      affected(project.id);
      activityText = `Approved change: ${change.title}`;
      break;
    }
    case "time.period.lock": {
      required(
        hasFinance(actor) && isPartner(actor),
        "Only a finance Partner can close or reopen billed time",
      );
      const p = parseCommandInput(action, raw, fail),
        current = s.studio.timeLockedThrough ?? null,
        today = localDate(now.getTime(), s.studio.timezone);
      if (p.through && p.through > today)
        fail("Close time through today or an earlier date");
      if (current && (!p.through || p.through < current) && !p.reason.trim())
        fail("Give a reason for reopening closed time");
      s.studio.timeLockedThrough = p.through;
      result = { through: p.through, previous: current };
      activityText = p.through
        ? current && p.through < current
          ? `Reopened time after ${p.through}`
          : `Closed time through ${p.through}`
        : "Reopened all closed time";
      break;
    }
    case "time.settings.update": {
      required(hasFinance(actor) && isPartner(actor));
      const p = parseCommandInput(action, raw, fail);
      for (const id of Object.keys(p.clientRates ?? {}))
        find(s.organizations, id);
      for (const id of Object.keys(p.projectRates ?? {})) find(s.projects, id);
      for (const key of Object.keys(p.personProjectRates ?? {}))
        if (
          !s.people.some((person) =>
            s.projects.some((project) => key === person.id + ":" + project.id),
          )
        )
          fail("Choose an existing person and project for the billing rate");
      for (const rate of p.costRates ?? []) find(s.people, rate.personId);
      const maps = {} as Pick<
        NonNullable<StudioState["timeSettings"]>,
        "clientRates" | "projectRates" | "personProjectRates"
      >;
      for (const key of [
        "clientRates",
        "projectRates",
        "personProjectRates",
      ] as const) {
        const values = { ...s.timeSettings?.[key] };
        for (const [id, rate] of Object.entries(p[key] ?? {})) {
          if (rate === null) delete values[id];
          else values[id] = rate;
        }
        if (p[key] !== undefined || s.timeSettings?.[key] !== undefined)
          maps[key] = values;
      }
      s.timeSettings = {
        ...s.timeSettings,
        ...p,
        ...maps,
      } as StudioState["timeSettings"];
      result = {};
      activityText = "Updated time rate settings";
      audience = "finance";
      break;
    }
    case "time.reminders.update": {
      const p = parseCommandInput(action, raw, fail);
      (s.timeReminders ??= {})[actor.id] = p;
      result = {};
      activityText = "Updated personal time reminders";
      break;
    }
    case "time.favorite.toggle": {
      const p = parseCommandInput(action, raw, fail),
        entry = find(s.timeEntries, p.id);
      required(entry.personId === actor.id);
      if (entry.projectId) getProject(s, actor, entry.projectId);
      const favorites = (s.timeFavorites ??= {})[actor.id] ?? [];
      s.timeFavorites[actor.id] = favorites.includes(entry.id)
        ? favorites.filter((id) => id !== entry.id)
        : [...favorites, entry.id].slice(-100);
      result = { id: entry.id };
      activityText = "Updated pinned time";
      break;
    }
    case "time.bulk": {
      const p = parseCommandInput(action, raw, fail),
        staged = structuredClone(s),
        ids = [...new Set(p.ids)],
        results: Record<string, unknown>[] = [],
        groups = new Set<string>();
      for (const key of ids) {
        const original =
          p.operation === "restore"
            ? (s.timeTrash?.find(
                (item) => item.kind === "entry" && item.record.id === key,
              )?.record as TimeEntry | undefined)
            : s.timeEntries.find((entry) => entry.id === key);
        if (original?.splitGroupId) {
          const groupKey =
            p.operation === "restore"
              ? original.splitGroupId +
                ":" +
                s.timeTrash?.find(
                  (item) => item.kind === "entry" && item.record.id === key,
                )?.deletedAt
              : original.splitGroupId;
          if (groups.has(groupKey)) continue;
          groups.add(groupKey);
        }
        if (p.operation === "restore") {
          results.push(
            applyAction(staged, actor, "time.restore", { id: key }, now).result,
          );
          continue;
        }
        const entry = find(staged.timeEntries, key);
        canEditTime(staged, actor, entry.personId);
        if (p.operation === "delete") {
          results.push(
            applyAction(staged, actor, "time.delete", { id: key }, now).result,
          );
          continue;
        }
        if (p.operation === "edit") {
          results.push(
            applyAction(
              staged,
              actor,
              "time.update",
              {
                id: key,
                ...p.patch,
                ...(p.date ? { date: p.date } : {}),
                reason: p.reason,
              },
              now,
            ).result,
          );
          continue;
        }
        if (!p.date) fail("Choose the duplicate date");
        const siblings = entry.splitGroupId
            ? staged.timeEntries
                .filter((item) => item.splitGroupId === entry.splitGroupId)
                .sort((a, b) =>
                  (a.intervalStart ?? a.date).localeCompare(
                    b.intervalStart ?? b.date,
                  ),
                )
            : [entry],
          first = siblings[0],
          hours = siblings.reduce((sum, item) => sum + item.hours, 0),
          copiedStart = first.intervalStart
            ? localTimeInstant(
                p.date!,
                zonedDateTime(first.intervalStart, s.studio.timezone).time,
                s.studio.timezone,
              )
            : null;
        results.push(
          applyAction(
            staged,
            actor,
            "time.create",
            {
              projectId: first.projectId,
              assignmentId: first.assignmentId,
              deliverableId: first.deliverableId,
              phase: first.phase,
              note: first.note,
              billable: first.billable,
              tags: first.tags,
              personId: first.personId,
              date: p.date,
              hours,
              ...(copiedStart
                ? {
                    intervalStart: copiedStart,
                    intervalEnd: new Date(
                      Date.parse(copiedStart) + hours * 3600000,
                    ).toISOString(),
                    intervalTimezone: s.studio.timezone,
                  }
                : {}),
            },
            now,
          ).result,
        );
      }
      Object.assign(s, staged);
      result = { ids, results };
      activityText = "Updated selected time entries";
      break;
    }
    case "time.sheet.set": {
      const p = parseCommandInput(action, raw, fail),
        personId = p.personId ?? actor.id;
      canEditTime(s, actor, personId);
      requireUnlocked(s, personId, p.date);
      const matching = s.timeEntries.filter(
          (e) =>
            e.personId === personId &&
            e.projectId === p.projectId &&
            e.assignmentId === (p.assignmentId ?? null) &&
            e.date === p.date,
        ),
        cell = matching.find((e) => e.timesheetCell),
        fixed = matching
          .filter((e) => e !== cell)
          .reduce((n, e) => n + e.hours, 0),
        hours = p.hours - fixed;
      if (hours < -0.000001) {
        // Shown the way the cell shows time. Seconds appear only when the other entries are not a whole number of minutes, which is how a cell reading 1:00 can hold more than 1:00.
        const clock = (seconds: number) =>
            `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}${seconds % 60 ? ":" + String(seconds % 60).padStart(2, "0") : ""}`,
          other = Math.ceil(fixed * 3600 - 0.001),
          entered = Math.round(p.hours * 3600);
        fail(
          `The other entries in this cell total ${clock(other)}, ${other - entered < 60 ? "slightly " : ""}more than the ${clock(entered)} you entered. The timesheet cannot shorten them. Edit them in the Entries tab.`,
        );
      }
      if (hours <= 0.000001) {
        if (cell) applyAction(s, actor, "time.delete", { id: cell.id }, now);
        result = {};
      } else {
        const changed = applyAction(
          s,
          actor,
          cell ? "time.update" : "time.create",
          {
            ...p,
            hours,
            ...(cell
              ? { id: cell.id, reason: "Weekly timesheet adjustment" }
              : {}),
          },
          now,
        );
        s.timeEntries.find((e) => e.id === changed.result.id)!.timesheetCell =
          true;
        result = changed.result;
      }
      activityText = "Updated a weekly timesheet cell";
      break;
    }
    case "time.restore":
    case "timer.restore": {
      const p = parseCommandInput(action, raw, fail),
        kind = action === "time.restore" ? "entry" : "timer",
        deleted = s.timeTrash?.find(
          (item) => item.kind === kind && item.record.id === p.id,
        );
      if (!deleted || !mayEditTime(s, actor, deleted.record.personId))
        fail("This deleted record is no longer available", 404);
      if (now.getTime() - Date.parse(deleted!.deletedAt) >= 86400000)
        fail("Undo is available for 24 hours after deletion", 409);
      const record = deleted!.record,
        splitGroupId =
          kind === "entry" ? (record as TimeEntry).splitGroupId : undefined,
        deletedGroup = splitGroupId
          ? s.timeTrash!.filter(
              (item) =>
                item.kind === "entry" &&
                (item.record as TimeEntry).splitGroupId === splitGroupId &&
                item.deletedAt === deleted!.deletedAt &&
                item.deletedBy === deleted!.deletedBy,
            )
          : [deleted!];
      for (const item of deletedGroup) {
        const value = item.record;
        canEditTime(s, actor, value.personId);
        required(
          existingPerson(s, value.personId).active !== false,
          "Reactivate this person before restoring time",
        );
        if (value.projectId) {
          affected(value.projectId);
          required(
            canProject(existingPerson(s, value.personId), value.projectId),
          );
        }
      }
      if (kind === "entry") {
        const staged = { ...s, timeEntries: [...s.timeEntries] };
        for (const item of deletedGroup) {
          const entry = item.record as TimeEntry;
          requireUnlocked(s, entry.personId, entry.date);
          if (staged.timeEntries.some((existing) => existing.id === entry.id))
            fail("This entry is already restored", 409);
          if (entry.intervalStart && entry.intervalEnd) {
            const prior = new Map(
              (item.priorOverlaps ?? []).map((overlap) => [
                overlap.id,
                overlap,
              ]),
            );
            const conflict = intervalConflict(
              {
                ...staged,
                timeEntries: staged.timeEntries.filter((existing) => {
                  const overlap = prior.get(existing.id);
                  return (
                    !overlap ||
                    existing.intervalStart !== overlap.intervalStart ||
                    existing.intervalEnd !== overlap.intervalEnd
                  );
                }),
              },
              entry.personId,
              entry.intervalStart,
              entry.intervalEnd,
              now,
            );
            if (conflict) fail(conflict, 409);
          }
          const daily = staged.timeEntries
            .filter(
              (existing) =>
                existing.personId === entry.personId &&
                existing.date === entry.date,
            )
            .reduce((sum, existing) => sum + existing.hours, 0);
          if (daily + entry.hours > 24.0001)
            fail("Restoring this entry would exceed 24 recorded hours", 409);
          staged.timeEntries.push(structuredClone(entry));
        }
        s.timeEntries = staged.timeEntries;
      } else {
        required(record.personId === actor.id);
        if (
          !timerTransition(
            s.timers.some((timer) => timer.personId === actor.id)
              ? "running"
              : "idle",
            "restore",
          )
        )
          fail(
            "Stop your running timer before restoring the discarded timer",
            409,
          );
        const timer = record as Timer;
        if (now.getTime() - Date.parse(timer.startedAt) > 86400000)
          fail(
            "This timer started more than 24 hours ago. Log the worked interval manually instead.",
            409,
          );
        for (const part of splitTimer(
          Date.parse(timer.startedAt),
          now.getTime(),
          s.studio.timezone,
        ))
          requireUnlocked(s, actor.id, part.date);
        const conflict = intervalConflict(
          s,
          timer.personId,
          timer.startedAt,
          now.toISOString(),
          now,
        );
        if (conflict) fail(conflict, 409);
        s.timers.push(structuredClone(timer));
      }
      s.timeTrash = s.timeTrash!.filter((item) => !deletedGroup.includes(item));
      result = {
        id: record.id,
        entryIds:
          kind === "entry"
            ? deletedGroup.map((item) => item.record.id)
            : undefined,
      };
      activityText =
        kind === "entry"
          ? "Restored a deleted time entry"
          : "Restored a discarded timer";
      break;
    }
    case "time.create":
    case "time.update": {
      const updating = action === "time.update";
      const parsed = updating
        ? parseCommandInput("time.update", raw, fail)
        : {
            ...parseCommandInput("time.create", raw, fail),
            id: undefined,
            reason: undefined,
          };
      const selected = updating ? find(s.timeEntries, parsed.id!) : null;
      const siblings = selected?.splitGroupId
        ? s.timeEntries
            .filter((e) => e.splitGroupId === selected.splitGroupId)
            .sort((a, b) =>
              (a.intervalStart ?? a.date).localeCompare(
                b.intervalStart ?? b.date,
              ),
            )
        : selected
          ? [selected]
          : [];
      const old = siblings[0] ?? null;
      for (const entry of siblings)
        requireUnlocked(s, entry.personId, entry.date);
      const editBase =
        old && old.intervalStart
          ? {
              ...old,
              hours: siblings.reduce((n, e) => n + e.hours, 0),
              intervalEnd: siblings.at(-1)!.intervalEnd,
            }
          : old;
      const p = {
        ...parsed,
        projectId:
          parsed.projectId === undefined ? old!.projectId : parsed.projectId,
        date: parsed.date ?? editBase!.date,
        hours: parsed.hours ?? editBase!.hours,
        note: parsed.note ?? old?.note ?? "",
      };
      if (p.allowOverlap) {
        required(
          actor.type !== "Contractor",
          "Only internal users may override overlapping time",
        );
        if (!(p.overlapReason ?? p.reason)?.trim())
          fail("Give a reason for allowing overlapping time");
      }
      if (
        p.projectId &&
        find(s.projects, p.projectId).removedAt &&
        (!old || old.projectId !== p.projectId)
      )
        fail("Restore this project before recording new time", 409);
      const personId = p.personId ?? old?.personId ?? actor.id;
      canEditTime(s, actor, personId);
      const person = existingPerson(s, personId);
      const historicalCorrection = Boolean(
        old &&
          manages(actor) &&
          (person.active === false ||
            (person.type === "Contractor" &&
              old.projectId !== null &&
              !person.projectIds.includes(old.projectId))),
      );
      if (!old)
        required(
          person.active !== false,
          "New time cannot be created for an inactive person",
        );
      if (
        person.type === "Contractor" &&
        p.projectId === null &&
        (!old || old.projectId !== null)
      )
        fail("Choose a permitted project for contractor time");
      if (historicalCorrection) {
        if (!p.reason?.trim())
          fail(
            "Give a reason for correcting former-project or inactive-person time",
          );
        if (
          p.projectId !== old!.projectId ||
          (p.assignmentId !== undefined &&
            p.assignmentId !== old!.assignmentId) ||
          (p.deliverableId !== undefined &&
            p.deliverableId !== (old!.deliverableId ?? null))
        )
          fail(
            "Historical corrections must keep the recorded project and task",
          );
      }
      if (old) {
        canEditTime(s, actor, old.personId);
        if (old.projectId) getProject(s, actor, old.projectId);
        requireUnlocked(s, old.personId, old.date);
        if (personId !== old.personId) fail("Time ownership cannot be changed");
      }
      if (p.assignmentId === undefined && old && old.projectId === p.projectId)
        p.assignmentId = old.assignmentId;
      if (
        p.projectId &&
        find(s.projects, p.projectId).removedAt &&
        old &&
        (p.assignmentId ?? null) !== old.assignmentId
      )
        fail("Restore this project before changing the project or task", 409);
      if (
        p.date < "2000-01-01" ||
        p.date >
          new Date(
            Date.parse(
              localDate(now.getTime(), s.studio.timezone) + "T12:00:00Z",
            ) + 86400000,
          )
            .toISOString()
            .slice(0, 10)
      )
        fail("Choose a date between 2000-01-01 and tomorrow.");
      requireUnlocked(s, personId, p.date);
      if (p.projectId) {
        affected(p.projectId);
        required(
          historicalCorrection || canProject(person, p.projectId),
          "The time owner cannot access this project",
        );
      }
      if (p.assignmentId) {
        const task = find(s.assignments, p.assignmentId);
        if (
          task.projectId !== p.projectId &&
          !retainsHistoricalTime(s, old, p.projectId, p.assignmentId)
        )
          fail("Assignment does not belong to this project");
      }
      const metadata = timeMetadata(s, p.projectId, p.assignmentId, p, old);
      const target = {
        projectId: p.projectId,
        assignmentId: p.assignmentId ?? null,
        deliverableId: metadata.deliverableId,
        date: p.date,
      };
      if (
        p.projectId &&
        find(s.projects, p.projectId).removedAt &&
        old &&
        !sameTimeTarget(old, target)
      )
        fail("Restore this project before changing the project or task", 409);
      const changed =
        old &&
        (!sameTimeTarget(old, target) ||
          (old.date !== p.date && Boolean(p.reason)));
      if (changed && personId !== actor.id && !p.reason?.trim())
        fail(
          "Give a reason for changing the project or task on another person’s time",
        );
      if (
        changed &&
        old?.assignmentId &&
        s.invoiceCoverage?.some((c) => c.taskId === old.assignmentId)
      )
        fail(
          "Reconcile the billing linked to this task before moving this time to another project, task or date",
          409,
        );
      const attribution =
        old && !changed
          ? old.attribution
          : captureAttribution(
              s,
              target,
              actor.id,
              at,
              changed ? "correction" : "recorded",
            );
      const history =
        changed && old?.attribution
          ? [
              ...(old.attributionHistory ?? []),
              {
                previous: old.attribution,
                reason: p.reason?.trim() || "Owner corrected own time",
                actorId: actor.id,
                recordedAt: at,
              },
            ]
          : old?.attributionHistory;
      const plan = (() => {
        try {
          return planTimeEntryEdit(
            s,
            editBase,
            p,
            {
              id: old?.id ?? id(),
              personId,
              projectId: p.projectId,
              assignmentId: p.assignmentId ?? null,
              ...metadata,
              note: p.note,
              billable: p.billable ?? defaultBillable(s, p.projectId),
              attribution,
            },
            now,
            splitTimer,
          );
        } catch (error) {
          return fail(
            (error as Error).message,
            /overlap/i.test((error as Error).message) ? 409 : 422,
          );
        }
      })();
      if (plan.locked)
        fail(
          "This week is locked. Ask a reviewer to return it before making changes.",
          409,
        );
      for (const part of plan.parts) requireUnlocked(s, personId, part.date);
      const timingChanged =
        old &&
        (editBase!.hours !== p.hours ||
          editBase!.date !== p.date ||
          plan.parts[0].intervalStart !== editBase!.intervalStart ||
          plan.parts.at(-1)!.intervalEnd !== editBase!.intervalEnd);
      if (
        timingChanged &&
        s.pendingTimeIntervals?.some(
          (c) => c.status === "posted" && c.entryIds.includes(old.id),
        ) &&
        !p.reason
      )
        fail("Give a reason for correcting reconciled captured hours");
      if (
        timingChanged &&
        old?.source === "Timer" &&
        personId !== actor.id &&
        !p.reason?.trim()
      )
        fail(
          "Give a reason for correcting another person’s saved timer hours, dates, or clock times",
        );
      const corrected = Boolean(timingChanged && old?.source === "Timer");
      const previous: RecordedInterval | undefined =
        corrected && editBase
          ? editBase.intervalStart &&
            editBase.intervalEnd &&
            editBase.intervalTimezone
            ? {
                start: editBase.intervalStart,
                end: editBase.intervalEnd,
                timezone: editBase.intervalTimezone,
                date: editBase.date,
                hours: editBase.hours,
              }
            : {
                start: "",
                end: "",
                timezone:
                  editBase.originalInterval?.timezone ?? s.studio.timezone,
                date: editBase.date,
                hours: editBase.hours,
              }
          : undefined;
      const splitGroupId = old?.splitGroupId ?? id(),
        sourceParts = siblings.map((entry) => structuredClone(entry)),
        usedSourceIds = new Set<string>();
      const saved = plan.parts.map((part, index): TimeEntry => {
        const exact = sourceParts.find(
            (entry) =>
              entry.date === part.date &&
              entry.intervalStart === part.intervalStart &&
              entry.intervalEnd === part.intervalEnd,
          ),
          sameDate =
            editBase?.date === p.date
              ? sourceParts.find(
                  (entry) =>
                    entry.date === part.date && !usedSourceIds.has(entry.id),
                )
              : undefined,
          snapshot = exact ?? sameDate ?? sourceParts[index] ?? sourceParts[0],
          sourceId =
            index === 0 && old
              ? old.id
              : snapshot && !usedSourceIds.has(snapshot.id)
                ? snapshot.id
                : undefined;
        if (sourceId) usedSourceIds.add(sourceId);
        const savedAttribution =
            !changed && snapshot ? snapshot.attribution : attribution,
          partAttribution = savedAttribution
            ? {
                ...structuredClone(savedAttribution),
                ...(part.periodIds ? { servicePeriodIds: part.periodIds } : {}),
              }
            : undefined;
        const partHistory =
          changed && snapshot?.attribution
            ? [
                ...(snapshot.attributionHistory ?? []),
                {
                  previous: snapshot.attribution,
                  reason: p.reason?.trim() || "Owner corrected own time",
                  actorId: actor.id,
                  recordedAt: at,
                },
              ]
            : (snapshot?.attributionHistory ?? history);
        return {
          ...(snapshot?.sourceTimerId
            ? { sourceTimerId: snapshot.sourceTimerId }
            : {}),
          ...(corrected && snapshot && previous
            ? {
                originalInterval: structuredClone(
                  snapshot.originalInterval ?? previous,
                ),
                intervalCorrections: [
                  ...(snapshot.intervalCorrections ?? []),
                  {
                    previous: structuredClone(previous),
                    actorId: actor.id,
                    recordedAt: at,
                    reason: p.reason?.trim() || "Owner corrected own time",
                  },
                ],
                durationBasis: "corrected" as const,
              }
            : snapshot
              ? {
                  originalInterval: snapshot.originalInterval,
                  intervalCorrections: snapshot.intervalCorrections,
                  durationBasis: snapshot.durationBasis,
                }
              : {}),
          splitGroupId,
          editHistory: snapshot?.editHistory,
          overlapOverride: p.allowOverlap
            ? { actorId: actor.id, recordedAt: at }
            : snapshot?.overlapOverride,
          displaySnapshot:
            snapshot && (historicalCorrection || !changed)
              ? snapshot.displaySnapshot
              : captureTimeDisplay(s, target, at),
          attribution: partAttribution,
          attributionHistory: partHistory,
          id: sourceId ?? id(),
          personId,
          projectId: p.projectId,
          assignmentId: p.assignmentId ?? null,
          ...metadata,
          date: part.date,
          hours: part.hours,
          intervalStart: part.intervalStart,
          intervalEnd: part.intervalEnd,
          intervalTimezone: part.intervalTimezone,
          note: p.note,
          billable:
            p.projectId != null &&
            (p.billable ??
              (old?.projectId === p.projectId
                ? old.billable
                : defaultBillable(s, p.projectId))),
          source: old?.source ?? "Manual",
          ...(!old
            ? timeRates(s, personId, p.projectId, part.date)
            : (() => {
                const rates =
                  changed && !sameTimeTarget(old, target)
                    ? timeRates(s, personId, p.projectId, part.date)
                    : null;
                return {
                  costRateCents: snapshot.costRateCents,
                  billRateCents:
                    rates?.billRateCents ??
                    (rates ? null : snapshot.billRateCents),
                  billCurrency:
                    rates?.billCurrency ??
                    (rates ? null : snapshot.billCurrency),
                  costRateFallback: snapshot.costRateFallback,
                };
              })()),
          tags: p.tags ?? snapshot?.tags,
          external: snapshot?.external,
          importMetadata: snapshot?.importMetadata,
          revision: sourceId ? (snapshot?.revision ?? 0) + 1 : 1,
        };
      });
      if (old) {
        const after = {
          ...saved[0],
          hours: saved.reduce((n, e) => n + e.hours, 0),
          intervalEnd: saved.at(-1)?.intervalEnd,
        };
        const fields = [
          "hours",
          "date",
          "note",
          "projectId",
          "assignmentId",
          "phase",
          "deliverableId",
          "billable",
          "intervalStart",
          "intervalEnd",
          "tags",
        ] as const;
        const changes: Record<string, { before: unknown; after: unknown }> =
          Object.fromEntries(
            fields
              .filter(
                (key) =>
                  JSON.stringify(editBase?.[key]) !==
                  JSON.stringify(after[key]),
              )
              .map((key) => [
                key,
                { before: editBase?.[key] ?? null, after: after[key] ?? null },
              ]),
          );
        if (p.allowOverlap)
          changes.overlapOverride = {
            before: old.overlapOverride ?? null,
            after: {
              actorId: actor.id,
              recordedAt: at,
              reason: p.overlapReason ?? p.reason,
            },
          };
        if (Object.keys(changes).length)
          for (const entry of saved)
            entry.editHistory = [
              ...(entry.editHistory ?? []),
              { actorId: actor.id, recordedAt: at, changes },
            ];
      } else if (p.allowOverlap)
        for (const entry of saved)
          entry.editHistory = [
            {
              actorId: actor.id,
              recordedAt: at,
              changes: {
                overlapOverride: {
                  before: null,
                  after: {
                    actorId: actor.id,
                    recordedAt: at,
                    reason: p.overlapReason ?? p.reason,
                  },
                },
              },
            },
          ];
      const oldIds = new Set(siblings.map((e) => e.id));
      if (old) Object.assign(old, saved[0]);
      else s.timeEntries.push(saved[0]);
      s.timeEntries = s.timeEntries.filter(
        (e) => !oldIds.has(e.id) || e.id === saved[0].id,
      );
      s.timeEntries.push(...saved.slice(1));
      for (const pending of s.pendingTimeIntervals ?? [])
        if (pending.entryIds.some((id) => oldIds.has(id)))
          pending.entryIds = [
            ...pending.entryIds.filter((id) => !oldIds.has(id)),
            ...saved.map((e) => e.id),
          ];
      result = { id: saved[0].id, entryIds: saved.map((entry) => entry.id) };
      activityText = updating ? "Corrected a time entry" : "Recorded time";
      break;
    }
    case "time.delete": {
      const p = parseCommandInput(action, raw, fail),
        entry = find(s.timeEntries, p.id),
        entries =
          p.group && entry.splitGroupId
            ? s.timeEntries.filter(
                (item) => item.splitGroupId === entry.splitGroupId,
              )
            : [entry];
      for (const member of entries) {
        canEditTime(s, actor, member.personId);
        const owner = existingPerson(s, member.personId);
        if (
          owner.active === false ||
          (owner.type === "Contractor" &&
            member.projectId !== null &&
            !owner.projectIds.includes(member.projectId))
        )
          fail(
            "Correct historical time with a reason; its captured work must remain in history",
            409,
          );
        if (
          s.pendingTimeIntervals?.some(
            (pending) =>
              pending.status === "posted" &&
              pending.entryIds.includes(member.id),
          )
        )
          fail(
            "Correct the reconciled entry with a reason; its captured history must remain linked",
            409,
          );
        requireUnlocked(s, member.personId, member.date);
        if (member.projectId) affected(member.projectId);
      }
      const ids = new Set(entries.map((member) => member.id));
      for (const member of entries) {
        const priorOverlaps =
          member.intervalStart && member.intervalEnd
            ? s.timeEntries
                .filter(
                  (other) =>
                    other.id !== member.id &&
                    other.personId === member.personId &&
                    other.intervalStart &&
                    other.intervalEnd &&
                    Date.parse(member.intervalStart!) <
                      Date.parse(other.intervalEnd) &&
                    Date.parse(other.intervalStart) <
                      Date.parse(member.intervalEnd!),
                )
                .map((other) => ({
                  id: other.id,
                  intervalStart: other.intervalStart!,
                  intervalEnd: other.intervalEnd!,
                }))
            : [];
        (s.timeTrash ??= []).push({
          kind: "entry",
          record: structuredClone(member),
          deletedAt: at,
          deletedBy: actor.id,
          ...(priorOverlaps.length ? { priorOverlaps } : {}),
        });
      }
      for (const member of entries)
        if (
          member.external?.provider === "toggl" &&
          !s.importTombstones?.some(
            (t) =>
              t.id === member.external!.id && t.personId === member.personId,
          )
        )
          (s.importTombstones ??= []).push({
            provider: "toggl",
            id: member.external.id,
            personId: member.personId,
            deletedAt: at,
          });
      s.timeEntries = s.timeEntries.filter((member) => !ids.has(member.id));
      result = { id: entry.id, entryIds: [...ids] };
      activityText = "Deleted a time entry";
      break;
    }
    case "timer.start": {
      const p = parseCommandInput(action, raw, fail);
      p.timezone ??= s.studio.timezone;
      if (p.timezone !== s.studio.timezone)
        fail("Use the studio timezone: " + s.studio.timezone);
      if (p.projectId && find(s.projects, p.projectId).removedAt)
        fail("Restore this project before starting a timer", 409);
      if (actor.type === "Contractor" && !p.projectId)
        fail("Choose a permitted project for contractor time");
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: p.timezone });
      } catch {
        fail("Use a valid timezone");
      }
      if (
        !timerTransition(
          s.timers.some((t) => t.personId === actor.id) ? "running" : "idle",
          "start",
        )
      )
        fail("Stop or discard your running timer first", 409);
      const startedAt = timerStartAt(p.eventAt, now),
        startDate = localDate(Date.parse(startedAt), p.timezone);
      requireUnlocked(s, actor.id, startDate);
      requireUnlocked(s, actor.id, localDate(now.getTime(), p.timezone));
      if (Date.parse(startedAt) < now.getTime()) {
        const conflict = intervalConflict(s, actor.id, startedAt, at, now, {
          running: false,
        });
        if (conflict) fail(conflict, 409);
      }
      if (p.projectId) affected(p.projectId);
      if (
        p.assignmentId &&
        find(s.assignments, p.assignmentId).projectId !== p.projectId
      )
        fail("Assignment does not belong to this project");
      if (p.assignmentId && find(s.assignments, p.assignmentId).abandoned)
        fail("Restore this assignment before starting a timer.");
      const metadata = timeMetadata(s, p.projectId, p.assignmentId, p);
      const tid = id(),
        { eventAt, ...stored } = p;
      s.timers.push({
        ...stored,
        ...metadata,
        displaySnapshot: captureTimeDisplay(
          s,
          { projectId: p.projectId, assignmentId: p.assignmentId ?? null },
          at,
        ),
        attribution: captureAttribution(
          s,
          { ...p, ...metadata, assignmentId: p.assignmentId ?? null },
          actor.id,
          at,
        ),
        id: tid,
        personId: actor.id,
        assignmentId: p.assignmentId ?? null,
        billable:
          p.projectId != null &&
          (p.billable ?? defaultBillable(s, p.projectId)),
        timezone: p.timezone,
        startedAt,
        ...timeRates(s, actor.id, p.projectId, startDate),
      });
      result = { id: tid };
      activityText = "Started a timer";
      break;
    }
    case "timer.update": {
      const p = parseCommandInput(action, raw, fail);
      const timer = find(s.timers, p.id);
      required(timer.personId === actor.id);
      if (p.startedAt !== undefined) {
        const start = Date.parse(p.startedAt);
        p.startedAt = new Date(start).toISOString();
        if (start > now.getTime() || now.getTime() - start > 86400000)
          fail("Choose a timer start within the past 24 hours.");
        for (const day of splitTimer(
          Math.min(start, Date.parse(timer.startedAt)),
          now.getTime(),
          s.studio.timezone,
        ))
          requireUnlocked(s, actor.id, day.date);
        const conflict = intervalConflict(
          s,
          actor.id,
          p.startedAt,
          now.toISOString(),
          now,
          { timerId: timer.id },
        );
        if (conflict) fail(conflict, 409);
      }
      if (timer.projectId) getProject(s, actor, timer.projectId);
      const projectId =
        p.projectId === undefined ? timer.projectId : p.projectId;
      if (
        projectId &&
        projectId !== timer.projectId &&
        find(s.projects, projectId).removedAt
      )
        fail("Restore this project before tracking time", 409);
      if (
        actor.type === "Contractor" &&
        projectId === null &&
        timer.projectId !== null
      )
        fail("Choose a permitted project for contractor time");
      if (projectId) affected(projectId);

      const sameProject = projectId === timer.projectId;
      const assignmentId =
        p.assignmentId !== undefined
          ? p.assignmentId
          : sameProject
            ? timer.assignmentId
            : null;
      const metadata = timeMetadata(s, projectId, assignmentId, p, timer);
      const target = { projectId, assignmentId, ...metadata },
        targetChanged = !sameTimeTarget(timer, target);
      if (targetChanged) {
        if (timer.projectId !== null && !p.reason)
          fail(
            "Choose Switch to start the new work from now, or give a reason for changing the project or task of the whole timer",
          );
        if (projectId)
          requireUnlocked(
            s,
            actor.id,
            localDate(now.getTime(), timer.timezone),
          );
        if (assignmentId && find(s.assignments, assignmentId).abandoned)
          fail("Restore this assignment before tracking it");
        if (timer.attribution)
          (timer.attributionHistory ??= []).push({
            previous: timer.attribution,
            reason:
              p.reason ?? "Changed the project or task of the whole timer",
            actorId: actor.id,
            recordedAt: at,
          });
        timer.attribution = captureAttribution(
          s,
          target,
          actor.id,
          at,
          "correction",
        );
      }
      if (targetChanged) {
        const rates = timeRates(
          s,
          timer.personId,
          projectId,
          localDate(
            Date.parse(p.startedAt ?? timer.startedAt),
            s.studio.timezone,
          ),
        );
        timer.billRateCents = rates.billRateCents;
        timer.billCurrency = rates.billCurrency;
      }
      if (p.startedAt !== undefined) {
        (timer.editHistory ??= []).push({
          actorId: actor.id,
          recordedAt: at,
          changes: {
            startedAt: { before: timer.startedAt, after: p.startedAt },
          },
        });
        timer.startedAt = p.startedAt;
      }
      Object.assign(timer, {
        projectId,
        assignmentId,
        ...metadata,
        displaySnapshot: sameTimeTarget(timer, target)
          ? timer.displaySnapshot
          : captureTimeDisplay(s, target, at),
        tags: p.tags ?? timer.tags,
        note: p.note ?? timer.note,
        billable:
          projectId !== null &&
          (p.billable ??
            (sameProject ? timer.billable : defaultBillable(s, projectId))),
      });
      result = { id: timer.id };
      activityText = "Updated timer details";
      break;
    }
    case "timer.switch": {
      const p = parseCommandInput(action, raw, fail),
        timer = find(s.timers, p.id);
      const nextTimerState = timerTransition(
        s.timers.some((t) => t.id === timer.id) ? "running" : "idle",
        "switch",
      );
      if (nextTimerState !== "running")
        fail("This timer is no longer running", 409);
      p.timezone ??= s.studio.timezone;
      if (p.timezone !== s.studio.timezone)
        fail("Use the studio timezone: " + s.studio.timezone);
      required(timer.personId === actor.id);
      if (timer.projectId) affected(timer.projectId);
      if (actor.type === "Contractor" && !p.projectId)
        fail("Choose a permitted project for contractor time");
      if (p.projectId && find(s.projects, p.projectId).removedAt)
        fail("Restore this project before tracking time", 409);
      if (p.projectId) affected(p.projectId);
      if (p.assignmentId) {
        const task = find(s.assignments, p.assignmentId);
        if (task.projectId !== p.projectId)
          fail("Assignment does not belong to this project");
        if (task.abandoned)
          fail("Restore this assignment before starting a timer");
      }
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: p.timezone });
      } catch {
        fail("Use a valid timezone");
      }
      // An explicit switch time is supported ("I switched at 4pm") and replays re-run with a later clock, so it is not bounded to now; it is stored normalized.
      const cutoffAt = timerCutoff(timer, p.eventAt, now),
        eventAt = Number.isFinite(Date.parse(cutoffAt))
          ? new Date(Date.parse(cutoffAt)).toISOString()
          : cutoffAt;
      requireUnlocked(s, actor.id, localDate(Date.parse(eventAt), p.timezone));
      const metadata = timeMetadata(s, p.projectId, p.assignmentId, p),
        empty = Date.parse(eventAt) - Date.parse(timer.startedAt) < 1000;
      const newTimer = {
        id: id(),
        personId: actor.id,
        projectId: p.projectId,
        assignmentId: p.assignmentId ?? null,
        ...metadata,
        note: p.note,
        billable:
          p.projectId !== null &&
          (p.billable ?? defaultBillable(s, p.projectId)),
        timezone: p.timezone,
        startedAt: eventAt,
        tags: p.tags,
        ...timeRates(
          s,
          actor.id,
          p.projectId,
          localDate(Date.parse(eventAt), s.studio.timezone),
        ),
      };
      const outcome = empty
        ? { outcome: "empty", entryIds: [] }
        : stopInterval(s, timer, eventAt, now, splitTimer, actor.id, {
            originalTimer: structuredClone(timer),
            reasonCode:
              timer.projectId && !canProject(actor, timer.projectId)
                ? "access-removed"
                : undefined,
          });
      s.timers = s.timers.filter((t) => t.id !== timer.id);
      s.timers.push({
        ...newTimer,
        displaySnapshot: captureTimeDisplay(s, newTimer, at),
        attribution: captureAttribution(s, newTimer, actor.id, at),
      });
      result = { id: timer.id, ...outcome, newTimerId: newTimer.id };
      activityText =
        outcome.outcome === "needs-review"
          ? "Switched work; stopped interval needs review"
          : "Switched work and saved elapsed time";
      break;
    }
    case "timer.stop":
    case "timer.discard":
    case "timer.recover": {
      const p =
        action === "timer.recover"
          ? parseCommandInput("timer.recover", raw, fail)
          : action === "timer.discard"
            ? parseCommandInput("timer.discard", raw, fail)
            : parseCommandInput("timer.stop", raw, fail);
      const timer = s.timers.find((t) => t.id === p.id);
      if (!timer) {
        // A second device can reconcile the already completed closure without posting again.
        const pending = s.pendingTimeIntervals?.find(
            (c) => c.timer.id === p.id,
          ),
          entries = s.timeEntries.filter((e) => e.sourceTimerId === p.id);
        const owner = pending?.timer.personId ?? entries[0]?.personId;
        if (!owner) fail("Record not found", 404);
        if (action === "timer.recover") {
          required(manages(actor));
          canEditTime(s, actor, owner);
        } else required(owner === actor.id);
        const detail = parseCommandInput(
            "timer.stop",
            action === "timer.recover" ? { id: p.id } : raw,
            fail,
          ),
          saved = entries.length ? entries : pending ? [pending.timer] : [];
        result = {
          id: p.id,
          alreadyClosed: true,
          detailsMatch:
            saved.length > 0 &&
            saved.every(
              (row) =>
                (detail.note === undefined || detail.note === row.note) &&
                (detail.billable === undefined ||
                  detail.billable === row.billable) &&
                (detail.tags === undefined ||
                  JSON.stringify(detail.tags) ===
                    JSON.stringify(row.tags ?? [])),
            ),
          outcome:
            pending && pending.status !== "posted" ? "needs-review" : "posted",
          ...(pending ? { captureStatus: pending.status } : {}),
          ...(pending
            ? { pendingId: pending.id, reasonCode: pending.reasonCode }
            : {}),
          entryIds: pending?.entryIds ?? entries.map((e) => e.id),
        };
        break;
      }
      if (action === "timer.recover") {
        required(manages(actor));
        canEditTime(s, actor, timer.personId);
      } else required(timer.personId === actor.id);
      if (action === "timer.discard") {
        if (restorableTimer(timer))
          (s.timeTrash ??= []).push({
            kind: "timer",
            record: structuredClone(timer),
            deletedAt: at,
            deletedBy: actor.id,
          });
        result = { id: timer.id };
        activityText = "Discarded a timer";
      } else {
        const stop =
            action === "timer.stop"
              ? parseCommandInput("timer.stop", raw, fail)
              : null,
          originalTimer = structuredClone(timer);
        const details: Timer = {
          ...timer,
          tags: stop?.tags ?? timer.tags,
          note: stop?.note ?? timer.note,
          billable:
            timer.projectId !== null && (stop?.billable ?? timer.billable),
        };
        const requested = stop?.eventAt ?? at,
          clockIssue = !Number.isFinite(Date.parse(timer.startedAt)),
          end =
            action === "timer.stop" && !clockIssue
              ? timerCutoff(timer, stop?.eventAt, now)
              : requested;
        result =
          action === "timer.stop" &&
          !clockIssue &&
          Date.parse(end) - Date.parse(timer.startedAt) < 1000
            ? { id: timer.id, outcome: "empty", entryIds: [] }
            : {
                id: timer.id,
                ...stopInterval(s, details, end, now, splitTimer, actor.id, {
                  originalTimer,
                  reasonCode:
                    action === "timer.recover"
                      ? "manager-recovery"
                      : timer.projectId && !canProject(actor, timer.projectId)
                        ? "access-removed"
                        : clockIssue
                          ? "invalid-clock"
                          : undefined,
                  reason:
                    action === "timer.recover"
                      ? parseCommandInput("timer.recover", raw, fail).reason
                      : undefined,
                }),
              };
        activityText =
          result.outcome === "needs-review"
            ? "Stopped — needs review"
            : "Stopped and saved a timer";
      }
      s.timers = s.timers.filter((t) => t.id !== timer.id);
      break;
    }
    case "time.pending.correct": {
      required(
        manages(actor),
        "Only an internal time reviewer can correct a capture",
      );
      const p = parseCommandInput(action, raw, fail),
        pending = find(s.pendingTimeIntervals ?? [], p.id);
      canEditTime(s, actor, pending.timer.personId);
      const transition = captureTransition(pending.status, "correct");
      if (transition.kind !== "transition")
        return fail("Only unresolved captured time can be corrected", 409);
      if (!p.reason.trim()) fail("Give a reason for correcting captured time");
      if (pending.timer.projectId) affected(pending.timer.projectId);
      const target = {
        projectId: pending.timer.projectId,
        assignmentId:
          p.assignmentId === undefined
            ? pending.timer.assignmentId
            : p.assignmentId,
        deliverableId:
          p.deliverableId === undefined
            ? pending.timer.deliverableId
            : p.deliverableId,
      };
      const metadata = timeMetadata(
        s,
        target.projectId,
        target.assignmentId,
        target,
        pending.timer,
      );
      const corrected = {
        ...structuredClone(pending.timer),
        ...target,
        ...metadata,
        startedAt: p.startedAt,
        timezone: p.timezone,
      };
      if (!sameTimeTarget(pending.timer, corrected)) {
        const owner = existingPerson(s, pending.timer.personId);
        corrected.displaySnapshot = canProject(owner, corrected.projectId ?? "")
          ? captureTimeDisplay(s, corrected, at)
          : {
              projectName:
                pending.timer.displaySnapshot?.projectName ?? "Former project",
              ...(corrected.assignmentId ? { taskTitle: "Recorded task" } : {}),
              capturedAt: at,
            };
      }
      if (p.timezone !== s.studio.timezone)
        fail("Use the studio timezone: " + s.studio.timezone);
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: p.timezone });
      } catch {
        fail("Use a valid timezone");
      }
      if (!sameTimeTarget(pending.timer, corrected)) {
        const rates = timeRates(
          s,
          corrected.personId,
          corrected.projectId,
          localDate(Date.parse(p.startedAt), s.studio.timezone),
        );
        corrected.billRateCents = rates.billRateCents;
        corrected.billCurrency = rates.billCurrency;
      }
      corrected.attribution = captureAttribution(
        s,
        corrected,
        actor.id,
        at,
        "correction",
      );
      const plan = reviewedIntervalPlan(
        s,
        corrected,
        p.stoppedAt,
        now,
        splitTimer,
        pending.id,
      );
      if ((pending.corrections?.length ?? 0) >= 1000)
        fail("This capture has reached its correction history limit");
      pending.originalCapture ??= {
        timer: structuredClone(pending.timer),
        stoppedAt: pending.stoppedAt,
      };
      (pending.corrections ??= []).push({
        timer: structuredClone(pending.timer),
        stoppedAt: pending.stoppedAt,
        actorId: actor.id,
        recordedAt: at,
        reason: p.reason,
      });
      pending.timer = corrected;
      pending.stoppedAt = p.stoppedAt;
      pending.portions = plan.daily;
      pending.status = transition.status;
      delete pending.reasonCode;
      if (pending.capture) {
        pending.capture.cutoffKnown = true;
        delete pending.capture.issue;
      }
      result = { id: pending.id, outcome: pending.status };
      activityText = "Corrected captured time for internal review";
      break;
    }
    case "time.pending.reconcile":
    case "time.pending.dismiss": {
      const p = parseCommandInput(action, raw, fail),
        pending = find(s.pendingTimeIntervals ?? [], p.id);
      canEditTime(s, actor, pending.timer.personId);
      if (pending.timer.projectId) affected(pending.timer.projectId);
      if (pending.capture)
        required(
          manages(actor),
          "Access-removal captures require an internal reviewer",
        );
      const transition = captureTransition(
        pending.status,
        action === "time.pending.reconcile" ? "reconcile" : "dismiss",
      );
      if (transition.kind === "unchanged") {
        result = {
          id: pending.id,
          outcome: pending.status,
          entryIds: pending.entryIds,
        };
        break;
      }
      if (transition.kind === "invalid")
        return fail("Correct the captured interval before posting it", 409);
      if (action === "time.pending.reconcile") {
        if (pending.status === "needs-correction")
          fail("Correct the captured interval before posting it", 409);
        const input = parseCommandInput("time.pending.reconcile", raw, fail),
          segments = input.segments,
          allowOverlap = input.allowOverlap;
        if (allowOverlap)
          required(
            actor.type !== "Contractor",
            "Only internal users may override overlapping time",
          );
        if (input.reviewedTimezone && !segments)
          fail(
            "Provide owner confirmed worked intervals when correcting a timezone",
          );
        if (
          !segments &&
          pending.reasonCode &&
          pending.reasonCode !== "locked-week"
        )
          fail(
            "Confirm the actual worked intervals before posting this capture",
          );
        if (segments)
          required(
            actor.id === pending.timer.personId,
            "Only the timer owner can confirm worked intervals",
          );
        const start = Date.parse(pending.timer.startedAt),
          end = Date.parse(pending.stoppedAt);
        const selected = segments ?? [
          { start: pending.timer.startedAt, end: pending.stoppedAt },
        ];
        const ordered = [...selected].sort(
          (a, b) => Date.parse(a.start) - Date.parse(b.start),
        );
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
          fail(
            "Choose a valid timer cutoff. Preserve this capture and ask a manager to review its original clock.",
          );
        let cursor = start;
        const staged = structuredClone(s),
          newEntries: TimeEntry[] = [];
        for (const segment of ordered) {
          const a = Date.parse(segment.start),
            b = Date.parse(segment.end);
          if (a < start || b > end || b <= a || a < cursor || b - a > 86400000)
            fail(
              "Worked intervals must be within the captured span, not overlap, and last no more than 24 hours each",
            );
          cursor = b;
          if (
            !allowOverlap &&
            staged.timeEntries.some(
              (entry) =>
                entry.personId === pending.timer.personId &&
                entry.intervalStart &&
                entry.intervalEnd &&
                Date.parse(entry.intervalStart) < b &&
                Date.parse(entry.intervalEnd) > a,
            )
          )
            fail(
              "This worked interval overlaps time already recorded. Review the existing entries before posting.",
            );
          if (
            input.reviewedTimezone &&
            input.reviewedTimezone !== pending.timer.timezone
          ) {
            try {
              new Intl.DateTimeFormat("en-US", {
                timeZone: pending.timer.timezone,
              });
              for (const day of splitTimer(a, b, pending.timer.timezone))
                requireUnlocked(s, pending.timer.personId, day.date);
            } catch (error) {
              if (error instanceof DomainError) throw error;
            }
          }
          const project =
            segment.projectId === undefined
              ? pending.timer.projectId
              : segment.projectId;
          if (project) {
            getProject(s, actor, project);
            const historicalReview =
              manages(actor) &&
              (Boolean(pending.capture || pending.corrections?.length) ||
                pending.timer.external?.provider === "toggl") &&
              project === pending.timer.projectId;
            required(
              historicalReview ||
                canProject(existingPerson(s, pending.timer.personId), project),
              "The time owner cannot access this project",
            );
          }
          const assignment =
            segment.assignmentId === undefined
              ? project === pending.timer.projectId
                ? pending.timer.assignmentId
                : null
              : segment.assignmentId;
          const metadata = timeMetadata(
            s,
            project,
            assignment,
            {},
            pending.timer,
          );
          const target = {
            projectId: project,
            assignmentId: assignment,
            ...metadata,
          };
          const timer: Timer = {
            ...structuredClone(pending.timer),
            ...target,
            timezone: input.reviewedTimezone ?? pending.timer.timezone,
            startedAt: segment.start,
            note: segment.note ?? pending.timer.note,
            billable:
              project !== null && (segment.billable ?? pending.timer.billable),
          };
          if (!sameTimeTarget(timer, pending.timer)) {
            const rates = timeRates(
              s,
              timer.personId,
              timer.projectId,
              localDate(Date.parse(segment.start), s.studio.timezone),
            );
            timer.billRateCents = rates.billRateCents;
            timer.billCurrency = rates.billCurrency;
          }
          if (
            !sameTimeTarget(timer, pending.timer) ||
            timerAttributionIssue(s, timer)
          ) {
            timer.attribution = captureAttribution(
              s,
              target,
              actor.id,
              at,
              "correction",
            );
            delete timer.attributionHistory;
          }
          const plan = reviewedIntervalPlan(
            staged,
            timer,
            segment.end,
            now,
            splitTimer,
            pending.id,
          );
          if (plan.locked)
            fail("Return the locked week before posting this interval", 409);
          const blocked = plan.parts.find(
            (part) =>
              part.reason &&
              (!allowOverlap || !/^Overlaps\b/i.test(part.reason)),
          );
          if (blocked) fail(blocked.reason!, 409);
          const ids = postInterval(staged, timer, plan.parts);
          newEntries.push(
            ...staged.timeEntries.filter((e) => ids.includes(e.id)),
          );
        }
        if (allowOverlap)
          for (const entry of newEntries) {
            entry.overlapOverride = { actorId: actor.id, recordedAt: at };
            entry.editHistory = [
              ...(entry.editHistory ?? []),
              {
                actorId: actor.id,
                recordedAt: at,
                changes: {
                  overlapOverride: {
                    before: null,
                    after: {
                      actorId: actor.id,
                      recordedAt: at,
                      reason: p.reason,
                    },
                  },
                },
              },
            ];
          }
        s.timeEntries.push(...newEntries);
        pending.entryIds = newEntries.map((e) => e.id);
        pending.status = "posted";
        if (segments) pending.reviewedSegments = structuredClone(segments);
        if (input.reviewedTimezone)
          pending.reviewedTimezone = input.reviewedTimezone;
      }
      pending.status = transition.status;
      pending.resolvedBy = actor.id;
      pending.resolvedAt = at;
      pending.resolutionReason = p.reason;
      result = {
        id: pending.id,
        outcome: pending.status,
        entryIds: pending.entryIds,
      };
      activityText = "Reviewed a stopped time interval";
      break;
    }
    case "week.finalize-inactive": {
      required(
        manages(actor),
        "Only an internal time reviewer can finalize a week",
      );
      const p = parseCommandInput(action, raw, fail),
        owner = existingPerson(s, p.personId);
      required(
        owner.active === false,
        "Administrative finalization is only for inactive people",
      );
      if (weekStart(p.weekStart) !== p.weekStart)
        fail("Week start must be a Monday");
      if (
        s.timers.some((t) => t.personId === owner.id) ||
        unresolvedTimeForWeek(s, owner.id, p.weekStart).length
      )
        fail("Resolve the captured time for this week before finalizing", 409);
      const old = s.weekReviews.find(
        (w) => w.personId === owner.id && w.weekStart === p.weekStart,
      );
      const nextStatus = weekTransition(
        old?.status ?? "unsubmitted",
        "finalize-inactive",
      );
      if (!nextStatus)
        return fail("Return this week before changing its approval", 409);
      if (
        !s.timeEntries.some(
          (t) => t.personId === owner.id && weekStart(t.date) === p.weekStart,
        )
      )
        fail("There is no recorded time in this week");
      const history = old
        ? [
            ...(old.history ?? []),
            {
              status: old.status,
              reason: old.reason,
              updatedAt: old.updatedAt,
              reviewerId: old.reviewerId,
              ...(old.administrativeFinalization
                ? { administrativeFinalization: old.administrativeFinalization }
                : {}),
            },
          ]
        : [];
      if (history.length > 1000)
        fail("This week has reached its review history limit");
      const record = {
        id: old?.id ?? id(),
        personId: owner.id,
        weekStart: p.weekStart,
        status: nextStatus,
        reason: p.reason,
        updatedAt: at,
        reviewerId: actor.id,
        history,
        administrativeFinalization: {
          actorId: actor.id,
          recordedAt: at,
          reason: p.reason,
        },
      };
      if (old) Object.assign(old, record);
      else s.weekReviews.push(record);
      result = { id: record.id };
      activityText =
        "Administratively finalized an inactive person’s time week";
      break;
    }
    case "week.submit":
    case "week.approve":
    case "week.return": {
      const p = parseCommandInput(action, raw, fail);
      const personId = p.personId ?? actor.id;
      existingPerson(s, personId);
      if (weekStart(p.weekStart) !== p.weekStart)
        fail("Week start must be a Monday");
      if (action === "week.submit") {
        required(personId === actor.id);
        if (s.timers.some((t) => t.personId === personId))
          fail("Stop the running timer before submitting a week");
      } else authorizeWeekReview(s, actor, personId, p.reason);
      if (
        action !== "week.return" &&
        unresolvedTimeForWeek(s, personId, p.weekStart).length
      )
        fail(
          "Resolve the captured time affecting this week before submitting or approving it",
          409,
        );
      const old = s.weekReviews.find(
        (w) => w.personId === personId && w.weekStart === p.weekStart,
      );
      if (action === "week.return" && !p.reason.trim())
        fail("A return reason is required");
      if (
        action === "week.return" &&
        s.studio.timeLockedThrough &&
        p.weekStart <= s.studio.timeLockedThrough
      )
        fail(
          `Time on or before ${s.studio.timeLockedThrough} is closed for billing. A finance Partner must reopen that period before this week can be returned.`,
          409,
        );
      const event =
        action === "week.submit"
          ? "submit"
          : action === "week.approve"
            ? "approve"
            : "return";
      const nextStatus = weekTransition(old?.status ?? "unsubmitted", event);
      if (!nextStatus)
        return fail(
          event === "approve"
            ? "Only a submitted week can be approved"
            : event === "return"
              ? "Only a locked week can be returned"
              : "This week is already locked",
          409,
        );
      const history = old
        ? [
            ...(old.history ?? []),
            {
              status: old.status,
              reason: old.reason,
              updatedAt: old.updatedAt,
              reviewerId: old.reviewerId,
              ...(old.administrativeFinalization
                ? { administrativeFinalization: old.administrativeFinalization }
                : {}),
            },
          ]
        : [];
      if (history.length > 1000)
        fail("This week has reached its review history limit");
      const record = {
        id: old?.id ?? id(),
        personId,
        weekStart: p.weekStart,
        status: nextStatus,
        reason: p.reason,
        updatedAt: at,
        reviewerId: action === "week.submit" ? null : actor.id,
        history,
      };
      if (old) {
        delete old.administrativeFinalization;
        Object.assign(old, record);
      } else s.weekReviews.push(record);
      result = { id: record.id };
      activityText = `${record.status} a time week`;
      break;
    }
    case "event.create":
    case "event.update": {
      const creating = action === "event.create";
      const p = (
        creating
          ? parseCommandInput("event.create", raw, fail)
          : parseCommandInput("event.update", raw, fail)
      ) as Record<string, any>;
      if (!creating) requirePatch(p);
      const old = creating ? null : find(s.events, p.id);
      if (old) required(old.organizerId === actor.id || isPartner(actor));
      if (p.projectId) affected(p.projectId);
      if (old?.projectId) affected(old.projectId);
      if (p.attendeeIds)
        p.attendeeIds.forEach((x: string) => activePerson(s, x));
      const merged = { ...old, ...p };
      if (merged.projectId)
        merged.attendeeIds!.forEach((personId: string) =>
          validateMaker(s, merged.projectId!, personId),
        );
      if (new Date(merged.end!).getTime() <= new Date(merged.start!).getTime())
        fail("The event must end after it starts");
      if (creating) {
        if (p.id && s.events.some((e) => e.id === p.id))
          fail("Event identity already exists", 409);
        p.id = p.id ?? id();
        s.events.push({
          ...p,
          organizerId: actor.id,
          status: "Scheduled",
        } as any);
      } else Object.assign(old!, p);
      result = { id: p.id };
      activityText = creating
        ? "Created a calendar event"
        : "Updated a calendar event";
      break;
    }
    case "event.delete": {
      const p = parseCommandInput(action, raw, fail);
      const event = find(s.events, p.id);
      required(event.organizerId === actor.id || isPartner(actor));
      if (event.projectId) affected(event.projectId);
      event.status = eventTransition(event.status, "cancel");
      result = { id: event.id };
      activityText = "Cancelled a calendar event";
      break;
    }
    case "deliverable.obligation": {
      const p = parseCommandInput(action, raw, fail);
      const del = find(s.deliverables, p.id);
      const project = getProject(s, actor, del.projectId);
      required(canPlan(actor, project));
      const obligation = find(del.obligations, p.obligationId);
      if (p.satisfied && !p.evidence.trim())
        fail("Completion evidence is required");
      obligation.satisfied = p.satisfied;
      obligation.evidence = p.evidence;
      del.revision++;
      if (!p.satisfied) {
        del.status = deliverableTransition(del.status, "reopen");
        if (project.status === "Completed")
          fail("Reopen the completed project before changing its work.", 409);
      }
      result = { id: del.id };
      affected(del.projectId);
      activityText = `Updated completion evidence: ${obligation.label}`;
      break;
    }
    case "deliverable.complete": {
      const p = parseCommandInput(action, raw, fail);
      const del = find(s.deliverables, p.id);
      const project = getProject(s, actor, del.projectId);
      required(canPlan(actor, project));
      if (
        s.assignments.some(
          (a) =>
            a.deliverableId === del.id && !a.abandoned && a.status !== "Done",
        )
      )
        fail("Complete the remaining assignments first");
      for (const obligation of del.obligations) {
        const evidence =
          p.obligations?.find((o) => o.id === obligation.id)?.evidence ??
          (obligation.satisfied ? obligation.evidence : "");
        if (!evidence)
          fail("Completion evidence is required for every obligation");
        obligation.satisfied = true;
        obligation.evidence = evidence!;
      }
      del.status = deliverableTransition(del.status, "complete");
      del.revision++;
      result = { id: del.id };
      affected(del.projectId);
      activityText = `Completed deliverable with evidence: ${del.title}`;
      break;
    }
    case "project.reopen": {
      const p = parseCommandInput(action, raw, fail),
        project = getProject(s, actor, p.id);
      required(canPlan(actor, project));
      const transition = projectTransition(project, { type: "reopen" });
      if (!transition.ok) return fail(transition.message, transition.status);
      project.status = transition.next.status;
      project.revision++;
      result = { id: project.id };
      affected(project.id);
      activityText = `Reopened project: ${p.reason}`;
      break;
    }
    case "project.close": {
      const p = parseCommandInput(action, raw, fail);
      const project = getProject(s, actor, p.id);
      required(canPlan(actor, project));
      const deliverables = s.deliverables.filter(
        (d) => d.projectId === project.id,
      );
      const pendingDeliverables = deliverables.filter(
        (d) =>
          d.status !== "Delivered" || d.obligations.some((o) => !o.satisfied),
      );
      if (pendingDeliverables.length && !p.completeDeliverables)
        fail(
          "Complete every deliverable and its obligations before closing the project",
        );
      if (
        s.assignments.some(
          (a) =>
            a.projectId === project.id && !a.abandoned && a.status !== "Done",
        )
      )
        fail("The project still has open assignments");
      const transition = projectTransition(project, { type: "close" });
      if (!transition.ok) return fail(transition.message, transition.status);
      if (pendingDeliverables.length) {
        const needsEvidence = pendingDeliverables.some((d) =>
          d.obligations.some((o) => !o.satisfied),
        );
        if (needsEvidence && !p.evidence)
          fail("Completion evidence is required for remaining delivery checks");
        for (const del of pendingDeliverables) {
          for (const obligation of del.obligations) {
            if (!obligation.satisfied) {
              obligation.satisfied = true;
              obligation.evidence = p.evidence!;
            }
          }
          del.status = deliverableTransition(del.status, "complete");
          del.revision++;
        }
      }
      (project.completionHistory ??= []).push({
        closedAt: at,
        closedBy: actor.id,
        deliverables: structuredClone(deliverables),
      });
      project.status = transition.next.status;
      project.revision++;
      result = { id: project.id };
      affected(project.id);
      activityText = `Closed project: ${project.name}`;
      break;
    }
    case "assignment.comment": {
      const p = parseCommandInput(action, raw, fail),
        task = find(s.assignments, p.id);
      affected(task.projectId);
      for (const mention of p.mentions ?? []) {
        const member = activePerson(s, mention.personId);
        required(
          canProject(member, task.projectId),
          "This person does not have access to the project",
        );
        if (p.text.slice(mention.start, mention.end) !== `@${member.name}`)
          fail("A mentioned name changed. Select that person again.");
      }
      const attachments = p.attachments?.map((file) => {
        const bytes = attachmentBytes(file);
        return {
          id: id(),
          name: file.name,
          type: attachmentType(bytes),
          size: bytes.length,
        };
      });
      const comment = {
        id: id(),
        authorId: actor.id,
        text: p.text,
        createdAt: at,
        ...(p.mentions?.length ? { mentions: p.mentions } : {}),
        ...(attachments?.length ? { attachments } : {}),
      };
      (task.comments ??= []).push(comment);
      task.revision++;
      result = { id: task.id, commentId: comment.id };
      activityText = `Commented on task: ${task.title}`;
      break;
    }
    case "assignment.comment.react": {
      const p = parseCommandInput(action, raw, fail),
        task = find(s.assignments, p.id);
      affected(task.projectId);
      const comment =
        task.comments?.find((item) => item.id === p.commentId) ??
        fail("The comment is no longer available", 404);
      const reactions = comment.reactions ?? [],
        reaction = reactions.find((item) => item.emoji === p.emoji);
      const present = reaction?.personIds.includes(actor.id) ?? false;
      if (p.active !== present) {
        if (p.active) {
          if (reaction) reaction.personIds.push(actor.id);
          else reactions.push({ emoji: p.emoji, personIds: [actor.id] });
        } else if (reaction)
          reaction.personIds = reaction.personIds.filter(
            (personId) => personId !== actor.id,
          );
        comment.reactions = reactions.filter(
          (item) => item.personIds.length > 0,
        );
        task.revision++;
      }
      result = {
        id: task.id,
        commentId: comment.id,
        emoji: p.emoji,
        active: p.active,
      };
      activityText = "";
      break;
    }
    case "assignment.comments.read": {
      const p = parseCommandInput(action, raw, fail),
        task = find(s.assignments, p.id);
      affected(task.projectId);
      const comments = task.comments ?? [],
        index = comments.findIndex((comment) => comment.id === p.commentId);
      if (index < 0) fail("The comment is no longer available", 404);
      const previous = comments.findIndex(
        (comment) => comment.id === task.commentReads?.[actor.id],
      );
      if (index > previous) (task.commentReads ??= {})[actor.id] = p.commentId;
      result = { id: task.id, commentId: task.commentReads?.[actor.id] };
      activityText = "";
      break;
    }
    case "activity.note": {
      const p = parseCommandInput(action, raw, fail);
      if (p.projectId) affected(p.projectId);
      else required(actor.type !== "Contractor");
      activityText = p.text;
      result = {};
      break;
    }
    default:
      fail("Unknown action", 400);
  }
  const summaryMappings: Record<string, Record<string, string>> = {
    "project.update": {
      operationalDescription: "description",
      operationalPurpose: "purpose",
      operationalDirection: "direction",
      operationalBrief: "brief",
    },
    "opportunity.update": {
      sharedDescription: "description",
      sharedNextAction: "nextAction",
    },
    "source.create": {
      operationalTitle: "title",
      operationalContent: "content",
    },
    "source.update": {
      operationalTitle: "title",
      operationalContent: "content",
    },
  };
  const summaryFields = summaryMappings[action];
  if (summaryFields && raw && typeof raw === "object") {
    const supplied = raw as Record<string, unknown>,
      fields = Object.fromEntries(
        Object.entries(summaryFields)
          .filter(([key]) => key in supplied)
          .map(([key, destination]) => [destination, supplied[key] as string]),
      );
    if (Object.keys(fields).length) {
      const collection = action.startsWith("project.")
        ? "projects"
        : action.startsWith("opportunity.")
          ? "opportunities"
          : "sources";
      const record = operationalRecords(s, collection).find(
        (r) => r.id === result.id,
      )!;
      publishOperationalFields(s, collection, record, fields, actor.id, at);
      record.operationalReviewedHash = operationalSourceHash(
        collection,
        record,
      );
    }
  }
  if (raw && typeof raw === "object")
    publishWorkflowMutation(
      s,
      actor,
      action,
      raw as Record<string, unknown>,
      result,
      workflowBefore,
      at,
    );
  invalidateOperationalReviews(s);
  promoteStudioSchema(s);
  if (privateFinancialRecord({ text: activityText })) audience = "finance";
  return { result, projectId, text: activityText, audience };
}

export const applyAction: typeof applyCoreAction = (
  state,
  actor,
  action,
  raw,
  now,
  external,
  activity,
  capture,
) => {
  const existing = new Set(
    [
      ...state.projects,
      ...state.deliverables,
      ...state.assignments,
      ...(state.agreements ?? []),
    ].map((r) => r.id),
  );
  const opportunitiesBefore = new Map(
    state.opportunities.map((row) => [row.id, structuredClone(row)]),
  );
  try {
    const changed = applyCoreAction(
      state,
      actor,
      action,
      raw,
      now,
      external,
      activity,
      capture,
    );
    recordOpportunityCloseDates(
      state,
      new Map([...opportunitiesBefore].map(([id, row]) => [id, row.lifecycle])),
      now ?? new Date(),
    );
    for (const opportunity of state.opportunities)
      recordOpportunityGrowthEvent(
        state,
        opportunitiesBefore.get(opportunity.id) ?? null,
        opportunity,
        actor.id,
        now ?? new Date(),
      );
    if (action === "interaction.remove")
      for (const source of state.sources)
        if (
          source.capture &&
          source.capture.interactionId === changed.result.id
        )
          source.capture.interactionId = null;
    validateCrmGrowthState(state);
    validateCrmRecordsState(state);
    promoteStudioSchema(state);
    recordAuthorizedOfferCoverage(
      state,
      actor,
      action,
      raw,
      changed.result,
      now ?? new Date(),
    );
    if (
      [
        ...state.projects,
        ...state.deliverables,
        ...state.assignments,
        ...(state.agreements ?? []),
      ].some((r) => !existing.has(r.id))
    )
      assertAllocationAvailable(state);
    if (
      state.workReferenceRegistry ||
      [
        "organization.create",
        "project.create",
        "deliverable.create",
        "assignment.create",
        "opportunity.convert",
        "change.approve",
        "agreement.create",
        "offer.authorize",
      ].includes(action)
    )
      synchronizeWorkReferences(state);
    for (const allocation of state.effortAllocations ?? []) {
      const period = state.servicePeriods?.find(
        (p) => p.id === allocation.periodId,
      );
      if (
        allocation.status !== "superseded" &&
        period &&
        !effectiveCoverage(state, allocation.taskId).some(
          (c) =>
            c.agreementId === period.agreementId &&
            c.versionId === period.versionId,
        )
      )
        allocation.needsReview = true;
    }
    validateCommercialReferences(state);
    const record = [
      ...state.projects,
      ...state.deliverables,
      ...state.assignments,
      ...(state.agreements ?? []),
    ].find((r) => r.id === changed.result.id);
    if (record?.reference) changed.result.reference = record.reference;
    if (state.timeTrash)
      state.timeTrash = state.timeTrash.filter(
        (item) =>
          Date.parse(item.deletedAt) > (now ?? new Date()).getTime() - 86400000,
      );
    return changed;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(
      422,
      error instanceof Error
        ? error.message
        : "Work reference could not be saved",
    );
  }
};
