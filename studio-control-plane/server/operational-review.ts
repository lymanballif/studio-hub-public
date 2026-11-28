import { personAvatarUrl, personDisplayName } from "./team-profiles.js";
import { createHash } from "node:crypto";
import type {
  StudioState,
  OperationalReview,
  Person,
} from "../shared/types.js";
import {
  canAccessPersonalDetails,
  personalDetailFields,
} from "../shared/person-details.js";
import { financialArtifact, financialNarrative } from "./financial-privacy.js";
import { safeWorkUrl } from "../shared/work-links.js";
export const operationalCollections = [
  "followUpCompletions",
  "interactions",
  "contacts",
  "taskComments",
  "studio",
  "people",
  "organizations",
  "opportunities",
  "projects",
  "deliverables",
  "assignments",
  "reviews",
  "sources",
  "timeEntries",
  "timers",
  "weekReviews",
  "changes",
  "events",
  "activities",
  "personalDetails",
] as const;
export type OperationalCollection = (typeof operationalCollections)[number];
type RecordValue = Record<string, any>;
const bindings: Record<OperationalCollection, string[]> = {
  followUpCompletions: ["action", "outcome"],
  interactions: ["summary"],
  contacts: [
    "relationshipNotes",
    "nextFollowUp",
    "name",
    "emails",
    "phoneNumber",
    "affiliations",
  ],
  taskComments: ["text"],
  personalDetails: [...personalDetailFields],
  studio: ["name"],
  people: ["name", "title", "email"],
  organizations: [
    "nextFollowUp",
    "relationshipNotes",
    "name",
    "website",
    "industry",
    "contactName",
    "email",
    "contacts",
    "phoneNumber",
  ],
  opportunities: ["name", "description", "nextAction", "source", "closeNote"],
  projects: [
    "name",
    "description",
    "purpose",
    "direction",
    "phase",
    "brief",
    "links",
  ],
  deliverables: ["title", "description", "obligations"],
  assignments: ["title", "description", "blocker"],
  reviews: ["artifactUrl", "note", "decisionNote"],
  sources: ["title", "content", "url", "author", "externalId"],
  timeEntries: ["note", "phase"],
  timers: ["note", "phase"],
  weekReviews: ["reason"],
  changes: ["title", "description", "evidence"],
  events: ["title", "location", "notes"],
  activities: ["text"],
};
export function operationalRecords(
  s: StudioState,
  collection: OperationalCollection,
): RecordValue[] {
  return collection === "taskComments"
    ? s.assignments.flatMap((task) => task.comments ?? [])
    : collection === "studio"
      ? [s.studio]
      : collection === "personalDetails"
        ? s.people
            .filter((p) => p.personalDetails)
            .map((p) => ({ id: p.id, ...p.personalDetails }))
        : ((s[collection] ?? []) as unknown as RecordValue[]);
}
export const operationalId = (
  collection: OperationalCollection,
  record: RecordValue,
) => (collection === "studio" ? "studio" : (record.id as string));
export function operationalSourceHash(
  collection: OperationalCollection,
  record: RecordValue,
): string {
  // Missing phone fields keep legacy client reviews valid. Once supplied, the
  // number is content-bound just like the other contact fields.
  const body = Object.fromEntries(
    bindings[collection]
      .filter(
        (key) =>
          (collection !== "organizations" ||
            !["phoneNumber", "website"].includes(key) ||
            record[key] !== undefined) &&
          (!["relationshipNotes", "nextFollowUp", "closeNote"].includes(key) ||
            record[key] !== undefined),
      )
      .map((key) => [
        key,
        key === "obligations"
          ? (record[key] ?? []).map((o: RecordValue) => ({
              id: o.id,
              label: o.label,
            }))
          : (record[key] ?? null),
      ]),
  );
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}
export function operationalReview(
  s: StudioState,
  collection: OperationalCollection,
  record: RecordValue,
): OperationalReview | undefined {
  return s.operationalReviews?.find(
    (r) =>
      r.collection === collection &&
      r.recordId === operationalId(collection, record) &&
      r.sourceHash === operationalSourceHash(collection, record),
  );
}
export function operationalFieldAllowed(
  collection: OperationalCollection,
  record: RecordValue,
  key: string,
): boolean {
  if (
    bindings[collection].includes(key) &&
    ![
      "contacts",
      "links",
      "obligations",
      "emails",
      "affiliations",
      "evidence",
      "source",
      "externalId",
    ].includes(key)
  )
    return true;
  if (collection === "contacts")
    return (
      (record.emails ?? []).some(
        (_email: string, i: number) => key === `emails.${i}`,
      ) ||
      (record.affiliations ?? []).some(
        (link: RecordValue) =>
          key === `affiliations.${link.id}.title` ||
          (link.emails ?? []).some(
            (_email: string, i: number) =>
              key === `affiliations.${link.id}.emails.${i}`,
          ),
      )
    );
  if (collection === "projects")
    return (record.links ?? []).some((l: RecordValue) =>
      ["title", "url"].some((field) => key === `links.${l.id}.${field}`),
    );
  if (collection === "deliverables")
    return (record.obligations ?? []).some(
      (o: RecordValue) => key === `obligations.${o.id}.label`,
    );
  if (collection === "organizations")
    return (record.contacts ?? []).some(
      (c: RecordValue, i: number) =>
        ["name", "role"].some((field) => key === `contacts.${i}.${field}`) ||
        (c.emails ?? []).some(
          (_email: string, j: number) => key === `contacts.${i}.emails.${j}`,
        ),
    );
  return false;
}
export const OPERATIONAL_REVIEW_LIMIT = 20000;
export function assertOperationalReviewRoom(
  s: StudioState,
  targets: { collection: OperationalCollection; id?: string }[],
): void {
  const additions = targets.filter(
    (target) =>
      !target.id ||
      !(s.operationalReviews ?? []).some(
        (r) => r.collection === target.collection && r.recordId === target.id,
      ),
  ).length;
  if (
    (s.operationalReviews?.length ?? 0) + additions >
    OPERATIONAL_REVIEW_LIMIT
  )
    throw new Error(
      "The studio has reached its reviewed-context storage limit. Review and export records before adding more.",
    );
}
export function publishOperationalFields(
  s: StudioState,
  collection: OperationalCollection,
  record: RecordValue,
  fields: Record<string, string>,
  actorId: string,
  at: string,
  workflow = false,
): void {
  assertOperationalReviewRoom(s, [
    { collection, id: operationalId(collection, record) },
  ]);
  const previous = operationalReview(s, collection, record);
  s.operationalReviews = (s.operationalReviews ?? []).filter(
    (r) =>
      !(
        r.collection === collection &&
        r.recordId === operationalId(collection, record)
      ),
  );
  const workflowFields = new Set(previous?.workflowFields ?? []),
    fieldReviews = explicitFieldReviews(previous);
  for (const key of Object.keys(fields))
    if (workflow) {
      workflowFields.add(key);
      delete fieldReviews[key];
    } else {
      workflowFields.delete(key);
      fieldReviews[key] = { reviewedBy: actorId, reviewedAt: at };
    }
  s.operationalReviews.push({
    collection,
    recordId: operationalId(collection, record),
    sourceHash: operationalSourceHash(collection, record),
    fields: { ...previous?.fields, ...fields },
    reviewedBy: actorId,
    reviewedAt: at,
    ...(workflowFields.size ? { workflowFields: [...workflowFields] } : {}),
    ...(Object.keys(fieldReviews).length ? { fieldReviews } : {}),
  });
}
function explicitFieldReviews(
  review?: OperationalReview,
): NonNullable<OperationalReview["fieldReviews"]> {
  return Object.fromEntries(
    Object.keys(review?.fields ?? {})
      .filter((key) => !review?.workflowFields?.includes(key))
      .map((key) => [
        key,
        review?.fieldReviews?.[key] ?? {
          reviewedBy: review!.reviewedBy,
          reviewedAt: review!.reviewedAt,
        },
      ]),
  );
}
const workflowBindings: Partial<Record<OperationalCollection, string[]>> = {
  followUpCompletions: ["outcome"],
  interactions: ["summary"],
  contacts: ["relationshipNotes", "nextFollowUp"],
  organizations: ["relationshipNotes", "nextFollowUp"],
  opportunities: ["nextAction", "closeNote"],
  assignments: ["title", "description", "blocker"],
  reviews: ["note", "decisionNote", "artifactUrl"],
  taskComments: ["text"],
  timeEntries: ["note", "phase"],
  timers: ["note", "phase"],
  weekReviews: ["reason"],
  activities: ["text"],
};
const currencyPattern = Intl.supportedValuesOf("currency").join("|");
const workflowMoney = new RegExp(
  `\\b(?:${currencyPattern})\\b\\s*(?:\\(\\s*)?[+\\-−]?\\s*\\d|\\d[\\d,.]*\\s*\\)?\\s*\\b(?:${currencyPattern})\\b`,
  "i",
);
/** Work fields are shared when deliberately saved through an authorized work
 * action. Historical/imported prose, sources, commercial records and URLs still
 * require explicit Partner publication. Monetary work notes and links need review. */
export function safeWorkflowText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !financialNarrative(value) &&
    !financialArtifact(value) &&
    !workflowMoney.test(value) &&
    !/\p{Sc}\s*(?:\(\s*)?[+\-−]?\s*\d|\d[\d,.]*\s*\)?\s*\p{Sc}|\b[A-Z]{3}\s*\d|\b\d[\d,.]*\s*[A-Z]{3}\b/u.test(
      value,
    ) &&
    !/\b[a-z][a-z\d+.-]*:\/\/|\bwww\.|\b[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,63}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|\b(?:remuneration|wages?|retainers?)\b/i.test(
      value,
    )
  );
}
/** Submission is an explicit project share, but a financial URL still requires private handling. */
export function safeOperationalUrl(value: unknown): value is string {
  if (
    !safeWorkUrl(value) ||
    financialArtifact(value) ||
    financialNarrative(value)
  )
    return false;
  const url = new URL(value);
  return (
    !Array.from(url.searchParams.keys()).some((key) =>
      /amount|price|fee|cost|rate|salary|payroll|revenue|profit|margin|budget|payment/i.test(
        key,
      ),
    ) && !/(?:amount|price|fee|cost|salary|budget)=/i.test(url.hash)
  );
}
function workflowValue(record: RecordValue, key: string): unknown {
  const parts = key.split(".");
  if (parts[0] === "affiliations") {
    const link = (record.affiliations ?? []).find(
      (a: RecordValue) => a.id === parts[1],
    );
    return parts[2] === "emails"
      ? link?.emails?.[Number(parts[3])]
      : link?.[parts[2]!];
  }
  if (parts[0] === "emails") return record.emails?.[Number(parts[1])];
  return record[key];
}
const relationshipOpportunityWorkflow = (input: RecordValue) =>
  Object.keys(input).every((key) =>
    [
      "id",
      "expectedOpportunityRevision",
      "stage",
      "nextAction",
      "nextActionDate",
      "lifecycle",
      "closeReason",
      "closeNote",
    ].includes(key),
  ) &&
  ["nextAction", "closeNote"].every(
    (key) => !(key in input) || safeWorkflowText(input[key]),
  );
type WorkflowSnapshot = Map<
  string,
  { record: RecordValue; review: OperationalReview }
>;
const workflowKey = (collection: OperationalCollection, id: string) =>
  `${collection}:${id}`;
export function captureWorkflowPublications(
  s: StudioState,
  actor: Person,
  action: string,
  input: RecordValue,
): WorkflowSnapshot {
  const result: WorkflowSnapshot = new Map();
  const collection: OperationalCollection | undefined = action.startsWith(
    "followup.",
  )
    ? input.targetType === "company"
      ? "organizations"
      : input.targetType === "contact"
        ? "contacts"
        : "opportunities"
    : action === "contact.update"
      ? "contacts"
      : action === "organization.update"
        ? "organizations"
        : action === "interaction.update"
          ? "interactions"
          : action === "interaction.log" && input.contactFollowUp
            ? "contacts"
            : action === "interaction.log" && input.followUp
              ? "organizations"
              : action === "opportunity.update"
                ? "opportunities"
                : [
                      "assignment.update",
                      "assignment.move",
                      "assignment.submit",
                    ].includes(action)
                  ? "assignments"
                  : action === "assignment.review"
                    ? "reviews"
                    : action === "time.update"
                      ? "timeEntries"
                      : ["timer.update", "timer.stop"].includes(action)
                        ? "timers"
                        : [
                              "week.submit",
                              "week.approve",
                              "week.return",
                            ].includes(action)
                          ? "weekReviews"
                          : undefined;
  if (
    !collection ||
    (collection === "opportunities" &&
      !action.startsWith("followup.") &&
      !relationshipOpportunityWorkflow(input))
  )
    return result;
  const record = operationalRecords(s, collection).find((record) =>
    collection === "weekReviews"
      ? record.personId === (input.personId ?? actor.id) &&
        record.weekStart === input.weekStart
      : record.id ===
        (action.startsWith("followup.")
          ? input.targetId
          : action === "interaction.log"
            ? (input.contactFollowUp?.contactId ?? input.organizationId)
            : input.id),
  );
  if (record) {
    const review = operationalReview(s, collection, record);
    if (review)
      result.set(workflowKey(collection, record.id), {
        record: structuredClone(
          Object.fromEntries(
            bindings[collection].map((key) => [key, record[key]]),
          ),
        ),
        review: structuredClone(review),
      });
  }
  return result;
}
export function publishWorkflowMutation(
  s: StudioState,
  actor: Person,
  action: string,
  input: RecordValue,
  result: RecordValue,
  before: WorkflowSnapshot,
  at: string,
): void {
  const targets: {
    collection: OperationalCollection;
    id: string;
    keys: string[];
    copy?: Record<string, string>;
    copyReview?: OperationalReview;
  }[] = [];
  const target = (
    collection: OperationalCollection,
    id: unknown,
    keys: string[],
  ) => {
    if (typeof id === "string") targets.push({ collection, id, keys });
  };
  const supplied = (keys: string[]) =>
    keys.filter((key) => Object.hasOwn(input, key));
  if (action.startsWith("followup.")) {
    const collection =
      input.targetType === "company"
        ? "organizations"
        : input.targetType === "contact"
          ? "contacts"
          : "opportunities";
    const key =
      input.targetType === "opportunity" ? "nextAction" : "nextFollowUp";
    target(
      collection,
      input.targetId,
      action === "followup.complete" ? [key] : [],
    );
    if (action === "followup.complete") {
      const previous = before.get(workflowKey(collection, input.targetId));
      const completion = s.followUpCompletions?.find(
        (item) => item.id === result.completionId,
      );
      const approved = previous?.review.fields[key];
      targets.push({
        collection: "followUpCompletions",
        id: result.completionId,
        keys: ["outcome"],
        copy:
          completion && approved === completion.action
            ? { action: approved }
            : undefined,
      });
    }
  }
  if (action === "interaction.log") {
    target("interactions", result.id, ["summary"]);
    if (input.followUp)
      target("organizations", input.organizationId, ["nextFollowUp"]);
    if (input.contactFollowUp)
      target("contacts", input.contactFollowUp.contactId, ["nextFollowUp"]);
  }
  if (action === "interaction.update")
    target("interactions", result.id, supplied(["summary"]));
  if (action === "contact.create" || action === "contact.update")
    target(
      "contacts",
      result.id,
      supplied(["relationshipNotes", "nextFollowUp"]),
    );
  if (action === "organization.create" || action === "organization.update")
    target(
      "organizations",
      result.id,
      supplied(["relationshipNotes", "nextFollowUp"]),
    );
  if (action === "opportunity.update" && relationshipOpportunityWorkflow(input))
    target("opportunities", result.id, supplied(["nextAction", "closeNote"]));
  if (action === "assignment.create")
    target("assignments", result.id, ["title", "description", "blocker"]);
  if (action === "assignment.update" || action === "assignment.move")
    target(
      "assignments",
      input.id,
      supplied(["title", "description", "blocker"]),
    );
  if (action === "assignment.submit") {
    target("reviews", result.id, ["note", "artifactUrl"]);
    if (input.clearBlocker) target("assignments", input.id, ["blocker"]);
  }
  if (action === "assignment.review")
    target("reviews", result.id, ["decisionNote"]);
  if (action === "assignment.comment")
    target("taskComments", result.commentId, ["text"]);
  if (action === "time.create" || action === "time.update")
    target("timeEntries", result.id, ["note", ...supplied(["phase"])]);
  if (action === "timer.start" || action === "timer.update")
    target("timers", result.id, supplied(["note", "phase"]));
  if (action === "timer.stop") {
    // Stopping a legacy timer cannot classify its old private note. Carry only the
    // exact already-published timer text into each resulting time entry.
    const timer = before.get(workflowKey("timers", input.id));
    for (const id of result.entryIds ?? [])
      if (timer)
        targets.push({
          collection: "timeEntries",
          id,
          keys: [],
          copy: Object.fromEntries(
            Object.entries(timer.review.fields).filter(([key]) =>
              (workflowBindings.timeEntries ?? []).includes(key),
            ),
          ),
          copyReview: timer.review,
        });
  }
  if (["week.submit", "week.approve", "week.return"].includes(action))
    target("weekReviews", result.id, ["reason"]);
  for (const { collection, id, keys, copy, copyReview } of targets) {
    const record = operationalRecords(s, collection).find(
      (record) => record.id === id,
    );
    if (!record || record.audience === "finance") continue;
    const previous = before.get(workflowKey(collection, id));
    // A changed field loses its old classification. Preserve approved summaries
    // for untouched fields without copying any unreviewed original prose.
    const retained = Object.fromEntries(
      Object.entries(previous?.review.fields ?? {}).filter(
        ([key]) =>
          JSON.stringify(workflowValue(previous!.record, key)) ===
          JSON.stringify(workflowValue(record, key)),
      ),
    );
    const fields = { ...retained, ...copy };
    for (const key of keys)
      if (
        (workflowBindings[collection] ?? []).includes(key) &&
        (safeWorkflowText(record[key]) ||
          (collection === "reviews" &&
            key === "artifactUrl" &&
            action === "assignment.submit" &&
            safeOperationalUrl(record[key])))
      )
        fields[key] = record[key];
      else delete fields[key];
    if (!Object.keys(fields).length) continue;
    // Retained explicit Partner fields keep their provenance; only deliberately
    // saved workflow fields receive the workflow marker.
    const current = operationalReview(s, collection, record),
      workflowFields = new Set([
        ...(previous?.review.workflowFields ?? []),
        ...(current?.workflowFields ?? []),
        ...(copyReview?.workflowFields ?? []),
      ]);
    const retainedReviews = {
      ...explicitFieldReviews(previous?.review),
      ...explicitFieldReviews(current),
      ...explicitFieldReviews(copyReview),
    };
    for (const key of keys) if (key in fields) workflowFields.add(key);
    publishOperationalFields(s, collection, record, fields, actor.id, at, true);
    const publication = operationalReview(s, collection, record)!;
    const marked = Object.keys(publication.fields).filter((key) =>
      workflowFields.has(key),
    );
    if (marked.length) publication.workflowFields = marked;
    else delete publication.workflowFields;
    const explicit = Object.fromEntries(
      Object.keys(publication.fields)
        .filter((key) => !workflowFields.has(key) && retainedReviews[key])
        .map((key) => [key, retainedReviews[key]!]),
    );
    if (Object.keys(explicit).length) publication.fieldReviews = explicit;
    else delete publication.fieldReviews;
  }
}
const activitySummaries: Record<string, string> = {
  "followup.complete": "Completed a relationship follow-up",
  "followup.reschedule": "Rescheduled a relationship follow-up",
  "assignment.create": "Created a task",
  "assignment.update": "Updated a task",
  "assignment.move": "Moved or reordered a task",
  "assignment.submit": "Submitted a task for review",
  "assignment.review": "Recorded a task review decision",
  "assignment.comment": "Commented on a task",
  "time.create": "Recorded time",
  "time.update": "Corrected a time entry",
  "time.delete": "Deleted a time entry",
  "timer.start": "Started a timer",
  "timer.update": "Updated timer details",
  "timer.stop": "Stopped and saved a timer",
  "timer.discard": "Discarded a timer",
  "week.submit": "Submitted a time week",
  "week.approve": "Approved a time week",
  "week.return": "Returned a time week",
};
export function publishWorkflowActivity(
  s: StudioState,
  activity: StudioState["activities"][number],
): void {
  if (activity.audience === "finance") return;
  const text =
    activity.action === "activity.note"
      ? safeWorkflowText(activity.text)
        ? activity.text
        : undefined
      : activitySummaries[activity.action];
  if (text !== undefined)
    publishOperationalFields(
      s,
      "activities",
      activity,
      { text },
      activity.actorId,
      activity.createdAt,
      true,
    );
}
/** Remove stale classification; the original private content is always retained. */
export function invalidateOperationalReviews(s: StudioState): void {
  const records = new Map(
    operationalCollections.map((collection) => [
      collection,
      new Map(
        operationalRecords(s, collection).map((record) => [
          operationalId(collection, record),
          record,
        ]),
      ),
    ]),
  );
  s.operationalReviews = (s.operationalReviews ?? []).filter((review) => {
    const record = records.get(review.collection)?.get(review.recordId);
    return (
      record &&
      review.sourceHash === operationalSourceHash(review.collection, record)
    );
  });
  const valid = new Set(
    s.operationalReviews.map((review) =>
      workflowKey(review.collection, review.recordId),
    ),
  );
  for (const collection of ["projects", "opportunities", "sources"] as const)
    for (const record of operationalRecords(s, collection))
      if (
        record.operationalReviewedBy &&
        !valid.has(workflowKey(collection, operationalId(collection, record)))
      ) {
        for (const key of [
          "operationalReviewedBy",
          "operationalReviewedAt",
          "operationalReviewedHash",
          "operationalDescription",
          "operationalPurpose",
          "operationalDirection",
          "operationalBrief",
          "sharedDescription",
          "sharedNextAction",
          "operationalTitle",
          "operationalContent",
        ])
          delete record[key];
      }
}
/** Narratives and outbound URLs require review; ordinary project names identify permitted work. */
export function projectOperationalState(
  raw: StudioState,
  view: StudioState,
  actor?: Person,
  identity: "visible" | "published" = "visible",
): void {
  const reviews = new Map(
    (raw.operationalReviews ?? []).map((review) => [
      workflowKey(review.collection, review.recordId),
      review,
    ]),
  );
  const reviewed = (collection: OperationalCollection, record: RecordValue) => {
    const review = reviews.get(
      workflowKey(collection, operationalId(collection, record)),
    );
    return review?.sourceHash === operationalSourceHash(collection, record)
      ? review
      : undefined;
  };
  for (const collection of operationalCollections) {
    if (collection === "personalDetails") continue;
    const originals = new Map(
      operationalRecords(raw, collection).map((record) => [
        operationalId(collection, record),
        record,
      ]),
    );
    operationalRecords(view, collection).forEach((record, index) => {
      const original =
        originals.get(operationalId(collection, record)) ?? record;
      const fields =
        original.audience === "finance"
          ? {}
          : (reviewed(collection, original)?.fields ?? {});
      const value = (key: string, fallback = "") => fields[key] ?? fallback;
      for (const key of bindings[collection])
        if (
          ![
            "contacts",
            "links",
            "obligations",
            "emails",
            "affiliations",
          ].includes(key)
        )
          record[key] = value(key);
      if (collection === "contacts") {
        record.name = value("name", `Contact ${index + 1}`);
        record.emails = (original.emails ?? [])
          .map((_email: string, i: number) => value(`emails.${i}`))
          .filter(Boolean);
        record.notes = "";
        record.affiliations = (record.affiliations ?? []).map(
          (link: RecordValue) => ({
            ...link,
            title: value(`affiliations.${link.id}.title`),
            emails: (link.emails ?? [])
              .map((_email: string, i: number) =>
                value(`affiliations.${link.id}.emails.${i}`),
              )
              .filter(Boolean),
          }),
        );
      }
      if (collection === "taskComments")
        record.text = value("text", "Comment awaiting Partner review.");
      if (collection === "studio") record.name = value("name", "Studio");
      if (collection === "people") {
        record.name = personDisplayName(
          original as Person,
          value(
            "name",
            identity === "published"
              ? `Team member ${index + 1}`
              : original.name,
          ),
        );
        record.title = value("title", record.role);
        record.avatarUrl = personAvatarUrl(original as Person);
        record.initials = record.name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((word: string) => Array.from(word)[0])
          .join("")
          .toUpperCase();
      }
      if (collection === "organizations") {
        record.contactDetailsPrivate =
          !!original.contactName && !fields.contactName;
        record.name = value("name", `Client ${index + 1}`);
        record.contacts = (record.contacts ?? []).map(
          (contact: RecordValue, i: number) => ({
            name: value(`contacts.${i}.name`, `Contact ${i + 1}`),
            emails: (contact.emails ?? [])
              .map((_email: string, j: number) =>
                value(`contacts.${i}.emails.${j}`),
              )
              .filter(Boolean),
            role: value(`contacts.${i}.role`),
            notes: "",
          }),
        );
      }
      if (collection === "projects" && record.proposalPlan)
        record.proposalPlan = {
          ...record.proposalPlan,
          phases: record.proposalPlan.phases.map(
            (phase: RecordValue, i: number) => {
              const source = raw.deliverables.find(
                (d) => d.id === phase.deliverableId,
              );
              const title =
                source && view.deliverables.some((d) => d.id === source.id)
                  ? reviewed("deliverables", source)?.fields.title
                  : undefined;
              return {
                ...phase,
                name:
                  title && safeWorkflowText(title) ? title : `Phase ${i + 1}`,
              };
            },
          ),
        };
      if (collection === "projects") {
        delete record.completionHistory;
        record.name = value(
          "name",
          safeWorkflowText(original.name)
            ? original.name
            : `Project ${index + 1}`,
        );
        record.phase = value("phase", "Planning");
        record.links = (original.links ?? [])
          .filter(
            (link: RecordValue) =>
              ["Figma", "Website", "Folder", "Document", "Other"].includes(
                link.kind,
              ) &&
              safeOperationalUrl(link.url) &&
              fields[`links.${link.id}.url`] === link.url,
          )
          .map((link: RecordValue) => ({
            id: link.id,
            kind: link.kind,
            title: value(`links.${link.id}.title`, "Working file"),
            url: link.url,
          }));
      }
      if (collection === "opportunities") {
        delete record.sourceLinks;
        record.nextActionPrivate = !!original.nextAction && !fields.nextAction;
        record.name = value("name", `Opportunity ${index + 1}`);
        record.source = "";
      }
      if (collection === "deliverables") {
        record.title = value("title", `Delivery package ${index + 1}`);
        record.obligations = (record.obligations ?? []).map(
          (o: RecordValue) => ({
            ...o,
            label: value(`obligations.${o.id}.label`, "Completion requirement"),
            evidence: "",
          }),
        );
      }
      if (collection === "assignments")
        record.title = value(
          "title",
          identity === "published"
            ? actor?.id === original.reviewerId &&
              safeWorkflowText(original.title)
              ? original.title
              : `Task ${index + 1}`
            : actor &&
                (actor.id === original.reviewerId ||
                  actor.id === original.makerId) &&
                safeWorkflowText(original.title)
              ? original.title
              : `Task ${index + 1}`,
        );
      if (collection === "changes")
        record.title = value("title", `Scope change ${index + 1}`);
      if (collection === "events")
        record.title = value(
          "title",
          identity === "published"
            ? `Studio event ${index + 1}`
            : actor?.id === original.organizerId &&
                safeWorkflowText(original.title)
              ? original.title
              : `Studio event ${index + 1}`,
        );
      if (collection === "sources") {
        delete record.history;
        record.title = value("title", "Project context");
        record.url =
          fields.url === original.url && safeOperationalUrl(original.url)
            ? original.url
            : "";
        record.publishedUrl = record.url;
        record.author = value("author", "Studio");
        record.externalId = record.id;
      }
      if (
        collection === "reviews" &&
        actor?.id === original.reviewerId &&
        !reviews.has(workflowKey("reviews", original.id))
      ) {
        if (!record.note && safeWorkflowText(original.note))
          record.note = original.note;
        if (!record.artifactUrl && safeOperationalUrl(original.artifactUrl))
          record.artifactUrl = original.artifactUrl;
      }
      if (collection === "reviews" && !safeOperationalUrl(record.artifactUrl))
        record.artifactUrl = "";
      if (collection === "activities") {
        record.text = value(
          "text",
          activitySummaries[original.action] ?? "Studio activity recorded",
        );
        record.action = "activity.note";
      }
    });
  }
  for (const person of view.people) {
    const original = raw.people.find((p) => p.id === person.id);
    if (
      !original?.personalDetails ||
      !actor ||
      !canAccessPersonalDetails(actor, person.id)
    ) {
      delete person.personalDetails;
      continue;
    }
    const record = { id: person.id, ...original.personalDetails },
      fields = reviewed("personalDetails", record)?.fields ?? {};
    // Typed preferences cannot contain arbitrary narratives. All contact text and
    // links stay private until an explicit, content-bound Partner review.
    person.personalDetails = Object.fromEntries(
      personalDetailFields.flatMap((key) =>
        ["timezone", "tshirtSize", "preferredContactMethod"].includes(key) &&
        original.personalDetails?.[key] !== undefined
          ? [[key, original.personalDetails[key]]]
          : fields[key] !== undefined
            ? [[key, fields[key]]]
            : [],
      ),
    );
  }
}
export function operationalPerson(
  s: StudioState,
  person: StudioState["people"][number],
) {
  const fields = operationalReview(s, "people", person)?.fields ?? {};
  return {
    name: personDisplayName(
      person,
      fields.name ??
        `Team member ${s.people.findIndex((p) => p.id === person.id) + 1}`,
    ),
    title: fields.title ?? person.role,
  };
}
