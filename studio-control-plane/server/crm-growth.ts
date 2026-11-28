import { createHash, randomUUID } from "node:crypto";
import type { Opportunity, Person, StudioState } from "../shared/types.js";
import { canAccessFinance } from "../shared/permissions.js";
import {
  emptyCrmGrowth,
  growthInsights,
  qualificationReadiness,
  type CrmGrowthState,
  type GrowthEvidenceFact,
  type GrowthInsight,
  type GrowthOpportunityEvent,
  type GrowthPlaybook,
  type GrowthRecommendation,
  type GrowthRecord,
  type GrowthSourceRef,
  type GrowthTargetType,
} from "../shared/crm-growth.js";
import { crmGrowthStateSchema, growthSchemas } from "./crm-growth-schemas.js";
import {
  decideRecommendation,
  playbookTransition,
  refreshRecommendation,
} from "../shared/crm-state.js";

type Fail = (message: string, status?: number) => never;
type Payload = Record<string, unknown>;
const collections = [
  "qualificationPlans",
  "proofLinks",
  "decisionFeedback",
  "wrapups",
  "expansionLinks",
  "evidenceFacts",
  "savedViews",
  "recommendations",
  "playbooks",
] as const;
type Collection = (typeof collections)[number];
const actionCollections: Record<string, Collection> = {
  "crm.growth.qualification.save": "qualificationPlans",
  "crm.growth.proof.save": "proofLinks",
  "crm.growth.feedback.save": "decisionFeedback",
  "crm.growth.wrapup.save": "wrapups",
  "crm.growth.expansion.save": "expansionLinks",
  "crm.growth.evidence.save": "evidenceFacts",
  "crm.growth.view.save": "savedViews",
  "crm.growth.view.remove": "savedViews",
  "crm.growth.recommendation.decide": "recommendations",
  "crm.growth.playbook.save": "playbooks",
};
const dateOf = (at: Date | string) =>
  (typeof at === "string" ? new Date(at) : at).toISOString();
const dateInStudio = (state: StudioState, at: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: state.studio.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
function exists(
  state: StudioState,
  type: GrowthTargetType,
  targetId: string,
): boolean {
  return (
    type === "organization"
      ? state.organizations
      : type === "contact"
        ? (state.contacts ?? [])
        : type === "opportunity"
          ? state.opportunities
          : state.projects
  ).some((row) => row.id === targetId);
}
function requireTarget(
  state: StudioState,
  type: GrowthTargetType,
  targetId: string,
  fail: Fail,
) {
  if (!exists(state, type, targetId))
    fail(`Growth ${type} reference was not found`, 404);
}
function findExisting(
  growth: CrmGrowthState,
  action: string,
  input: Payload,
): GrowthRecord | undefined {
  const collection = actionCollections[action];
  if (!collection) return undefined;
  if (input.id)
    return (growth[collection] as GrowthRecord[]).find(
      (row) => row.id === input.id,
    );
  if (action === "crm.growth.qualification.save")
    return growth.qualificationPlans.find(
      (row) => row.opportunityId === input.opportunityId,
    );
  if (action === "crm.growth.wrapup.save")
    return growth.wrapups.find((row) => row.projectId === input.projectId);
  if (action === "crm.growth.expansion.save")
    return growth.expansionLinks.find(
      (row) => row.opportunityId === input.opportunityId,
    );
  return undefined;
}

/** Retry authorization checks current authority and the original targets, without replaying revisions or lifecycle changes. */
export function authorizeGrowthAction(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Payload,
  fail: Fail,
): boolean {
  if (!action.startsWith("crm.growth.")) return false;
  if (!canAccessFinance(actor))
    fail(
      "An active internal Partner with finance access is required for commercial growth records",
      403,
    );
  const schema = growthSchemas[action as keyof typeof growthSchemas];
  if (!schema) fail("Unknown CRM growth action", 400);
  const parsed = schema.safeParse(payload);
  if (!parsed.success)
    fail(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  const input = parsed.data as Payload,
    growth = state.crmGrowth ?? emptyCrmGrowth();
  const existing = findExisting(growth, action, input);
  // Removing a personal view is safely retryable after the target has already disappeared.
  if (input.id && !existing && action !== "crm.growth.view.remove")
    fail("Growth record not found", 404);
  if (
    existing &&
    action.startsWith("crm.growth.view.") &&
    growth.savedViews.find((view) => view.id === existing.id)?.ownerId !==
      actor.id
  )
    fail("Only the owner can change this saved review", 403);
  if (typeof input.opportunityId === "string")
    requireTarget(state, "opportunity", input.opportunityId, fail);
  if (typeof input.projectId === "string")
    requireTarget(state, "project", input.projectId, fail);
  if (typeof input.targetId === "string")
    requireTarget(
      state,
      input.targetType as GrowthTargetType,
      input.targetId,
      fail,
    );
  if (typeof input.referrerContactId === "string")
    requireTarget(state, "contact", input.referrerContactId, fail);
  if (typeof input.introductionContactId === "string")
    requireTarget(state, "contact", input.introductionContactId, fail);
  if (
    typeof input.offerId === "string" &&
    !state.offers.some(
      (offer) =>
        offer.id === input.offerId &&
        (!input.opportunityId || offer.opportunityId === input.opportunityId),
    )
  )
    fail("Offer reference was not found for this opportunity", 404);
  return true;
}

function evidenceBelongs(
  state: StudioState,
  fact: GrowthEvidenceFact,
  type: GrowthTargetType,
  targetId: string,
): boolean {
  if (fact.targetType === type && fact.targetId === targetId) return true;
  const organizationId =
    type === "opportunity"
      ? state.opportunities.find((row) => row.id === targetId)?.organizationId
      : type === "project"
        ? state.projects.find((row) => row.id === targetId)?.clientId
        : type === "organization"
          ? targetId
          : undefined;
  if (
    organizationId &&
    fact.targetType === "organization" &&
    fact.targetId === organizationId
  )
    return true;
  if (organizationId && fact.targetType === "contact")
    return !!state.contacts
      ?.find((row) => row.id === fact.targetId)
      ?.affiliations.some((link) => link.organizationId === organizationId);
  return false;
}
function validateEvidenceLinks(
  state: StudioState,
  evidenceIds: string[],
  type: GrowthTargetType,
  targetId: string,
  fail: Fail,
  confirmed = false,
) {
  for (const id of evidenceIds) {
    const fact = state.crmGrowth?.evidenceFacts.find((row) => row.id === id);
    if (!fact) fail("Growth evidence reference was not found");
    if (!evidenceBelongs(state, fact, type, targetId))
      fail("Evidence must belong to this record or its relationship");
  }
  if (
    confirmed &&
    !evidenceIds.some((id) =>
      state.crmGrowth?.evidenceFacts.some(
        (fact) => fact.id === id && fact.status === "Client confirmed",
      ),
    )
  )
    fail("Client-confirmed fields require client-confirmed evidence");
}
function confirmedEvidence(state: StudioState, ids: string[]) {
  return ids.some((id) =>
    state.crmGrowth?.evidenceFacts.some(
      (fact) =>
        fact.id === id && !["Assumption", "Disputed"].includes(fact.status),
    ),
  );
}
function requireDatedEvidence(
  state: StudioState,
  ids: string[],
  kind: "created" | "qualified" | "decision",
  day: string,
  fail: Fail,
) {
  const label = `${kind} date`;
  if (
    !ids.some((id) =>
      state.crmGrowth?.evidenceFacts.some(
        (fact) =>
          fact.id === id &&
          fact.field.trim().toLowerCase() === label &&
          !["Assumption", "Disputed"].includes(fact.status) &&
          fact.value.includes(day),
      ),
    )
  )
    fail(
      `Historical ${kind} dates need evidence labeled "${label}" containing ${day}`,
    );
}
function sourceMatchesTarget(
  state: StudioState,
  fact: GrowthEvidenceFact,
): boolean {
  const organizationId =
    fact.targetType === "organization"
      ? fact.targetId
      : fact.targetType === "opportunity"
        ? state.opportunities.find((row) => row.id === fact.targetId)
            ?.organizationId
        : fact.targetType === "project"
          ? state.projects.find((row) => row.id === fact.targetId)?.clientId
          : undefined;
  if (fact.sourceType === "Interaction") {
    const interaction = state.interactions?.find(
      (row) => row.id === fact.sourceId,
    );
    return (
      !!interaction &&
      (fact.targetType === "contact"
        ? interaction.contactIds.includes(fact.targetId)
        : fact.targetType === "opportunity"
          ? interaction.opportunityId === fact.targetId ||
            (!!organizationId && interaction.organizationId === organizationId)
          : fact.targetType === "project"
            ? interaction.projectId === fact.targetId ||
              (!!organizationId &&
                interaction.organizationId === organizationId)
            : interaction.organizationId === fact.targetId)
    );
  }
  if (fact.sourceType === "Source") {
    const source = state.sources.find((row) => row.id === fact.sourceId);
    if (!source) return false;
    if (fact.targetType === "contact") {
      const organizations =
        state.contacts
          ?.find((row) => row.id === fact.targetId)
          ?.affiliations.map((link) => link.organizationId) ?? [];
      return (
        (!!source.organizationId &&
          organizations.includes(source.organizationId)) ||
        (!!source.projectId &&
          state.projects.some(
            (project) =>
              project.id === source.projectId &&
              organizations.includes(project.clientId),
          ))
      );
    }
    return (
      (fact.targetType === "project" && source.projectId === fact.targetId) ||
      (!!organizationId &&
        (source.organizationId === organizationId ||
          state.projects.some(
            (project) =>
              project.id === source.projectId &&
              project.clientId === organizationId,
          )))
    );
  }
  return true;
}
function validateSourceRef(
  state: StudioState,
  ref: GrowthSourceRef,
  fail: Fail,
) {
  const rows =
    ref.type === "Opportunity"
      ? state.opportunities
      : ref.type === "Project"
        ? state.projects
        : ref.type === "Interaction"
          ? (state.interactions ?? [])
          : ref.type === "Contact"
            ? (state.contacts ?? [])
            : ref.type === "Organization"
              ? state.organizations
              : ref.type === "Wrap-up"
                ? (state.crmGrowth?.wrapups ?? [])
                : (state.crmGrowth?.evidenceFacts ?? []);
  if (!rows.some((row) => row.id === ref.id))
    fail(`Missing growth ${ref.type.toLowerCase()} source`);
}

/** Stored-state recovery is strict and checks every reference; this function does not migrate or invent history. */
export function validateCrmGrowthState(
  state: StudioState,
  fail: Fail = (message) => {
    throw new Error(message);
  },
): void {
  if (!state.crmGrowth) return;
  const parsed = crmGrowthStateSchema.safeParse(state.crmGrowth);
  if (!parsed.success)
    fail(
      `Invalid CRM growth records: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`,
    );
  const growth = state.crmGrowth;
  for (const key of [...collections, "opportunityEvents"] as const) {
    const rows = growth[key];
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
      fail(`Duplicate CRM growth ${key} id`);
    for (const row of rows) {
      if (!state.people.some((person) => person.id === row.recordedBy))
        fail("Growth recording person was not found");
      if (
        "createdAt" in row &&
        Date.parse(row.createdAt) > Date.parse(row.updatedAt)
      )
        fail("Growth update time cannot precede its creation");
    }
  }
  for (const [rows, key] of [
    [growth.qualificationPlans, "opportunityId"],
    [growth.wrapups, "projectId"],
    [growth.expansionLinks, "opportunityId"],
  ] as const) {
    const values = rows.map(
      (row) => (row as unknown as Record<string, unknown>)[key],
    );
    if (new Set(values).size !== values.length)
      fail(`Duplicate CRM growth ${key} record`);
  }
  if (
    new Set(growth.recommendations.map((row) => row.key)).size !==
    growth.recommendations.length
  )
    fail("Duplicate CRM growth recommendation reason");
  for (const fact of growth.evidenceFacts) {
    requireTarget(state, fact.targetType, fact.targetId, fail);
    if (Date.parse(fact.observedAt) > Date.parse(fact.updatedAt))
      fail("Evidence cannot be observed in the future");
    if (
      ["Source", "Interaction"].includes(fact.sourceType) &&
      (!fact.sourceId || !sourceMatchesTarget(state, fact))
    )
      fail(
        "Evidence source must refer to a related existing source or interaction",
      );
    if (["URL", "Manual"].includes(fact.sourceType) && fact.sourceId)
      fail("URL and manual evidence cannot contain a source record reference");
    if (fact.sourceType === "URL" && !fact.url)
      fail("URL evidence requires an HTTPS source link");
    if (fact.sourceType === "Manual" && fact.url)
      fail("Choose URL evidence for a linked source");
  }
  for (const plan of growth.qualificationPlans) {
    requireTarget(state, "opportunity", plan.opportunityId, fail);
    validateEvidenceLinks(
      state,
      plan.evidenceIds,
      "opportunity",
      plan.opportunityId,
      fail,
      plan.budgetConfirmed || !!plan.confirmedFields.length,
    );
    if (
      plan.budgetMinCents !== null &&
      plan.budgetMaxCents !== null &&
      plan.budgetMinCents > plan.budgetMaxCents
    )
      fail("Budget minimum cannot exceed its maximum");
    if (
      plan.budgetConfirmed &&
      (plan.budgetMinCents === null || plan.budgetMaxCents === null)
    )
      fail("A confirmed budget needs both range bounds");
    for (const field of plan.confirmedFields)
      if (!plan[field]?.trim())
        fail("An unknown qualification field cannot be marked confirmed");
    if (plan.disposition === "Nurture" && !plan.nurtureTrigger.trim())
      fail("Nurture needs a stated trigger");
    if (
      plan.qualifiedOn &&
      (!["Pursue", "Paid discovery"].includes(plan.disposition) ||
        !confirmedEvidence(state, plan.evidenceIds))
    )
      fail(
        "A qualified date requires a pursue/discovery decision with recorded evidence",
      );
    if (
      plan.qualifiedOn &&
      plan.qualifiedOn > dateInStudio(state, plan.updatedAt)
    )
      fail("Qualification cannot be dated in the future");
    if (
      plan.qualifiedOn &&
      plan.qualifiedOn < dateInStudio(state, plan.createdAt)
    )
      requireDatedEvidence(
        state,
        plan.evidenceIds,
        "qualified",
        plan.qualifiedOn,
        fail,
      );
    if (
      new Set(
        plan.stakeholders.map((person) => `${person.contactId}:${person.role}`),
      ).size !== plan.stakeholders.length
    )
      fail("Duplicate stakeholder role");
    for (const stakeholder of plan.stakeholders) {
      requireTarget(state, "contact", stakeholder.contactId, fail);
      validateEvidenceLinks(
        state,
        stakeholder.evidenceIds,
        "opportunity",
        plan.opportunityId,
        fail,
        stakeholder.confirmed,
      );
    }
  }
  for (const record of [...growth.proofLinks, ...growth.decisionFeedback]) {
    requireTarget(state, "opportunity", record.opportunityId, fail);
    validateEvidenceLinks(
      state,
      record.evidenceIds,
      "opportunity",
      record.opportunityId,
      fail,
    );
    if (!!record.offerId !== !!record.offerVersion)
      fail("Offer references require the exact offer id and version");
    if (
      record.offerId &&
      !state.offers.some(
        (offer) =>
          offer.id === record.offerId &&
          offer.version === record.offerVersion &&
          offer.opportunityId === record.opportunityId,
      )
    )
      fail("The exact opportunity offer version was not found");
    if (
      "sharing" in record &&
      record.sharing === "Approved for client" &&
      !confirmedEvidence(state, record.evidenceIds)
    )
      fail("Client-approved proof requires recorded approval evidence");
    if (record.kind === "Proposal" && !record.offerId)
      fail("Proposal links require the exact offer version");
    if (
      "occurredOn" in record &&
      record.occurredOn > dateInStudio(state, record.updatedAt)
    )
      fail("Decision feedback cannot be dated in the future");
  }
  for (const wrapup of growth.wrapups) {
    requireTarget(state, "project", wrapup.projectId, fail);
    validateEvidenceLinks(
      state,
      wrapup.evidenceIds,
      "project",
      wrapup.projectId,
      fail,
    );
    if (
      wrapup.proofPermission === "Approved" &&
      !confirmedEvidence(state, wrapup.evidenceIds)
    )
      fail(
        "Permission to use client proof requires recorded approval evidence",
      );
    if (wrapup.nextMilestoneOn && !wrapup.nextMilestone.trim())
      fail("A dated milestone requires a description");
    if (wrapup.introductionContactId)
      requireTarget(state, "contact", wrapup.introductionContactId, fail);
    if (wrapup.introductionStatus !== "None" && !wrapup.introductionContactId)
      fail("An introduction needs its actual contact");
    if (
      ["Agreed", "Completed"].includes(wrapup.introductionStatus) &&
      !confirmedEvidence(state, wrapup.evidenceIds)
    )
      fail("Agreed or completed introductions require recorded evidence");
  }
  for (const link of growth.expansionLinks) {
    requireTarget(state, "opportunity", link.opportunityId, fail);
    requireTarget(state, "project", link.projectId, fail);
    if (link.referrerContactId)
      requireTarget(state, "contact", link.referrerContactId, fail);
    if (
      state.projects.some(
        (project) =>
          project.id === link.projectId &&
          project.opportunityId === link.opportunityId,
      )
    )
      fail("An opportunity cannot expand its own originating project");
    validateEvidenceLinks(
      state,
      link.evidenceIds,
      "opportunity",
      link.opportunityId,
      fail,
    );
  }
  for (const view of growth.savedViews) {
    if (!state.people.some((person) => person.id === view.ownerId))
      fail("Saved review owner was not found");
    if (
      view.filters.ownerId &&
      !state.people.some((person) => person.id === view.filters.ownerId)
    )
      fail("Saved review filter owner was not found");
    if (view.filters.organizationId)
      requireTarget(state, "organization", view.filters.organizationId, fail);
  }
  for (const event of growth.opportunityEvents) {
    requireTarget(state, "opportunity", event.opportunityId, fail);
    validateEvidenceLinks(
      state,
      event.evidenceIds,
      "opportunity",
      event.opportunityId,
      fail,
    );
    if (Date.parse(event.occurredAt) > Date.parse(event.recordedAt))
      fail("Opportunity history cannot be dated in the future");
    if (
      event.occurredOn &&
      event.occurredOn > dateInStudio(state, event.recordedAt)
    )
      fail("Opportunity history cannot be dated in a future studio day");
    // A source may later be disputed. Preserve its history; cohort selectors exclude unsupported evidence.
    if (event.provenance === "Recorded evidence" && !event.evidenceIds.length)
      fail("Historical dates require recorded evidence references");
    if (
      event.kind === "decision" &&
      !["Won", "Lost", "Abandoned", "Declined", "Historical"].includes(
        event.lifecycle,
      )
    )
      fail("Decision history requires a closed outcome");
  }
  for (const record of growth.recommendations) {
    requireTarget(state, record.targetType, record.targetId, fail);
    record.sources.forEach((ref) => validateSourceRef(state, ref, fail));
    if (
      record.playbookId &&
      !growth.playbooks.some((playbook) => playbook.id === record.playbookId)
    )
      fail("Recommendation playbook was not found");
    if (
      (record.status === "Snoozed" && !record.snoozedUntil) ||
      (record.status !== "Snoozed" && record.snoozedUntil !== null)
    )
      fail("Only snoozed recommendations require a snooze date");
  }
  for (const playbook of growth.playbooks) {
    requireTarget(state, playbook.targetType, playbook.targetId, fail);
    if (
      playbook.kind !== "Relationship review" &&
      playbook.targetType !== "opportunity"
    )
      fail("Discovery and meeting playbooks require an opportunity");
    if (
      playbook.kind === "Relationship review" &&
      playbook.targetType === "opportunity"
    )
      fail("Relationship review requires a company, contact, or project");
    if (
      (playbook.status === "Cancelled" && playbook.enabled) ||
      (playbook.status === "Scheduled" && !playbook.enabled)
    )
      fail("Playbook status must match its scheduling preference");
    for (const id of playbook.resultIds)
      if (
        !growth.recommendations.some(
          (record) => record.id === id && record.playbookId === playbook.id,
        )
      )
        fail("Playbook result was not found");
  }
}

function defaults(
  state: StudioState,
  actor: Person,
  action: string,
  input: Payload,
): Payload {
  if (action === "crm.growth.qualification.save")
    return {
      problem: "",
      stakes: "",
      service: "",
      whyNow: "",
      desiredOutcome: "",
      budgetMinCents: null,
      budgetMaxCents: null,
      currency:
        state.opportunities.find((row) => row.id === input.opportunityId)
          ?.currency ?? state.studio.currency,
      budgetConfirmed: false,
      decisionProcess: "",
      decisionDate: null,
      nextConversationOn: null,
      nextConversation: "",
      disposition: "Undecided",
      nurtureTrigger: "",
      qualifiedOn: null,
      sourceCategory: "Unknown",
      confirmedFields: [],
      stakeholders: [],
      evidenceIds: [],
    };
  if (action === "crm.growth.proof.save")
    return {
      kind: "Other",
      offerId: null,
      offerVersion: null,
      sharing: "Internal",
      evidenceIds: [],
    };
  if (action === "crm.growth.feedback.save")
    return {
      kind: "Decision note",
      offerId: null,
      offerVersion: null,
      evidenceIds: [],
    };
  if (action === "crm.growth.wrapup.save")
    return {
      proofPermission: "Unknown",
      outcome: "",
      adjacentNeed: "",
      nextMilestone: "",
      nextMilestoneOn: null,
      introductionContactId: null,
      introductionStatus: "None",
      evidenceIds: [],
    };
  if (action === "crm.growth.expansion.save")
    return { referrerContactId: null, evidenceIds: [] };
  if (action === "crm.growth.evidence.save")
    return {
      status: "Observed",
      sourceType: "Manual",
      sourceId: null,
      url: null,
      recheckOn: null,
    };
  if (action === "crm.growth.view.save") return { ownerId: actor.id };
  if (action === "crm.growth.playbook.save")
    return {
      status: input.enabled ? "Scheduled" : "Cancelled",
      lastRunAt: null,
      resultIds: [],
    };
  return {};
}
function eventKey(
  event: Pick<
    GrowthOpportunityEvent,
    | "opportunityId"
    | "kind"
    | "occurredAt"
    | "occurredOn"
    | "stage"
    | "lifecycle"
  >,
) {
  return [
    event.opportunityId,
    event.kind,
    event.occurredAt,
    event.occurredOn ?? "",
    event.stage,
    event.lifecycle,
  ].join("|");
}
function appendEvent(
  growth: CrmGrowthState,
  event: Omit<GrowthOpportunityEvent, "id">,
): boolean {
  if (
    growth.opportunityEvents.some(
      (previous) => eventKey(previous) === eventKey(event),
    )
  )
    return false;
  if (growth.opportunityEvents.length >= 50000)
    throw new Error("CRM opportunity history reached its 50,000 event limit");
  growth.opportunityEvents.push({ id: randomUUID(), ...event });
  return true;
}

/** Called after an ordinary opportunity command. Legacy created/qualification dates remain unknown. */
export function recordOpportunityGrowthEvent(
  state: StudioState,
  before: Opportunity | null,
  after: Opportunity,
  actorId: string,
  at: Date | string,
): void {
  if (
    before &&
    before.stage === after.stage &&
    before.lifecycle === after.lifecycle
  )
    return;
  const growth = state.crmGrowth ?? emptyCrmGrowth(),
    timestamp = dateOf(at);
  const base = {
    opportunityId: after.id,
    occurredAt: timestamp,
    occurredOn: dateInStudio(state, timestamp),
    recordedAt: timestamp,
    recordedBy: actorId,
    stage: after.stage,
    lifecycle: after.lifecycle,
    provenance: "Observed change" as const,
    evidenceIds: [],
  };
  let changed = false;
  if (!before)
    changed = appendEvent(growth, { ...base, kind: "created" }) || changed;
  if (before && before.stage !== after.stage)
    changed = appendEvent(growth, { ...base, kind: "stage" }) || changed;
  if (
    (!before || before.lifecycle !== after.lifecycle) &&
    ["Won", "Lost", "Abandoned", "Declined"].includes(after.lifecycle)
  )
    changed = appendEvent(growth, { ...base, kind: "decision" }) || changed;
  if (
    before &&
    before.lifecycle !== after.lifecycle &&
    ["Active", "Paused"].includes(after.lifecycle)
  )
    changed = appendEvent(growth, { ...base, kind: "reopened" }) || changed;
  if (changed) {
    growth.revision++;
    state.crmGrowth = growth;
  }
}

function dailyRecommendationCount(growth: CrmGrowthState, at: string): number {
  return growth.recommendations.filter(
    (row) => row.createdAt.slice(0, 10) === at.slice(0, 10),
  ).length;
}
function addRecommendation(
  growth: CrmGrowthState,
  insight: GrowthInsight,
  actorId: string,
  at: string,
  playbookId: string | null = null,
  dueAt = at,
): GrowthRecommendation | null {
  const existing = growth.recommendations.find(
    (row) => row.key === insight.key,
  );
  if (existing) {
    const refreshed = refreshRecommendation(
      existing.status,
      existing.snoozedUntil,
      at.slice(0, 10),
    );
    if (refreshed !== existing.status) {
      existing.status = refreshed;
      existing.snoozedUntil = null;
      existing.updatedAt = at;
      existing.revision++;
    }
    return existing.status === "Pending" ? existing : null;
  }
  if (
    dailyRecommendationCount(growth, at) >= 30 ||
    growth.recommendations.length >= 10000
  )
    return null;
  const result: GrowthRecommendation = {
    ...insight,
    reason: insight.reason.slice(0, 4000),
    suggestion: insight.suggestion.slice(0, 4000),
    id: randomUUID(),
    revision: 1,
    createdAt: at,
    updatedAt: at,
    recordedBy: actorId,
    playbookId,
    status: "Pending",
    snoozedUntil: null,
    dispositionNote: "",
    dueAt,
  };
  growth.recommendations.push(result);
  return result;
}
function playbookInsight(
  state: StudioState,
  playbook: GrowthPlaybook,
  at: string,
): GrowthInsight | null {
  const key = `playbook:${playbook.kind}:${playbook.targetType}:${playbook.targetId}:${createHash("sha256").update(playbook.reason.trim().toLowerCase()).digest("hex").slice(0, 16)}`;
  const base = {
    key,
    targetType: playbook.targetType,
    targetId: playbook.targetId,
    reason: `${playbook.reason} Due ${playbook.dueAt.slice(0, 10)}.`,
  };
  if (playbook.kind !== "Relationship review") {
    const opportunity = state.opportunities.find(
      (row) => row.id === playbook.targetId,
    )!;
    const plan = state.crmGrowth?.qualificationPlans.find(
      (row) => row.opportunityId === opportunity.id,
    );
    const meetings = (state.interactions ?? [])
      .filter(
        (row) =>
          row.opportunityId === opportunity.id &&
          row.kind === "Meeting" &&
          row.occurredOn <= dateInStudio(state, at),
      )
      .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));
    const evidence = (plan?.evidenceIds ?? []).map((id) => ({
      type: "Evidence" as const,
      id,
    }));
    if (playbook.kind === "Meeting next step") {
      if (!meetings.length) return null;
      return {
        ...base,
        title: "Review a next step after the recorded meeting",
        suggestion: `Suggestion: review the meeting recorded on ${meetings[0].occurredOn}: ${meetings[0].summary.slice(0, 1200)}${opportunity.nextAction ? ` Current next action: ${opportunity.nextAction.slice(0, 600)}.` : " No next action is recorded."} Confirm the agreed next action and owner before updating the opportunity.`,
        sources: [
          { type: "Opportunity" as const, id: opportunity.id },
          { type: "Interaction" as const, id: meetings[0].id },
          ...evidence,
        ].slice(0, 50),
      };
    }
    const missing = qualificationReadiness(state, opportunity.id).missing;
    return {
      ...base,
      title: "Prepare the discovery conversation",
      suggestion: `Suggestion: use the recorded problem: ${plan?.problem || opportunity.description.slice(0, 800) || "Unknown"}. Desired outcome: ${plan?.desiredOutcome || "Unknown"}. Why now: ${plan?.whyNow || "Unknown"}. Questions still open: ${missing.join("; ") || "Review the recorded decision plan with the buyer"}. These are recorded notes and questions, not new client confirmations.`,
      sources: [
        { type: "Opportunity" as const, id: opportunity.id },
        ...meetings
          .slice(0, 3)
          .map((row) => ({ type: "Interaction" as const, id: row.id })),
        ...evidence,
      ].slice(0, 50),
    };
  }
  const source: GrowthSourceRef = {
    type:
      playbook.targetType === "organization"
        ? "Organization"
        : playbook.targetType === "contact"
          ? "Contact"
          : "Project",
    id: playbook.targetId,
  };
  const facts = (state.crmGrowth?.evidenceFacts ?? [])
    .filter(
      (fact) =>
        fact.targetType === playbook.targetType &&
        fact.targetId === playbook.targetId &&
        !["Assumption", "Disputed"].includes(fact.status),
    )
    .sort((a, b) => b.observedAt.localeCompare(a.observedAt))
    .slice(0, 5);
  const project =
    playbook.targetType === "project"
      ? state.projects.find((row) => row.id === playbook.targetId)
      : undefined;
  const projects = project
    ? [project]
    : playbook.targetType === "organization"
      ? state.projects.filter(
          (row) => row.clientId === playbook.targetId && !row.removedAt,
        )
      : [];
  const unhealthy = projects.some((row) => row.health !== "On track");
  return {
    ...base,
    title: unhealthy
      ? "Review the delivery concern first"
      : "Review the selected relationship",
    suggestion: unhealthy
      ? "Suggestion: resolve the recorded delivery concern before considering a sales approach."
      : `Suggestion: review the selected relationship against the recorded trigger. ${facts.length ? facts.map((fact) => `${fact.field}: ${fact.value.slice(0, 400)}`).join(" ") : "No sourced business change is recorded; confirm the trigger before deciding whether contact would be useful."} Decide a next action yourself; this review does not contact anyone.`,
    sources: [
      source,
      ...facts.map((fact) => ({ type: "Evidence" as const, id: fact.id })),
      ...projects
        .filter((row) => row.health !== "On track")
        .slice(0, 5)
        .map((row) => ({ type: "Project" as const, id: row.id })),
    ],
  };
}

/** Durable, deterministic local runs. Each due job creates at most one reviewable suggestion and sends nothing. */
export function runDueGrowthPlaybooks(
  state: StudioState,
  actor: Person,
  at: Date | string,
  fail: Fail,
): {
  ran: number;
  suggestions: number;
  waitingForEvidence: number;
  budgetRemaining: number;
} {
  if (
    !canAccessFinance(actor) ||
    !canAccessFinance(state.people.find((person) => person.id === actor.id))
  )
    fail("Commercial growth access is required", 403);
  const growth = state.crmGrowth ?? emptyCrmGrowth(),
    timestamp = dateOf(at),
    candidates = growth.playbooks
      .filter(
        (row) =>
          row.recordedBy === actor.id &&
          row.enabled &&
          row.status === "Scheduled" &&
          Date.parse(row.dueAt) <= Date.parse(timestamp),
      )
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .slice(0, 10);
  let ran = 0,
    suggestions = 0,
    waitingForEvidence = 0;
  for (const playbook of candidates) {
    if (dailyRecommendationCount(growth, timestamp) >= 30) break;
    const recent = growth.playbooks.some(
      (other) =>
        other.id !== playbook.id &&
        other.kind === playbook.kind &&
        other.targetType === playbook.targetType &&
        other.targetId === playbook.targetId &&
        other.lastRunAt &&
        Date.parse(timestamp) - Date.parse(other.lastRunAt) < 7 * 86400000,
    );
    if (recent) continue;
    const insight = playbookInsight(
      { ...state, crmGrowth: growth },
      playbook,
      timestamp,
    );
    if (!insight) {
      waitingForEvidence++;
      continue;
    }
    const before = growth.recommendations.length,
      recommendation = addRecommendation(
        growth,
        insight,
        actor.id,
        timestamp,
        playbook.id,
        playbook.dueAt,
      );
    suggestions += growth.recommendations.length - before;
    ran++;
    playbook.status =
      playbookTransition(playbook, { type: "run" }) ??
      fail("This playbook is no longer scheduled", 409);
    playbook.lastRunAt = timestamp;
    playbook.updatedAt = timestamp;
    playbook.revision++;
    playbook.resultIds =
      recommendation?.playbookId === playbook.id ? [recommendation.id] : [];
  }
  if (ran) {
    growth.revision++;
    state.crmGrowth = growth;
    validateCrmGrowthState(state, fail);
  }
  return {
    ran,
    suggestions,
    waitingForEvidence,
    budgetRemaining: Math.max(
      0,
      30 - dailyRecommendationCount(growth, timestamp),
    ),
  };
}

export function applyGrowthAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  fail: Fail,
  at: Date | string,
): {
  result: Record<string, unknown>;
  projectId: null;
  text: string;
  audience: "finance";
} | null {
  if (!action.startsWith("crm.growth.")) return null;
  authorizeGrowthAction(state, actor, action, (raw ?? {}) as Payload, fail);
  const parsed =
    growthSchemas[action as keyof typeof growthSchemas].safeParse(raw);
  if (!parsed.success)
    fail(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  const input = parsed.data as Payload,
    current = state.crmGrowth ?? emptyCrmGrowth(),
    timestamp = dateOf(at);
  if (input.expectedGrowthRevision !== current.revision)
    fail(
      "Commercial growth records changed. Refresh before saving this draft.",
      409,
    );
  const working: StudioState = {
      ...state,
      crmGrowth: structuredClone(current),
    },
    growth = working.crmGrowth!;
  const existing = findExisting(growth, action, input);
  if (existing && input.expectedRecordRevision !== existing.revision)
    fail("This growth record changed. Reopen it before saving.", 409);
  if (!existing && input.expectedRecordRevision !== undefined)
    fail("The growth record no longer matches this draft", 409);
  let result: Payload = {},
    recordId: string | undefined;
  if (action.endsWith(".save")) {
    const collection = actionCollections[action],
      {
        id: _id,
        expectedGrowthRevision: _growth,
        expectedRecordRevision: _record,
        ...fields
      } = input;
    const candidate = {
      ...defaults(working, actor, action, input),
      ...existing,
      ...fields,
      id: existing?.id ?? randomUUID(),
      revision: (existing?.revision ?? 0) + 1,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
      recordedBy: existing?.recordedBy ?? actor.id,
    } as unknown as GrowthRecord;
    // Linked targets are immutable. A correction is a separate record, not a rewrite of evidence attribution.
    if (existing)
      for (const field of [
        "opportunityId",
        "projectId",
        "targetType",
        "targetId",
      ] as const)
        if (
          field in existing &&
          (existing as unknown as Payload)[field] !==
            (candidate as unknown as Payload)[field]
        )
          fail("A saved growth record cannot be moved to a different target");
    if (action === "crm.growth.playbook.save") {
      const playbook = candidate as GrowthPlaybook;
      playbook.status =
        playbookTransition((existing as GrowthPlaybook | undefined) ?? null, {
          type: "save",
          enabled: playbook.enabled,
          dueAt: playbook.dueAt,
        }) ?? fail("Choose a new due time to reschedule a completed playbook");
      if (
        growth.playbooks.some(
          (row) =>
            row.id !== playbook.id &&
            row.status === "Scheduled" &&
            row.enabled &&
            row.kind === playbook.kind &&
            row.targetType === playbook.targetType &&
            row.targetId === playbook.targetId,
        )
      )
        fail("This relationship already has a scheduled review of this kind");
    }
    const rows = growth[collection] as GrowthRecord[];
    if (existing)
      rows[rows.findIndex((row) => row.id === existing.id)] = candidate;
    else rows.push(candidate);
    recordId = candidate.id;
    result = { id: recordId };
    if (action === "crm.growth.qualification.save") {
      const plan = growth.qualificationPlans.find(
        (row) => row.id === recordId,
      )!;
      if (
        plan.qualifiedOn &&
        plan.qualifiedOn !== (existing as typeof plan | undefined)?.qualifiedOn
      ) {
        if (plan.qualifiedOn < dateInStudio(state, timestamp))
          requireDatedEvidence(
            working,
            plan.evidenceIds,
            "qualified",
            plan.qualifiedOn,
            fail,
          );
        const opportunity = state.opportunities.find(
          (row) => row.id === plan.opportunityId,
        )!;
        appendEvent(growth, {
          opportunityId: plan.opportunityId,
          kind: "qualified",
          occurredAt: timestamp,
          occurredOn: plan.qualifiedOn,
          recordedAt: timestamp,
          recordedBy: actor.id,
          stage: opportunity.stage,
          lifecycle: opportunity.lifecycle,
          provenance: "Recorded evidence",
          evidenceIds: plan.evidenceIds,
        });
      }
    }
  } else if (action === "crm.growth.view.remove") {
    if (!existing) fail("Saved review not found", 404);
    growth.savedViews = growth.savedViews.filter(
      (view) => view.id !== existing.id,
    );
    result = { id: existing.id };
  } else if (action === "crm.growth.recommendation.refresh") {
    const before = growth.recommendations.length;
    for (const insight of growthInsights(
      working,
      dateInStudio(state, timestamp),
    ))
      addRecommendation(growth, insight, actor.id, timestamp);
    result = {
      suggestions: growth.recommendations.length - before,
      budgetRemaining: Math.max(
        0,
        30 - dailyRecommendationCount(growth, timestamp),
      ),
    };
  } else if (action === "crm.growth.recommendation.decide") {
    const recommendation = existing as GrowthRecommendation | undefined;
    if (!recommendation) fail("Recommendation not found", 404);
    const nextStatus =
      decideRecommendation(
        recommendation.status,
        input.status as "Accepted" | "Dismissed" | "Snoozed",
      ) ?? fail("This suggestion already has a final disposition", 409);
    const snoozedUntil =
      input.status === "Snoozed"
        ? (input.snoozedUntil as string | null | undefined)
        : null;
    if (
      input.status === "Snoozed" &&
      (!snoozedUntil || snoozedUntil <= dateInStudio(state, timestamp))
    )
      fail("Choose a future snooze date");
    Object.assign(recommendation, {
      status: nextStatus,
      snoozedUntil,
      dispositionNote: input.dispositionNote ?? "",
      updatedAt: timestamp,
      revision: recommendation.revision + 1,
    });
    result = { id: recommendation.id };
  } else if (action === "crm.growth.playbook.run")
    result = runDueGrowthPlaybooks(working, actor, timestamp, fail);
  else if (action === "crm.growth.event.record") {
    if (Date.parse(input.occurredAt as string) > Date.parse(timestamp))
      fail("History cannot be dated in the future");
    requireDatedEvidence(
      working,
      input.evidenceIds as string[],
      input.kind as "created" | "qualified" | "decision",
      dateInStudio(state, input.occurredAt as string),
      fail,
    );
    if (
      input.kind === "created" &&
      growth.opportunityEvents.some(
        (event) =>
          event.opportunityId === input.opportunityId &&
          event.kind === "created" &&
          event.occurredAt !== input.occurredAt,
      )
    )
      fail(
        "A different creation date is already recorded for this opportunity",
      );
    appendEvent(growth, {
      opportunityId: input.opportunityId as string,
      kind: input.kind as "created" | "qualified" | "decision",
      occurredAt: input.occurredAt as string,
      occurredOn: dateInStudio(state, input.occurredAt as string),
      lifecycle: input.lifecycle as Opportunity["lifecycle"],
      stage: input.stage as Opportunity["stage"],
      evidenceIds: input.evidenceIds as string[],
      recordedAt: timestamp,
      recordedBy: actor.id,
      provenance: "Recorded evidence",
    });
    result = { opportunityId: input.opportunityId };
  }
  growth.revision = current.revision + 1;
  validateCrmGrowthState(working, fail);
  state.crmGrowth = growth;
  return {
    result: { ...result, growthRevision: growth.revision },
    projectId: null,
    text: "Updated commercial growth review",
    audience: "finance" as const,
  };
}
