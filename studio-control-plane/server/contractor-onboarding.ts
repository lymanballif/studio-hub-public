import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  CONTRACTOR_GUIDE_VERSION,
  CONTRACTOR_LESSONS,
  CONTRACTOR_SCHEMA_VERSION,
  contractorGuideComplete,
  contractorGuideTransition,
} from "../shared/contractor-onboarding.js";
import { isInternalPartner } from "../shared/permissions.js";
import type { Person, Project, StudioState } from "../shared/types.js";
import {
  operationalPerson,
  operationalReview,
  publishOperationalFields,
  safeWorkflowText,
} from "./operational-review.js";
import { financialArtifact, financialNarrative } from "./financial-privacy.js";

type Fail = (message: string, status?: number) => never;
const ident = z.string().trim().min(1).max(200);
const instant = z.string().datetime({ offset: true });
const lessonIds = CONTRACTOR_LESSONS.map((lesson) => lesson.id) as [
  (typeof CONTRACTOR_LESSONS)[number]["id"],
  ...(typeof CONTRACTOR_LESSONS)[number]["id"][],
];
export const contractorOnboardingInputSchema = z
  .object({
    guideVersion: z.literal(CONTRACTOR_GUIDE_VERSION),
    action: z.enum(["start", "acknowledge", "dismiss", "resume"]),
    lessonId: z.enum(lessonIds).optional(),
  })
  .strict()
  .refine(
    (input) =>
      (input.action === "acknowledge") === (input.lessonId !== undefined),
    "Choose a lesson only when acknowledging it",
  );
export const contractorOnboardingRecordSchema = z
  .object({
    personId: ident,
    guideVersion: z.literal(CONTRACTOR_GUIDE_VERSION),
    startedAt: instant.nullable(),
    completedAt: instant.nullable(),
    dismissedAt: instant.nullable(),
    completedLessonIds: z
      .array(z.enum(lessonIds))
      .max(CONTRACTOR_LESSONS.length)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate lesson"),
    updatedAt: instant,
  })
  .strict()
  .refine(
    (record) => !!record.completedAt === contractorGuideComplete(record),
    "Guide completion must match acknowledged lessons",
  )
  .refine(
    (record) => !record.completedLessonIds.length || record.startedAt !== null,
    "Acknowledged lessons need a started guide",
  );
export const contractorAccessFollowUpSchema = z
  .object({
    id: ident,
    personId: ident,
    projectId: ident,
    taskIds: z.array(ident).max(100000),
    createdAt: instant,
    createdBy: ident,
  })
  .strict();

const contractorActions = new Set([
  "assignment.update",
  "assignment.move",
  "assignment.submit",
  "assignment.review",
  "assignment.comment",
  "assignment.comment.react",
  "assignment.comments.read",
  "time.create",
  "time.sheet.set",
  "time.bulk",
  "time.favorite.toggle",
  "time.reminders.update",
  "time.update",
  "time.delete",
  "time.restore",
  "timer.restore",
  "time.pending.reconcile",
  "time.pending.dismiss",
  "timer.start",
  "timer.update",
  "timer.switch",
  "timer.stop",
  "timer.discard",
  "week.submit",
  "person.details.update",
  "contractor.onboarding.update",
]);

/** A Partner's contractor setup publishes only safe roster identity. Private profile
 * details and rates are never candidates; the approval remains content-bound. */
export function publishContractorIdentity(
  state: StudioState,
  person: Person,
  actorId: string,
  at: string,
  previous?: { person: Person; fields: Record<string, string> },
) {
  const approved = { ...operationalReview(state, "people", person)?.fields };
  if (previous)
    for (const key of ["name", "email", "title"] as const)
      if (
        person[key] === previous.person[key] &&
        previous.fields[key] !== undefined
      )
        approved[key] = previous.fields[key];
  const name = approved.name ?? person.name,
    email = approved.email ?? person.email ?? "";
  const fields: Record<string, string> = {
    name: safeWorkflowText(name) ? name : "",
    email:
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      !financialNarrative(email) &&
      !financialArtifact(email)
        ? email
        : "",
  };
  if (approved.title !== undefined)
    fields.title = safeWorkflowText(approved.title) ? approved.title : "";
  publishOperationalFields(state, "people", person, fields, actorId, at);
}

export function assertContractorAction(
  actor: Person,
  action: string,
  fail: Fail,
) {
  if (actor.type === "Contractor" && !contractorActions.has(action))
    fail("This action is reserved for the internal team.", 403);
}

export function updateContractorOnboarding(
  state: StudioState,
  actor: Person,
  raw: unknown,
  at: string,
  fail: Fail,
) {
  if (actor.active === false || actor.type !== "Contractor")
    fail("This guide is for your active contractor account.", 403);
  const parsed = contractorOnboardingInputSchema.safeParse(raw);
  if (!parsed.success) fail("Choose a current guide lesson and action.");
  const input = parsed.data;
  state.contractorOnboarding ??= [];
  let record = state.contractorOnboarding.find(
    (item) =>
      item.personId === actor.id && item.guideVersion === input.guideVersion,
  );
  if (!record) {
    if (state.contractorOnboarding.length >= 20000)
      fail(
        "The studio has reached its guide history limit. Ask a Partner for help.",
        409,
      );
    record = {
      personId: actor.id,
      guideVersion: CONTRACTOR_GUIDE_VERSION,
      startedAt: null,
      completedAt: null,
      dismissedAt: null,
      completedLessonIds: [],
      updatedAt: at,
    };
    state.contractorOnboarding.push(record);
  }
  Object.assign(record, contractorGuideTransition(record, input, at));
  state.schemaVersion = Math.max(
    state.schemaVersion ?? 1,
    CONTRACTOR_SCHEMA_VERSION,
  );
  return { personId: actor.id, guideVersion: record.guideVersion };
}

/** Learning state is not a person profile, and progress never creates business events. */
export function projectContractorOnboarding(
  raw: StudioState,
  view: StudioState,
  actor: Person,
) {
  const partner = isInternalPartner(actor);
  view.contractorOnboarding = structuredClone(
    (raw.contractorOnboarding ?? []).filter(
      (item) => partner || item.personId === actor.id,
    ),
  );
  const logged = new Set(raw.timeEntries.map((entry) => entry.personId));
  const submitted = new Set(
    raw.weekReviews
      .filter((week) =>
        [week, ...(week.history ?? [])].some(
          (record) =>
            record.status === "Submitted" ||
            (record.status === "Approved" &&
              !record.administrativeFinalization),
        ),
      )
      .map((week) => week.personId),
  );
  view.contractorMilestones = raw.people
    .filter(
      (person) =>
        person.type === "Contractor" && (partner || person.id === actor.id),
    )
    .map((person) => ({
      personId: person.id,
      firstTimeLogged: logged.has(person.id),
      firstWeekSubmitted: submitted.has(person.id),
    }));
  view.contractorAccessFollowUps =
    actor.type !== "Contractor" && (partner || actor.role === "Operations")
      ? (raw.contractorAccessFollowUps ?? [])
          .map((item) => ({
            ...item,
            taskIds: item.taskIds.filter((id) => {
              const task = raw.assignments.find((task) => task.id === id),
                person = raw.people.find(
                  (person) => person.id === item.personId,
                );
              return (
                task &&
                person &&
                !task.abandoned &&
                task.status !== "Done" &&
                (task.makerId === person.id || task.reviewerId === person.id) &&
                (person.active === false ||
                  (person.type === "Contractor" &&
                    !person.projectIds.includes(task.projectId)))
              );
            }),
          }))
          .filter((item) => item.taskIds.length > 0)
      : [];
  delete view.contractorSupportContact;
  for (const person of view.people) {
    if (partner || person.id === actor.id) {
      const contactId = raw.people.find(
        (original) => original.id === person.id,
      )?.contractorContactId;
      if (contactId !== undefined) person.contractorContactId = contactId;
    } else delete person.contractorContactId;
  }
  if (actor.type !== "Contractor") return;
  const selected = raw.people.find(
    (person) =>
      person.id === actor.contractorContactId &&
      person.active !== false &&
      person.type !== "Contractor",
  );
  const contact = selected ?? raw.people.find(isInternalPartner);
  if (!contact) return;
  const fields = operationalReview(raw, "people", contact)?.fields;
  view.contractorSupportContact = {
    personId: contact.id,
    name: operationalPerson(raw, contact).name,
    email:
      fields?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)
        ? fields.email
        : "",
    needsReassignment: !selected,
  };
}

export function assertAccessReview(
  state: StudioState,
  input: Record<string, unknown>,
  fail: Fail,
) {
  if (input.accessReviewedRevision !== state.revision)
    fail(
      "Review the current contractor access preview before granting access.",
      409,
    );
}

export function prepareContractorPersonPatch(
  state: StudioState,
  actor: Person,
  input: Record<string, any>,
  target: Person | null,
  fail: Fail,
) {
  const nextType = input.type ?? target?.type;
  if (nextType === "Contractor") {
    const conversion = !!target && target.type !== "Contractor";
    const reactivation =
      !!target && target.active === false && input.active === true;
    if ((conversion || reactivation) && !Array.isArray(input.projectIds))
      fail(
        "Choose the projects explicitly before changing contractor access.",
        409,
      );
    const grants = (input.projectIds ?? target?.projectIds ?? []) as string[];
    if (
      target?.active === false &&
      input.active !== true &&
      input.active !== false &&
      input.projectIds?.length
    )
      fail(
        "Reactivate the contractor with an explicit project selection before granting access.",
        409,
      );
    if (
      conversion ||
      reactivation ||
      grants.some((id) => !target?.projectIds.includes(id))
    )
      assertAccessReview(state, input, fail);
    if (!target || conversion) {
      input.role = "Designer";
      input.financeAccess = false;
      input.contractorContactId ??= actor.id;
    }
    if (input.active === false) input.projectIds = [];
  } else if (
    target?.type === "Contractor" &&
    input.type === "Employee" &&
    input.studioAccessAcknowledged !== true
  ) {
    fail("Confirm the expansion to internal studio access.", 409);
  }
  if (
    input.contractorContactId !== undefined &&
    input.contractorContactId !== null
  ) {
    const contact = state.people.find(
      (person) => person.id === input.contractorContactId,
    );
    if (!contact || contact.active === false || contact.type === "Contractor")
      fail("Choose an active internal point of contact.");
  }
  delete input.accessReviewedRevision;
  delete input.studioAccessAcknowledged;
}

/** Clear owner slots before member synchronization can accidentally restore a revoked grant. */
export function removeContractorProjectMembership(
  state: StudioState,
  person: Person,
  project: Project,
  at: string,
  actorId: string,
) {
  const hadMembership = project.memberIds.includes(person.id);
  project.memberIds = project.memberIds.filter((id) => id !== person.id);
  let changed = hadMembership;
  for (const key of [
    "commercialOwnerId",
    "creativeOwnerId",
    "deliveryOwnerId",
  ] as const)
    if (project[key] === person.id) {
      project[key] = null;
      changed = true;
    }
  const taskIds = state.assignments
    .filter(
      (task) =>
        task.projectId === project.id &&
        !task.abandoned &&
        task.status !== "Done" &&
        (task.makerId === person.id || task.reviewerId === person.id),
    )
    .map((task) => task.id);
  if (taskIds.length) {
    state.contractorAccessFollowUps ??= [];
    if (
      !state.contractorAccessFollowUps.some(
        (item) =>
          item.personId === person.id &&
          item.projectId === project.id &&
          item.taskIds.every((id) => taskIds.includes(id)) &&
          taskIds.every((id) => item.taskIds.includes(id)),
      )
    )
      state.contractorAccessFollowUps.push({
        id: randomUUID(),
        personId: person.id,
        projectId: project.id,
        taskIds,
        createdAt: at,
        createdBy: actorId,
      });
  }
  if (changed) project.revision++;
}

export function validateContractorOnboarding(state: StudioState) {
  const keys = new Set<string>();
  for (const record of state.contractorOnboarding ?? []) {
    const key = `${record.personId}:${record.guideVersion}`;
    if (keys.has(key)) throw new Error("Duplicate contractor guide progress");
    keys.add(key);
    if (!state.people.some((person) => person.id === record.personId))
      throw new Error("Missing contractor guide person");
  }
  for (const person of state.people)
    if (
      person.contractorContactId &&
      !state.people.some((contact) => contact.id === person.contractorContactId)
    )
      throw new Error("Missing contractor point of contact");
  for (const item of state.contractorAccessFollowUps ?? []) {
    if (
      !state.people.some((person) => person.id === item.personId) ||
      !state.people.some((person) => person.id === item.createdBy) ||
      !state.projects.some((project) => project.id === item.projectId) ||
      item.taskIds.some(
        (id) => !state.assignments.some((task) => task.id === id),
      )
    )
      throw new Error("Missing contractor reassignment reference");
  }
}
