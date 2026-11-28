import { z } from "zod";
import {
  GROWTH_DISPOSITIONS,
  GROWTH_PLAYBOOKS,
  GROWTH_SOURCE_CATEGORIES,
  QUALIFICATION_FIELDS,
} from "../shared/crm-growth.js";
import {
  OPPORTUNITY_LIFECYCLES,
  OPPORTUNITY_STAGES,
} from "../shared/relationships.js";

const object = <S extends z.ZodRawShape>(shape: S) => z.object(shape).strict();
const id = z.string().trim().min(1).max(200),
  note = z.string().trim().max(4000),
  title = z.string().trim().min(1).max(200);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Use a valid calendar date",
  );
const instant = z
  .string()
  .datetime({ offset: true })
  .refine(
    (value) => date.safeParse(value.slice(0, 10)).success,
    "Use a valid timestamp",
  );
const revision = z.number().int().min(1),
  growthRevision = z.number().int().min(0);
const ids = z
  .array(id)
  .max(50)
  .refine(
    (items) => new Set(items).size === items.length,
    "Remove duplicate references",
  );
const url = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return (
        parsed.protocol === "https:" && !parsed.username && !parsed.password
      );
    } catch {
      return false;
    }
  }, "Use an HTTPS link without credentials");
const money = z.number().int().min(0).max(100_000_000_000).nullable();
const target = {
  targetType: z.enum(["organization", "contact", "opportunity", "project"]),
  targetId: id,
};
const metadata = {
  id,
  revision,
  createdAt: instant,
  updatedAt: instant,
  recordedBy: id,
};
const stakeholder = object({
  contactId: id,
  role: z.enum([
    "Champion",
    "Budget owner",
    "Approver",
    "Procurement",
    "Influencer",
  ]),
  confirmed: z.boolean(),
  evidenceIds: ids,
});
const qualification = {
  opportunityId: id,
  problem: note,
  stakes: note,
  service: z.string().trim().max(200),
  whyNow: note,
  desiredOutcome: note,
  budgetMinCents: money,
  budgetMaxCents: money,
  currency: z.string().regex(/^[A-Z]{3}$/),
  budgetConfirmed: z.boolean(),
  decisionProcess: note,
  decisionDate: date.nullable(),
  nextConversationOn: date.nullable(),
  nextConversation: note,
  disposition: z.enum(GROWTH_DISPOSITIONS),
  nurtureTrigger: note,
  qualifiedOn: date.nullable(),
  sourceCategory: z.enum(GROWTH_SOURCE_CATEGORIES),
  confirmedFields: z
    .array(z.enum(QUALIFICATION_FIELDS))
    .max(QUALIFICATION_FIELDS.length)
    .refine(
      (items) => new Set(items).size === items.length,
      "Remove duplicate confirmed fields",
    ),
  stakeholders: z.array(stakeholder).max(30),
  evidenceIds: ids,
};
const offer = { offerId: id.nullable(), offerVersion: revision.nullable() };
const proof = {
  opportunityId: id,
  title,
  url,
  kind: z.enum(["Case study", "Testimonial", "Proposal", "Other"]),
  ...offer,
  sharing: z.enum(["Internal", "Approved for client"]),
  evidenceIds: ids,
};
const feedback = {
  opportunityId: id,
  ...offer,
  kind: z.enum([
    "Objection",
    "Requested change",
    "No decision",
    "Decision note",
  ]),
  note: note.refine((value) => !!value, "Record the feedback"),
  occurredOn: date,
  evidenceIds: ids,
};
const wrapup = {
  projectId: id,
  proofPermission: z.enum(["Unknown", "Requested", "Approved", "Declined"]),
  outcome: note,
  adjacentNeed: note,
  nextMilestone: note,
  nextMilestoneOn: date.nullable(),
  introductionContactId: id.nullable(),
  introductionStatus: z.enum(["None", "Requested", "Agreed", "Completed"]),
  evidenceIds: ids,
};
const expansion = {
  opportunityId: id,
  projectId: id,
  referrerContactId: id.nullable(),
  evidenceIds: ids,
};
const evidence = {
  ...target,
  field: title,
  value: note.refine((value) => !!value, "Record the evidence value"),
  status: z.enum(["Observed", "Client confirmed", "Assumption", "Disputed"]),
  sourceType: z.enum(["Source", "Interaction", "URL", "Manual"]),
  sourceId: id.nullable(),
  url: url.nullable(),
  sourceLabel: title,
  observedAt: instant,
  recheckOn: date.nullable(),
};
const filters = object({
  ownerId: id.nullable(),
  organizationId: id.nullable(),
  lifecycle: z.enum(OPPORTUNITY_LIFECYCLES).nullable(),
  disposition: z.enum(GROWTH_DISPOSITIONS).nullable(),
  sourceCategory: z.enum(GROWTH_SOURCE_CATEGORIES).nullable(),
  dueOnly: z.boolean(),
  pastClients: z.boolean(),
  needsQualification: z.boolean(),
  hasIntroductions: z.boolean(),
  query: z.string().trim().max(200),
});
const view = { name: title, shared: z.boolean(), filters };
const sourceRef = object({
  type: z.enum([
    "Opportunity",
    "Project",
    "Interaction",
    "Evidence",
    "Contact",
    "Organization",
    "Wrap-up",
  ]),
  id,
});
const recommendation = {
  key: z.string().min(1).max(600),
  playbookId: id.nullable(),
  ...target,
  title,
  reason: note,
  suggestion: note,
  sources: z.array(sourceRef).min(1).max(50),
  status: z.enum(["Pending", "Accepted", "Dismissed", "Snoozed"]),
  snoozedUntil: date.nullable(),
  dispositionNote: note,
  dueAt: instant,
};
const playbook = {
  kind: z.enum(GROWTH_PLAYBOOKS),
  ...target,
  reason: note.refine((value) => !!value, "Record why this review is due"),
  dueAt: instant,
  budget: z.number().int().min(1).max(5),
  enabled: z.boolean(),
};
const event = {
  id,
  opportunityId: id,
  kind: z.enum(["created", "stage", "qualified", "decision", "reopened"]),
  occurredAt: instant,
  occurredOn: date.optional(),
  recordedAt: instant,
  recordedBy: id,
  stage: z.enum(OPPORTUNITY_STAGES),
  lifecycle: z.enum(OPPORTUNITY_LIFECYCLES),
  provenance: z.enum(["Observed change", "Recorded evidence"]),
  evidenceIds: ids,
};

export const crmGrowthStateSchema = object({
  version: z.literal(1),
  revision: growthRevision,
  qualificationPlans: z
    .array(object({ ...qualification, ...metadata }))
    .max(5000),
  proofLinks: z.array(object({ ...proof, ...metadata })).max(10000),
  decisionFeedback: z.array(object({ ...feedback, ...metadata })).max(10000),
  wrapups: z.array(object({ ...wrapup, ...metadata })).max(5000),
  expansionLinks: z.array(object({ ...expansion, ...metadata })).max(5000),
  evidenceFacts: z.array(object({ ...evidence, ...metadata })).max(20000),
  savedViews: z.array(object({ ...view, ownerId: id, ...metadata })).max(100),
  opportunityEvents: z.array(object(event)).max(50000),
  recommendations: z
    .array(object({ ...recommendation, ...metadata }))
    .max(10000),
  playbooks: z
    .array(
      object({
        ...playbook,
        status: z.enum(["Scheduled", "Completed", "Cancelled"]),
        lastRunAt: instant.nullable(),
        resultIds: ids,
        ...metadata,
      }),
    )
    .max(2000),
});
const edit = {
  id: id.optional(),
  expectedGrowthRevision: growthRevision,
  expectedRecordRevision: revision.optional(),
};
const partial = <S extends z.ZodRawShape>(shape: S) =>
  object(shape).partial().shape;
export const growthSchemas = {
  "crm.growth.qualification.save": object({
    ...partial(qualification),
    opportunityId: id,
    ...edit,
  }),
  "crm.growth.proof.save": object({
    ...partial(proof),
    opportunityId: id,
    title,
    url,
    ...edit,
  }),
  "crm.growth.feedback.save": object({
    ...partial(feedback),
    opportunityId: id,
    note: feedback.note,
    occurredOn: date,
    ...edit,
  }),
  "crm.growth.wrapup.save": object({
    ...partial(wrapup),
    projectId: id,
    ...edit,
  }),
  "crm.growth.expansion.save": object({
    ...partial(expansion),
    opportunityId: id,
    projectId: id,
    ...edit,
  }),
  "crm.growth.evidence.save": object({
    ...partial(evidence),
    ...target,
    field: title,
    value: evidence.value,
    sourceLabel: title,
    observedAt: instant,
    ...edit,
  }),
  "crm.growth.view.save": object({ ...view, ...edit }),
  "crm.growth.view.remove": object({
    id,
    expectedGrowthRevision: growthRevision,
    expectedRecordRevision: revision,
  }),
  "crm.growth.recommendation.refresh": object({
    expectedGrowthRevision: growthRevision,
  }),
  "crm.growth.recommendation.decide": object({
    id,
    expectedGrowthRevision: growthRevision,
    expectedRecordRevision: revision,
    status: z.enum(["Accepted", "Dismissed", "Snoozed"]),
    snoozedUntil: date.nullable().optional(),
    dispositionNote: note.optional(),
  }),
  "crm.growth.playbook.save": object({ ...playbook, ...edit }),
  "crm.growth.playbook.run": object({ expectedGrowthRevision: growthRevision }),
  "crm.growth.event.record": object({
    opportunityId: id,
    kind: z.enum(["created", "qualified", "decision"]),
    occurredAt: instant,
    lifecycle: z.enum(OPPORTUNITY_LIFECYCLES),
    stage: z.enum(OPPORTUNITY_STAGES),
    evidenceIds: ids.min(1),
    expectedGrowthRevision: growthRevision,
  }),
};

const exampleId = "REPLACE_WITH_RECORD_ID",
  base = { expectedGrowthRevision: 0 };
const examples: Record<keyof typeof growthSchemas, Record<string, unknown>> = {
  "crm.growth.qualification.save": {
    ...base,
    opportunityId: exampleId,
    problem: "Understand the client problem",
    disposition: "Undecided",
  },
  "crm.growth.proof.save": {
    ...base,
    opportunityId: exampleId,
    title: "Relevant case study",
    url: "https://example.test/case-study",
  },
  "crm.growth.feedback.save": {
    ...base,
    opportunityId: exampleId,
    note: "Buyer asked for a simpler first phase",
    occurredOn: "2026-11-05",
  },
  "crm.growth.wrapup.save": {
    ...base,
    projectId: exampleId,
    outcome: "Record the client outcome when known",
  },
  "crm.growth.expansion.save": {
    ...base,
    opportunityId: exampleId,
    projectId: "REPLACE_WITH_PROJECT_ID",
  },
  "crm.growth.evidence.save": {
    ...base,
    targetType: "organization",
    targetId: exampleId,
    field: "Business milestone",
    value: "Review the stated launch plan",
    sourceLabel: "Owner recorded note",
    observedAt: "2026-11-05T12:00:00.000Z",
  },
  "crm.growth.view.save": {
    ...base,
    name: "Decisions due",
    shared: false,
    filters: {
      ownerId: null,
      organizationId: null,
      lifecycle: "Active",
      disposition: null,
      sourceCategory: null,
      dueOnly: true,
      pastClients: false,
      needsQualification: false,
      hasIntroductions: false,
      query: "",
    },
  },
  "crm.growth.view.remove": {
    ...base,
    id: exampleId,
    expectedRecordRevision: 1,
  },
  "crm.growth.recommendation.refresh": base,
  "crm.growth.recommendation.decide": {
    ...base,
    id: exampleId,
    expectedRecordRevision: 1,
    status: "Dismissed",
    dispositionNote: "Not useful now",
  },
  "crm.growth.playbook.save": {
    ...base,
    kind: "Discovery brief",
    targetType: "opportunity",
    targetId: exampleId,
    dueAt: "2026-11-05T12:00:00.000Z",
    reason: "Prepare for the next recorded discovery conversation",
    budget: 1,
    enabled: true,
  },
  "crm.growth.playbook.run": base,
  "crm.growth.event.record": {
    ...base,
    opportunityId: exampleId,
    kind: "qualified",
    occurredAt: "2026-11-05T12:00:00.000Z",
    lifecycle: "Active",
    stage: "Discovery",
    evidenceIds: ["REPLACE_WITH_EVIDENCE_ID"],
  },
};
const descriptions: Record<keyof typeof growthSchemas, string> = {
  "crm.growth.qualification.save":
    "Save a studio qualification and decision plan",
  "crm.growth.proof.save": "Attach existing proof or an exact proposal link",
  "crm.growth.feedback.save": "Record proposal objections or decision feedback",
  "crm.growth.wrapup.save":
    "Record an engagement outcome and relationship milestone",
  "crm.growth.expansion.save":
    "Link an existing opportunity to its originating engagement",
  "crm.growth.evidence.save": "Persist a sourced observation with provenance",
  "crm.growth.view.save": "Save a named commercial review",
  "crm.growth.view.remove": "Remove your named commercial review",
  "crm.growth.recommendation.refresh":
    "Prepare bounded evidence-based relationship suggestions",
  "crm.growth.recommendation.decide":
    "Accept, dismiss, or snooze a suggestion for review",
  "crm.growth.playbook.save": "Schedule an opt-in bounded CRM review playbook",
  "crm.growth.playbook.run":
    "Run due CRM review playbooks within the daily suggestion budget",
  "crm.growth.event.record":
    "Record an evidenced historical commercial date without changing a deal stage",
};
export const growthCommandDefinitions = Object.fromEntries(
  Object.entries(growthSchemas).map(([name, schema]) => [
    name,
    {
      schema,
      description: descriptions[name as keyof typeof growthSchemas],
      example: examples[name as keyof typeof growthSchemas],
      notes: [
        "Active internal Partner with finance access only. Requires current expectedGrowthRevision and expectedRecordRevision on existing records. Preserves unknowns and recorded evidence. Suggestions do not send messages, move stages, authorize offers, or change fees.",
      ],
      agentAllowed: true,
    },
  ]),
) as {
  [K in keyof typeof growthSchemas]: {
    schema: (typeof growthSchemas)[K];
    description: string;
    example: Record<string, unknown>;
    notes: string[];
    agentAllowed: boolean;
  };
};
