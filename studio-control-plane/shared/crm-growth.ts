import { crmAliasIds } from "./crm-records.js";
import type { Opportunity, Person, StudioState } from "./types.js";
import { canAccessFinance } from "./permissions.js";

export const GROWTH_DISPOSITIONS = [
  "Undecided",
  "Pursue",
  "Paid discovery",
  "Nurture",
  "Decline",
] as const;
export const GROWTH_SOURCE_CATEGORIES = [
  "Unknown",
  "Referral",
  "Inbound",
  "Outbound",
  "Repeat client",
  "Partner",
  "Other",
] as const;
export const GROWTH_PLAYBOOKS = [
  "Discovery brief",
  "Meeting next step",
  "Relationship review",
] as const;
export const QUALIFICATION_FIELDS = [
  "problem",
  "stakes",
  "service",
  "whyNow",
  "desiredOutcome",
  "decisionProcess",
  "decisionDate",
  "nextConversation",
] as const;
export type GrowthTargetType =
  | "organization"
  | "contact"
  | "opportunity"
  | "project";
export interface GrowthRecord {
  id: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  recordedBy: string;
}
export interface GrowthStakeholder {
  contactId: string;
  role: "Champion" | "Budget owner" | "Approver" | "Procurement" | "Influencer";
  confirmed: boolean;
  evidenceIds: string[];
}
export interface QualificationPlan extends GrowthRecord {
  opportunityId: string;
  problem: string;
  stakes: string;
  service: string;
  whyNow: string;
  desiredOutcome: string;
  budgetMinCents: number | null;
  budgetMaxCents: number | null;
  currency: string;
  budgetConfirmed: boolean;
  decisionProcess: string;
  decisionDate: string | null;
  nextConversationOn: string | null;
  nextConversation: string;
  disposition: (typeof GROWTH_DISPOSITIONS)[number];
  nurtureTrigger: string;
  qualifiedOn: string | null;
  sourceCategory: (typeof GROWTH_SOURCE_CATEGORIES)[number];
  confirmedFields: (typeof QUALIFICATION_FIELDS)[number][];
  stakeholders: GrowthStakeholder[];
  evidenceIds: string[];
}
export interface GrowthProofLink extends GrowthRecord {
  opportunityId: string;
  title: string;
  url: string;
  kind: "Case study" | "Testimonial" | "Proposal" | "Other";
  offerId: string | null;
  offerVersion: number | null;
  sharing: "Internal" | "Approved for client";
  evidenceIds: string[];
}
export interface GrowthDecisionFeedback extends GrowthRecord {
  opportunityId: string;
  offerId: string | null;
  offerVersion: number | null;
  kind: "Objection" | "Requested change" | "No decision" | "Decision note";
  note: string;
  occurredOn: string;
  evidenceIds: string[];
}
export interface GrowthWrapup extends GrowthRecord {
  projectId: string;
  proofPermission: "Unknown" | "Requested" | "Approved" | "Declined";
  outcome: string;
  adjacentNeed: string;
  nextMilestone: string;
  nextMilestoneOn: string | null;
  introductionContactId: string | null;
  introductionStatus: "None" | "Requested" | "Agreed" | "Completed";
  evidenceIds: string[];
}
export interface GrowthExpansionLink extends GrowthRecord {
  opportunityId: string;
  projectId: string;
  referrerContactId: string | null;
  evidenceIds: string[];
}
export interface GrowthEvidenceFact extends GrowthRecord {
  targetType: GrowthTargetType;
  targetId: string;
  field: string;
  value: string;
  status: "Observed" | "Client confirmed" | "Assumption" | "Disputed";
  sourceType: "Source" | "Interaction" | "URL" | "Manual";
  sourceId: string | null;
  url: string | null;
  sourceLabel: string;
  observedAt: string;
  recheckOn: string | null;
}
export interface GrowthSavedView extends GrowthRecord {
  name: string;
  ownerId: string;
  shared: boolean;
  filters: {
    ownerId: string | null;
    organizationId: string | null;
    lifecycle: Opportunity["lifecycle"] | null;
    disposition: (typeof GROWTH_DISPOSITIONS)[number] | null;
    sourceCategory: (typeof GROWTH_SOURCE_CATEGORIES)[number] | null;
    dueOnly: boolean;
    pastClients: boolean;
    needsQualification: boolean;
    hasIntroductions: boolean;
    query: string;
  };
}
export interface GrowthOpportunityEvent {
  id: string;
  opportunityId: string;
  kind: "created" | "stage" | "qualified" | "decision" | "reopened";
  occurredAt: string;
  occurredOn?: string;
  recordedAt: string;
  recordedBy: string;
  stage: Opportunity["stage"];
  lifecycle: Opportunity["lifecycle"];
  provenance: "Observed change" | "Recorded evidence";
  evidenceIds: string[];
}
export interface GrowthSourceRef {
  type:
    | "Opportunity"
    | "Project"
    | "Interaction"
    | "Evidence"
    | "Contact"
    | "Organization"
    | "Wrap-up";
  id: string;
}
export interface GrowthRecommendation extends GrowthRecord {
  key: string;
  playbookId: string | null;
  targetType: GrowthTargetType;
  targetId: string;
  title: string;
  reason: string;
  suggestion: string;
  sources: GrowthSourceRef[];
  status: "Pending" | "Accepted" | "Dismissed" | "Snoozed";
  snoozedUntil: string | null;
  dispositionNote: string;
  dueAt: string;
}
export interface GrowthPlaybook extends GrowthRecord {
  kind: (typeof GROWTH_PLAYBOOKS)[number];
  targetType: GrowthTargetType;
  targetId: string;
  reason: string;
  dueAt: string;
  budget: number;
  enabled: boolean;
  status: "Scheduled" | "Completed" | "Cancelled";
  lastRunAt: string | null;
  resultIds: string[];
}
export interface CrmGrowthState {
  version: 1;
  revision: number;
  qualificationPlans: QualificationPlan[];
  proofLinks: GrowthProofLink[];
  decisionFeedback: GrowthDecisionFeedback[];
  wrapups: GrowthWrapup[];
  expansionLinks: GrowthExpansionLink[];
  evidenceFacts: GrowthEvidenceFact[];
  savedViews: GrowthSavedView[];
  opportunityEvents: GrowthOpportunityEvent[];
  recommendations: GrowthRecommendation[];
  playbooks: GrowthPlaybook[];
}
export function emptyCrmGrowth(): CrmGrowthState {
  return {
    version: 1,
    revision: 0,
    qualificationPlans: [],
    proofLinks: [],
    decisionFeedback: [],
    wrapups: [],
    expansionLinks: [],
    evidenceFacts: [],
    savedViews: [],
    opportunityEvents: [],
    recommendations: [],
    playbooks: [],
  };
}

/** Growth is private commercial data. A private view also remains private to its owner. */
export function projectCrmGrowth(
  state: StudioState,
  actor: Person,
): CrmGrowthState | undefined {
  if (!canAccessFinance(actor) || !state.crmGrowth) return undefined;
  return {
    ...structuredClone(state.crmGrowth),
    savedViews: structuredClone(
      state.crmGrowth.savedViews.filter(
        (view) => view.shared || view.ownerId === actor.id,
      ),
    ),
  };
}

export function qualificationReadiness(
  state: StudioState,
  opportunityId: string,
) {
  const plan = state.crmGrowth?.qualificationPlans.find(
    (item) => item.opportunityId === opportunityId,
  );
  const required: [string, boolean][] = [
    ["Problem and stakes", !!plan?.problem.trim() && !!plan?.stakes.trim()],
    ["Desired outcome", !!plan?.desiredOutcome.trim()],
    ["Why now", !!plan?.whyNow.trim()],
    [
      "Budget basis",
      !!plan &&
        plan.budgetMinCents !== null &&
        plan.budgetMaxCents !== null &&
        plan.budgetConfirmed,
    ],
    ["Decision process", !!plan?.decisionProcess.trim()],
    ["Decision date", !!plan?.decisionDate],
    [
      "Buyer roles",
      !!plan?.stakeholders.some(
        (person) =>
          person.confirmed &&
          ["Approver", "Budget owner"].includes(person.role),
      ),
    ],
    [
      "Next agreed conversation",
      !!plan?.nextConversationOn &&
        !!plan?.nextConversation.trim() &&
        plan.confirmedFields.includes("nextConversation"),
    ],
  ];
  return {
    ready: required.every(([, present]) => present),
    missing: required.filter(([, present]) => !present).map(([label]) => label),
    confirmed: required.filter(([, present]) => present).length,
    total: required.length,
  };
}

export interface GrowthNextAction {
  targetType: GrowthTargetType;
  targetId: string;
  organizationId: string | null;
  ownerId: string | null;
  text: string;
  date: string | null;
}
/** Keep company, person, and deal commitments separate, including undated commitments. */
export function mergedNextActions(
  state: StudioState,
  organizationId?: string,
): GrowthNextAction[] {
  const companyIds = organizationId
    ? new Set(crmAliasIds(state, "organization", organizationId))
    : null;
  const company = state.organizations
    .filter((row) => !companyIds || companyIds.has(row.id))
    .filter((row) => row.nextFollowUp?.trim() || row.nextFollowUpOn)
    .map((row) => ({
      targetType: "organization" as const,
      targetId: row.id,
      organizationId: row.id,
      ownerId: row.relationshipOwnerId ?? null,
      text: row.nextFollowUp || "Relationship follow-up",
      date: row.nextFollowUpOn ?? null,
    }));
  const contacts = (state.contacts ?? [])
    .filter(
      (row) =>
        !companyIds ||
        row.affiliations.some((link) => companyIds.has(link.organizationId)),
    )
    .filter((row) => row.nextFollowUp?.trim() || row.nextFollowUpOn)
    .map((row) => ({
      targetType: "contact" as const,
      targetId: row.id,
      organizationId:
        organizationId ??
        row.affiliations.find((link) => link.status === "Current")
          ?.organizationId ??
        null,
      ownerId: row.relationshipOwnerId ?? null,
      text: row.nextFollowUp || "Contact follow-up",
      date: row.nextFollowUpOn ?? null,
    }));
  const opportunities = state.opportunities
    .filter(
      (row) =>
        (!companyIds || companyIds.has(row.organizationId)) &&
        ["Active", "Paused"].includes(row.lifecycle),
    )
    .filter((row) => row.nextAction.trim() || row.nextActionDate)
    .map((row) => ({
      targetType: "opportunity" as const,
      targetId: row.id,
      organizationId: row.organizationId || null,
      ownerId: row.ownerId,
      text: row.nextAction || "Opportunity follow-up",
      date: row.nextActionDate,
    }));
  return [...company, ...contacts, ...opportunities].sort(
    (a, b) =>
      (a.date ?? "9999").localeCompare(b.date ?? "9999") ||
      a.targetId.localeCompare(b.targetId),
  );
}

export type GrowthInsight = Pick<
  GrowthRecommendation,
  | "key"
  | "targetType"
  | "targetId"
  | "title"
  | "reason"
  | "suggestion"
  | "sources"
>;
function reviewAllowed(
  growth: CrmGrowthState | undefined,
  key: string,
  today: string,
): boolean {
  const previous = growth?.recommendations.find((item) => item.key === key);
  return (
    !previous ||
    previous.status === "Pending" ||
    (previous.status === "Snoozed" &&
      !!previous.snoozedUntil &&
      previous.snoozedUntil <= today)
  );
}
/** Evidence-backed prompts, not inferred intent, completed conversations, or qualified leads. */
export function growthInsights(
  state: StudioState,
  today = state.studio.today,
): GrowthInsight[] {
  const rows: GrowthInsight[] = [];
  for (const project of state.projects.filter((item) => !item.removedAt)) {
    const wrapup = state.crmGrowth?.wrapups.find(
      (item) => item.projectId === project.id,
    );
    if (project.status === "Completed" && !wrapup)
      rows.push({
        key: `wrapup:${project.id}`,
        targetType: "project",
        targetId: project.id,
        title: "Review the engagement outcome",
        reason:
          "The project is recorded as completed and has no relationship wrap-up.",
        suggestion:
          project.health === "On track"
            ? "Suggestion: record the client outcome and any agreed next milestone before considering follow-up."
            : "Suggestion: resolve the recorded delivery concerns before considering a sales approach.",
        sources: [{ type: "Project", id: project.id }],
      });
    if (
      wrapup?.nextMilestoneOn &&
      wrapup.nextMilestoneOn <= today &&
      wrapup.nextMilestone.trim()
    )
      rows.push({
        key: `milestone:${project.id}:${wrapup.nextMilestoneOn}`,
        targetType: "project",
        targetId: project.id,
        title:
          project.health === "On track"
            ? "Review the recorded client milestone"
            : "Resolve delivery concerns",
        reason: `${wrapup.nextMilestone} is dated ${wrapup.nextMilestoneOn}.`,
        suggestion:
          project.health === "On track"
            ? "Suggestion: review the recorded adjacent need and decide whether a conversation would be useful."
            : "Suggestion: resolve the recorded delivery concerns before considering a sales approach.",
        sources: [
          { type: "Project", id: project.id },
          { type: "Wrap-up", id: wrapup.id },
        ],
      });
  }
  for (const fact of state.crmGrowth?.evidenceFacts ?? []) {
    if (
      fact.recheckOn &&
      fact.recheckOn <= today &&
      fact.status !== "Assumption" &&
      fact.status !== "Disputed"
    )
      rows.push({
        key: `evidence:${fact.id}:${fact.recheckOn}`,
        targetType: fact.targetType,
        targetId: fact.targetId,
        title: "Review the dated relationship evidence",
        reason: `${fact.sourceLabel} was observed ${fact.observedAt.slice(0, 10)} and is due for review.`,
        suggestion: `Suggestion: check whether the recorded ${fact.field} is still current before choosing a next action.`,
        sources: [{ type: "Evidence", id: fact.id }],
      });
  }
  return rows.filter((item) => reviewAllowed(state.crmGrowth, item.key, today));
}

export function growthViewOpportunities(
  state: StudioState,
  view: GrowthSavedView,
  today = state.studio.today,
): Opportunity[] {
  const f = view.filters;
  return state.opportunities.filter((opportunity) => {
    const plan = state.crmGrowth?.qualificationPlans.find(
      (item) => item.opportunityId === opportunity.id,
    );
    return (
      (!f.ownerId || opportunity.ownerId === f.ownerId) &&
      (!f.organizationId || opportunity.organizationId === f.organizationId) &&
      (!f.lifecycle || opportunity.lifecycle === f.lifecycle) &&
      (!f.disposition ||
        (plan?.disposition ?? "Undecided") === f.disposition) &&
      (!f.sourceCategory ||
        (plan?.sourceCategory ?? "Unknown") === f.sourceCategory) &&
      (!f.dueOnly ||
        (!!opportunity.nextActionDate && opportunity.nextActionDate <= today) ||
        (!!plan?.decisionDate && plan.decisionDate <= today)) &&
      (!f.pastClients ||
        state.organizations.some(
          (org) =>
            org.id === opportunity.organizationId &&
            org.relationshipStatus === "Past",
        )) &&
      (!f.needsQualification ||
        !qualificationReadiness(state, opportunity.id).ready) &&
      (!f.hasIntroductions ||
        !!opportunity.referrerContactId ||
        !!state.crmGrowth?.expansionLinks.some(
          (link) =>
            link.opportunityId === opportunity.id && link.referrerContactId,
        )) &&
      (!f.query.trim() ||
        `${opportunity.name} ${state.organizations.find((org) => org.id === opportunity.organizationId)?.name ?? ""} ${plan?.service ?? ""}`
          .toLocaleLowerCase()
          .includes(f.query.trim().toLocaleLowerCase()))
    );
  });
}

export function commercialOutcome(
  state: StudioState,
  opportunity: Opportunity,
):
  | "Authorized handoff"
  | "Confirmed historical engagement"
  | "Won without authorization"
  | "No decision"
  | "Closed without win"
  | "Open"
  | "Historical unknown" {
  const project = state.projects.find(
    (item) =>
      item.id === opportunity.convertedProjectId &&
      item.opportunityId === opportunity.id,
  );
  if (
    opportunity.lifecycle === "Won" &&
    project &&
    state.offers.some(
      (offer) =>
        offer.id === project.offerId &&
        offer.opportunityId === opportunity.id &&
        offer.status === "Authorized",
    )
  )
    return "Authorized handoff";
  if (opportunity.lifecycle === "Historical" && opportunity.confirmedContracted)
    return "Confirmed historical engagement";
  if (opportunity.lifecycle === "Won") return "Won without authorization";
  if (
    opportunity.lifecycle === "Abandoned" ||
    (opportunity.lifecycle === "Lost" &&
      opportunity.closeReason === "No response")
  )
    return "No decision";
  if (["Lost", "Declined"].includes(opportunity.lifecycle))
    return "Closed without win";
  return opportunity.lifecycle === "Historical" ? "Historical unknown" : "Open";
}

export interface CommercialSegment {
  label: string;
  qualified: number;
  closed: number;
  authorizedWins: number;
  noDecision: number;
}
export interface CommercialCohortMetrics {
  from: string;
  to: string;
  population: number;
  created: number;
  qualified: number;
  closedQualified: number;
  authorizedWins: number;
  confirmedHistorical: number;
  recordedWon: number;
  unverifiedWins: number;
  unsupportedHistory: number;
  noDecision: number;
  closedWithoutWin: number;
  unknownCreated: number;
  unknownQualified: number;
  unknownDecision: number;
  decisionWinRate: number | null;
  medianDecisionDays: number | null;
  cycleSample: number;
  currencies: {
    currency: string;
    authorizedFeeCents: number;
    authorizedCount: number;
    repeatFeeCents: number;
    repeatCount: number;
    billedCents: number;
    collectedCents: number;
  }[];
  sourceCohorts: {
    source: string;
    qualified: number;
    closed: number;
    authorizedWins: number;
    noDecision: number;
  }[];
  serviceCohorts: CommercialSegment[];
  referrerCohorts: CommercialSegment[];
  relationshipCohorts: CommercialSegment[];
  denominatorLabel: string;
}
/** Qualified-date cohort. Historical confirmations and status-only wins never silently become authorized sales. */
export function commercialCohortMetrics(
  state: StudioState,
  range: { from: string; to: string },
): CommercialCohortMetrics {
  const growth = state.crmGrowth ?? emptyCrmGrowth();
  const supported = (event: GrowthOpportunityEvent) =>
    event.provenance === "Observed change" ||
    event.evidenceIds.some((id) =>
      growth.evidenceFacts.some(
        (fact) =>
          fact.id === id && !["Assumption", "Disputed"].includes(fact.status),
      ),
    );
  const events = growth.opportunityEvents.filter(supported);
  const eventDay = (event: GrowthOpportunityEvent) =>
    event.occurredOn ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: state.studio.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(event.occurredAt));
  const inRange = (day: string) => day >= range.from && day <= range.to;
  const result: CommercialCohortMetrics = {
    ...range,
    population: state.opportunities.length,
    created: 0,
    qualified: 0,
    closedQualified: 0,
    authorizedWins: 0,
    confirmedHistorical: 0,
    recordedWon: 0,
    unverifiedWins: 0,
    unsupportedHistory: 0,
    noDecision: 0,
    closedWithoutWin: 0,
    unknownCreated: 0,
    unknownQualified: 0,
    unknownDecision: 0,
    decisionWinRate: null,
    medianDecisionDays: null,
    cycleSample: 0,
    currencies: [],
    sourceCohorts: [],
    serviceCohorts: [],
    referrerCohorts: [],
    relationshipCohorts: [],
    denominatorLabel:
      "Authorized handoffs / dated closed qualified outcomes, including no-decision and status-only wins; qualified-date cohort",
  };
  const cycles: number[] = [],
    currencyRows = new Map<
      string,
      CommercialCohortMetrics["currencies"][number]
    >(),
    sources = new Map<
      string,
      CommercialCohortMetrics["sourceCohorts"][number]
    >();
  const services = new Map<string, CommercialSegment>(),
    referrers = new Map<string, CommercialSegment>(),
    relationships = new Map<string, CommercialSegment>();
  const segment = (map: Map<string, CommercialSegment>, label: string) => {
    const key = label.trim().toLocaleLowerCase(),
      row = map.get(key) ?? {
        label,
        qualified: 0,
        closed: 0,
        authorizedWins: 0,
        noDecision: 0,
      };
    row.qualified++;
    map.set(key, row);
    return row;
  };
  for (const opportunity of state.opportunities) {
    const createdEvent = events
      .filter(
        (event) =>
          event.opportunityId === opportunity.id && event.kind === "created",
      )
      .sort((a, b) => eventDay(a).localeCompare(eventDay(b)))[0];
    const created = createdEvent ? eventDay(createdEvent) : undefined;
    if (!created) result.unknownCreated++;
    else if (inRange(created)) result.created++;
    const plan = growth.qualificationPlans.find(
      (item) => item.opportunityId === opportunity.id,
    );
    const nominalQualification =
      plan?.qualifiedOn ??
      growth.opportunityEvents
        .filter(
          (event) =>
            event.opportunityId === opportunity.id &&
            event.kind === "qualified",
        )
        .map(eventDay)
        .sort()[0];
    if (nominalQualification && inRange(nominalQualification))
      result.unsupportedHistory += growth.opportunityEvents.filter(
        (event) => event.opportunityId === opportunity.id && !supported(event),
      ).length;
    const qualifiedEvent = events
      .filter(
        (event) =>
          event.opportunityId === opportunity.id && event.kind === "qualified",
      )
      .sort((a, b) => eventDay(a).localeCompare(eventDay(b)))[0];
    const qualified = qualifiedEvent
      ? eventDay(qualifiedEvent)
      : plan?.qualifiedOn &&
          plan.evidenceIds.some((id) =>
            growth.evidenceFacts.some(
              (fact) =>
                fact.id === id &&
                !["Assumption", "Disputed"].includes(fact.status),
            ),
          )
        ? plan.qualifiedOn
        : undefined;
    if (!qualified) result.unknownQualified++;
    const outcome = commercialOutcome(state, opportunity);
    if (outcome === "Confirmed historical engagement")
      result.confirmedHistorical++;
    if (opportunity.lifecycle === "Won") result.recordedWon++;
    const decisionEvent = events
      .filter(
        (event) =>
          event.opportunityId === opportunity.id &&
          event.kind === "decision" &&
          event.lifecycle === opportunity.lifecycle,
      )
      .sort((a, b) => eventDay(b).localeCompare(eventDay(a)))[0];
    const decision = decisionEvent ? eventDay(decisionEvent) : undefined;
    if (outcome !== "Open" && outcome !== "Historical unknown" && !decision)
      result.unknownDecision++;
    if (!qualified || !inRange(qualified)) continue;
    result.qualified++;
    const source =
      plan?.sourceCategory && plan.sourceCategory !== "Unknown"
        ? plan.sourceCategory
        : "Unknown";
    const row = sources.get(source) ?? {
      source,
      qualified: 0,
      closed: 0,
      authorizedWins: 0,
      noDecision: 0,
    };
    row.qualified++;
    sources.set(source, row);
    const origin = growth.expansionLinks.find(
      (link) => link.opportunityId === opportunity.id,
    );
    const referrerId =
      opportunity.referrerContactId ?? origin?.referrerContactId;
    const repeat =
      plan?.sourceCategory === "Repeat client" ||
      !!origin ||
      state.confirmedEngagements?.some(
        (record) =>
          record.opportunityId !== opportunity.id &&
          record.organizationId === opportunity.organizationId &&
          record.signedDate < qualified,
      );
    const segments = [
      segment(services, plan?.service.trim() || "Service unknown"),
      segment(
        referrers,
        referrerId
          ? (state.contacts?.find((contact) => contact.id === referrerId)
              ?.name ?? "Recorded referrer")
          : "Referrer unknown",
      ),
      segment(
        relationships,
        repeat
          ? "Recorded repeat client"
          : "Prior relationship not established",
      ),
    ];
    if (
      !decision ||
      decision > range.to ||
      decision < qualified ||
      [
        "Open",
        "Historical unknown",
        "Confirmed historical engagement",
      ].includes(outcome)
    )
      continue;
    for (const segment of segments) segment.closed++;
    result.closedQualified++;
    row.closed++;
    cycles.push((Date.parse(decision) - Date.parse(qualified)) / 86400000);
    if (outcome === "No decision") {
      result.noDecision++;
      row.noDecision++;
      for (const segment of segments) segment.noDecision++;
    }
    if (outcome === "Closed without win") result.closedWithoutWin++;
    if (outcome === "Won without authorization") result.unverifiedWins++;
    if (outcome !== "Authorized handoff") continue;
    result.authorizedWins++;
    row.authorizedWins++;
    for (const segment of segments) segment.authorizedWins++;
    const project = state.projects.find(
      (item) => item.id === opportunity.convertedProjectId,
    )!;
    const offer = state.offers.find((item) => item.id === project.offerId)!;
    const currency = offer.currency,
      money = currencyRows.get(currency) ?? {
        currency,
        authorizedFeeCents: 0,
        authorizedCount: 0,
        repeatFeeCents: 0,
        repeatCount: 0,
        billedCents: 0,
        collectedCents: 0,
      };
    if (offer.feeCents !== undefined) {
      money.authorizedFeeCents += offer.feeCents;
      money.authorizedCount++;
      if (
        growth.expansionLinks.some(
          (link) =>
            link.opportunityId === opportunity.id &&
            state.projects.some(
              (origin) =>
                origin.id === link.projectId &&
                origin.clientId === opportunity.organizationId,
            ),
        )
      ) {
        money.repeatFeeCents += offer.feeCents;
        money.repeatCount++;
      }
    }
    for (const invoice of state.invoices.filter(
      (item) =>
        item.projectId === project.id &&
        ["Issued", "Paid"].includes(item.status) &&
        (item.currency ?? project.currency) === currency &&
        inRange(item.issueDate),
    )) {
      money.billedCents += invoice.amountCents;
    }
    // Payment evidence is dated independently of invoice issue dates. Never substitute a balance for a dated receipt.
    for (const payment of state.invoicePayments ?? []) {
      const invoice = state.invoices.find(
        (item) =>
          item.id === payment.invoiceId &&
          item.projectId === project.id &&
          item.status !== "Void" &&
          (item.currency ?? project.currency) === currency,
      );
      if (invoice && !payment.reversedAt && inRange(payment.date))
        money.collectedCents += payment.amountCents;
    }
    currencyRows.set(currency, money);
  }
  cycles.sort((a, b) => a - b);
  result.cycleSample = cycles.length;
  result.medianDecisionDays = cycles.length
    ? (cycles[Math.floor((cycles.length - 1) / 2)] +
        cycles[Math.floor(cycles.length / 2)]) /
      2
    : null;
  result.decisionWinRate = result.closedQualified
    ? result.authorizedWins / result.closedQualified
    : null;
  result.currencies = [...currencyRows.values()].sort((a, b) =>
    a.currency.localeCompare(b.currency),
  );
  result.sourceCohorts = [...sources.values()].sort((a, b) =>
    a.source.localeCompare(b.source),
  );
  result.serviceCohorts = [...services.values()].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
  result.referrerCohorts = [...referrers.values()].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
  result.relationshipCohorts = [...relationships.values()];
  return result;
}
