import { projectTimeOff } from "./time-off.js";
import { projectOfficeHours } from "./office-hours.js";
import {
  projectMixtapeContributor,
  projectMixtapeRelease,
  projectMixtapeSettings,
} from "./mixtape-projection.js";
import { canAccessFinance } from "./permissions.js";
import { safeWorkUrl } from "./work-links.js";
import type { StudioState } from "./types.js";

const pick = (value: unknown, keys: string[]) =>
  Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(value as object, key))
      .map((key) => [key, (value as Record<string, unknown>)[key]]),
  );
const publicAttribution = (value: unknown) =>
  value
    ? {
        ...pick(value, [
          "basis",
          "actorId",
          "recordedAt",
          "projectId",
          "assignmentId",
          "deliverableId",
          "projectReference",
          "taskReference",
          "deliverableReference",
        ]),
        coverageIds: [],
        servicePeriodIds: [],
      }
    : undefined;
/** A closed DTO, never a passthrough clone. Private extensions stay private. */
export function operationalState(s: StudioState): StudioState {
  return {
    ...pick(s, ["schemaVersion", "revision", "currentPersonId", "demo"]),
    crmDirectoryAliases: (s.crmDirectoryAliases ?? []).map((alias) =>
      pick(alias, ["kind", "canonicalId", "duplicateId"]),
    ),
    contractorOnboarding: (s.contractorOnboarding ?? []).map((item) =>
      pick(item, [
        "personId",
        "guideVersion",
        "startedAt",
        "completedAt",
        "dismissedAt",
        "completedLessonIds",
        "updatedAt",
      ]),
    ),
    contractorMilestones: (s.contractorMilestones ?? []).map((item) =>
      pick(item, ["personId", "firstTimeLogged", "firstWeekSubmitted"]),
    ),
    ...(s.contractorSupportContact
      ? {
          contractorSupportContact: pick(s.contractorSupportContact, [
            "personId",
            "name",
            "email",
            "needsReassignment",
          ]),
        }
      : {}),
    contractorAccessFollowUps: (s.contractorAccessFollowUps ?? []).map((item) =>
      pick(item, [
        "id",
        "personId",
        "projectId",
        "taskIds",
        "createdAt",
        "createdBy",
      ]),
    ),
    followUpCompletions: (s.followUpCompletions ?? []).map((item) =>
      pick(item, [
        "id",
        "targetType",
        "targetId",
        "ownerId",
        "scheduledOn",
        "action",
        "outcome",
        "completedAt",
        "completedBy",
      ]),
    ),
    interactions: (s.interactions ?? []).map((i) =>
      pick(i, [
        "id",
        "kind",
        "occurredOn",
        "organizationId",
        "contactIds",
        "opportunityId",
        "projectId",
        "summary",
        "authorId",
        "audience",
        "revision",
      ]),
    ),
    ...(s.relationshipSettings
      ? {
          relationshipSettings: pick(s.relationshipSettings, [
            "revision",
            "highDays",
            "mediumDays",
            "coldDays",
          ]),
        }
      : {}),
    studio: pick(s.studio, ["id", "name", "timezone", "currency", "today"]),
    people: s.people.map((p) => ({
      ...pick(p, [
        "id",
        "name",
        "initials",
        "title",
        "avatarUrl",
        "email",
        "personalDetails",
        "active",
        "revision",
        "role",
        "financeAccess",
        "type",
        "relationship",
        "color",
        "weeklyCapacity",
        "projectIds",
      ]),
      financeAccess: canAccessFinance(p),
    })),
    contacts: (s.contacts ?? []).map((contact) => ({
      ...pick(contact, [
        "id",
        "name",
        "emails",
        "phoneNumber",
        "revision",
        "relationshipNotes",
        "relationshipTypes",
        "relationshipStatus",
        "relationshipOwnerId",
        "nextFollowUpOn",
        "nextFollowUp",
        "priority",
      ]),
      notes: "",
      affiliations: contact.affiliations.map((link) =>
        pick(link, [
          "id",
          "organizationId",
          "title",
          "emails",
          "status",
          "startedOn",
          "endedOn",
        ]),
      ),
    })),
    organizations: s.organizations.map((o) => ({
      ...pick(o, [
        "id",
        "code",
        "contactDetailsPrivate",
        "name",
        "industry",
        "contactName",
        "email",
        "phoneNumber",
        "primaryContactId",
        "relationshipTypes",
        "relationshipStatus",
        "relationshipOwnerId",
        "nextFollowUpOn",
        "nextFollowUp",
        "relationshipNotes",
        "color",
        "revision",
        "priority",
        "category",
      ]),
      contacts: (o.contacts ?? []).map((c) => ({
        ...pick(c, ["name", "emails", "role"]),
        notes: "",
      })),
    })),
    opportunities: s.opportunities.map((o) =>
      pick(o, [
        "id",
        "nextActionPrivate",
        "name",
        "organizationId",
        "contactId",
        "referrerContactId",
        "ownerId",
        "stage",
        "lifecycle",
        "stageEnteredOn",
        "boardOrder",
        "closeReason",
        "closeNote",
        "confirmedContracted",
        "currency",
        "nextAction",
        "nextActionDate",
        "description",
        "revision",
        "convertedProjectId",
        "source",
        "priority",
        "category",
      ]),
    ),
    projects: s.projects.map((p) => ({
      ...pick(p, [
        "id",
        "reference",
        "name",
        "clientId",
        "billableByDefault",
        "description",
        "purpose",
        "direction",
        "phase",
        "activePhaseId",
        "status",
        "removedAt",
        "statusBeforeRemoval",
        "health",
        "color",
        "commercialOwnerId",
        "creativeOwnerId",
        "deliveryOwnerId",
        "memberIds",
        "startDate",
        "agreedDate",
        "forecastDate",
        "currency",
        "brief",
        "revision",
        "opportunityId",
      ]),
      ...(p.proposalPlan
        ? {
            proposalPlan: {
              ...pick(p.proposalPlan, [
                "proposalId",
                "proposalRevision",
                "scopeHash",
              ]),
              selection: pick(p.proposalPlan.selection, ["kind", "id"]),
              phases: p.proposalPlan.phases.map((phase) =>
                pick(phase, [
                  "sourcePhaseId",
                  "name",
                  "deliverableId",
                  "weeks",
                  "offsetWeeks",
                  "revisions",
                ]),
              ),
            },
          }
        : {}),
      links: p.links
        .filter(
          (l) =>
            ["Figma", "Website", "Folder", "Document", "Other"].includes(
              l.kind,
            ) && safeWorkUrl(l.url),
        )
        .map((l) => pick(l, ["id", "title", "url", "kind"])),
    })),
    deliverables: s.deliverables.map((d) => ({
      ...pick(d, [
        "id",
        "reference",
        "projectId",
        "title",
        "description",
        "status",
        "dueDate",
        "revision",
      ]),
      obligations: d.obligations.map((o) =>
        pick(o, ["id", "label", "satisfied", "evidence"]),
      ),
    })),
    assignments: s.assignments.map((a) => ({
      ...pick(a, [
        "id",
        "reference",
        "boardOrder",
        "projectId",
        "deliverableId",
        "title",
        "description",
        "makerId",
        "reviewerId",
        "status",
        "dueDate",
        "reviewDate",
        "estimatedHours",
        "remainingHours",
        "remainingUpdatedAt",
        "blocker",
        "version",
        "revision",
        "abandoned",
      ]),
      comments: (a.comments ?? []).map((c) => ({
        ...pick(c, ["id", "authorId", "text", "createdAt"]),
        ...(c.reactions?.length
          ? {
              reactions: c.reactions.map((reaction) =>
                pick(reaction, ["emoji", "personIds"]),
              ),
            }
          : {}),
        ...(c.attachments?.length
          ? {
              attachments: c.attachments.map((item) =>
                pick(item, ["id", "name", "type", "size", "shared"]),
              ),
            }
          : {}),
        ...(c.mentions?.length
          ? {
              mentions: c.mentions.filter((m) =>
                s.people.some(
                  (p) =>
                    p.id === m.personId &&
                    c.text.slice(m.start, m.end) === "@" + p.name,
                ),
              ),
            }
          : {}),
      })),
      commentReads: a.commentReads ?? {},
    })),
    reviews: s.reviews.map((r) =>
      pick(r, [
        "id",
        "assignmentId",
        "projectId",
        "reviewerId",
        "submittedBy",
        "version",
        "artifactUrl",
        "note",
        "status",
        "decisionNote",
        "submittedAt",
        "decidedAt",
      ]),
    ),
    sources: s.sources.map((r) => ({
      ...pick(r, [
        "id",
        "organizationId",
        "projectId",
        "title",
        "kind",
        "provider",
        "externalId",
        "content",
        "author",
        "occurredAt",
        "capturedAt",
        "audience",
        "version",
        "availability",
      ]),
      url: r.publishedUrl === r.url && safeWorkUrl(r.url) ? r.url : "",
      publishedUrl: r.publishedUrl === r.url && safeWorkUrl(r.url) ? r.url : "",
    })),
    timeFavorites: s.timeFavorites,
    timeReminders: s.timeReminders,
    ...(s.togglMappings ? { togglMappings: s.togglMappings } : {}),
    timeEntries: s.timeEntries.map((t) => ({
      attribution: publicAttribution(t.attribution),
      ...pick(t, [
        "id",
        "personId",
        "projectId",
        "assignmentId",
        "phase",
        "deliverableId",
        "date",
        "hours",
        "note",
        "billable",
        "source",
        "revision",
        "intervalStart",
        "intervalEnd",
        "intervalTimezone",
        "readOnlyHistory",
        "tags",
        "splitGroupId",
        "editHistory",
        "sourceTimerId",
        "originalInterval",
        "durationBasis",
        "intervalCorrections",
        "legacyDurationCorrectionDetected",
      ]),
      ...(t.displaySnapshot
        ? {
            displaySnapshot: pick(t.displaySnapshot, [
              "projectName",
              "taskTitle",
              "capturedAt",
            ]),
          }
        : {}),
      ...(t.external
        ? { external: pick(t.external, ["provider", "id", "version"]) }
        : {}),
    })),
    timers: s.timers.map((t) => ({
      ...pick(t, [
        "id",
        "personId",
        "projectId",
        "assignmentId",
        "phase",
        "deliverableId",
        "note",
        "billable",
        "startedAt",
        "timezone",
        "readOnlyHistory",
        "tags",
        "editHistory",
      ]),
      ...(t.displaySnapshot
        ? {
            displaySnapshot: pick(t.displaySnapshot, [
              "projectName",
              "taskTitle",
              "capturedAt",
            ]),
          }
        : {}),
      attribution: publicAttribution(t.attribution),
    })),
    pendingTimeIntervals: (s.pendingTimeIntervals ?? []).map((p) => ({
      ...pick(p, [
        "id",
        "stoppedAt",
        "requestedEventAt",
        "capturedAt",
        "capturedBy",
        "portions",
        "reason",
        "reasonCode",
        "reviewedTimezone",
        "status",
        "entryIds",
        "resolvedBy",
        "resolvedAt",
      ]),
      ...(p.timer.personId === s.currentPersonId && p.reviewedSegments
        ? {
            reviewedSegments: p.reviewedSegments.map((segment) =>
              pick(segment, [
                "start",
                "end",
                "projectId",
                "assignmentId",
                "note",
                "billable",
              ]),
            ),
          }
        : {}),
      ...(p.timer.personId === s.currentPersonId && p.originalTimer
        ? {
            originalTimer: {
              ...pick(p.originalTimer, [
                "id",
                "personId",
                "projectId",
                "assignmentId",
                "phase",
                "deliverableId",
                "note",
                "billable",
                "startedAt",
                "timezone",
              ]),
              attribution: publicAttribution(p.originalTimer.attribution),
            },
          }
        : {}),
      ...(p.capture
        ? {
            capture: {
              ...pick(p.capture, [
                "kind",
                "actorId",
                "observedAt",
                "cutoffKnown",
              ]),
              ...(p.status === "needs-correction"
                ? {
                    issue:
                      "An internal reviewer must confirm this captured interval.",
                  }
                : {}),
            },
          }
        : {}),
      timer: {
        ...pick(p.timer, [
          "id",
          "personId",
          "projectId",
          "assignmentId",
          "phase",
          "deliverableId",
          "billable",
          "startedAt",
          "timezone",
          "readOnlyHistory",
          "tags",
          "editHistory",
        ]),
        ...(p.timer.displaySnapshot
          ? {
              displaySnapshot: pick(p.timer.displaySnapshot, [
                "projectName",
                "taskTitle",
                "capturedAt",
              ]),
            }
          : {}),
        note:
          p.timer.personId === s.currentPersonId
            ? p.timer.note || "Captured work"
            : "Captured work",
        attribution: publicAttribution(p.timer.attribution),
      },
    })),
    weekReviews: s.weekReviews.map((w) => ({
      ...pick(w, [
        "id",
        "personId",
        "weekStart",
        "status",
        "reason",
        "updatedAt",
        "reviewerId",
      ]),
      ...(w.administrativeFinalization
        ? {
            administrativeFinalization: {
              ...pick(w.administrativeFinalization, ["actorId", "recordedAt"]),
              reason: "Finalized by an internal reviewer",
            },
          }
        : {}),
    })),
    changes: s.changes.map((c) =>
      pick(c, [
        "id",
        "projectId",
        "title",
        "description",
        "classification",
        "hours",
        "requestedDate",
        "status",
        "sourceId",
        "evidence",
        "createdBy",
        "approvedBy",
        "createdAt",
      ]),
    ),
    timeOff: s.people.find((p) => p.id === s.currentPersonId)
      ? projectTimeOff(
          s.timeOff,
          s.people.find((p) => p.id === s.currentPersonId)!,
        )
      : [],
    officeHours: projectOfficeHours(s.officeHours),
    mixtapeContributors: (s.mixtapeContributors ?? []).map(
      projectMixtapeContributor,
    ),
    mixtapeReleases: (s.mixtapeReleases ?? []).map(projectMixtapeRelease),
    ...(s.mixtapeSettings
      ? { mixtapeSettings: projectMixtapeSettings(s.mixtapeSettings) }
      : {}),
    governmentBids: [],
    proposals: [],
    offers: [],
    invoices: [],
    invoicePayments: [],
    events: s.events.map((e) =>
      pick(e, [
        "id",
        "title",
        "projectId",
        "start",
        "end",
        "attendeeIds",
        "organizerId",
        "location",
        "notes",
        "status",
        "allDay",
      ]),
    ),
    activities: s.activities.map((a) =>
      pick(a, [
        "id",
        "projectId",
        "actorId",
        "action",
        "text",
        "createdAt",
        "audience",
      ]),
    ),
  } as unknown as StudioState;
}
