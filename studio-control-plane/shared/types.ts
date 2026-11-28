import type { CrmRecordsState } from "./crm-records.js";
import type { CrmGrowthState } from "./crm-growth.js";
import type {
  ContractorOnboardingRecord,
  ContractorSupportContact,
  ContractorMilestone,
  ContractorAccessFollowUp,
} from "./contractor-onboarding.js";
import type { FollowUpCompletion } from "./follow-ups.js";
import type { TimeOffRequest } from "./time-off.js";
import type { WorkRelocation } from "./work-relocation.js";
import type { ReferenceRegistry } from "../server/work-references.js";
import type {
  WorkAttribution,
  PendingTimeInterval,
  AttributionRevision,
} from "./work-attribution.js";
import type {
  Agreement,
  WorkCoverage,
  BillingObligation,
  InvoiceCoverage,
  ServicePeriod,
  EffortAllocation,
} from "./agreement-coverage.js";
import type { ClientTags } from "./client-segmentation.js";
import type { PersonalDetails } from "./person-details.js";
import type { Proposal } from "./proposals.js";
import type { Relationship, RateSettings } from "./person-rates.js";
import type { OfficeHours } from "./office-hours.js";
import type {
  MixtapeContributor,
  MixtapeRelease,
  MixtapeSettings,
} from "./mixtapes.js";
import type { GovernmentBid } from "./government-bids.js";
import type { Interaction, RelationshipSettings } from "./relationships.js";
import type { Contact, RelationshipFields } from "./crm.js";
export type Role = "Partner" | "Operations" | "Designer";
export type AssignmentStatus = "To do" | "In progress" | "In review" | "Done";
export type Audience = "studio" | "project" | "finance";
export interface Person {
  rateAsOf?: string;
  rateHistory?: import("./person-rates.js").DatedRate[];
  contractorContactId?: string | null;
  personalDetails?: PersonalDetails;
  id: string;
  name: string;
  initials: string;
  title: string;
  avatarUrl?: string;
  email?: string;
  active?: boolean;
  revision?: number;
  role: Role;
  financeAccess: boolean;
  type: "Employee" | "Contractor";
  color: string;
  weeklyCapacity: number | null;
  costRateCents?: number | null;
  relationship?: Relationship;
  rateSettings?: RateSettings;
  projectIds: string[];
}
export interface ClientContact {
  name: string;
  emails: string[];
  role: string;
  notes: string;
}
export interface Organization extends ClientTags, RelationshipFields {
  contactDetailsPrivate?: boolean;
  code?: string;
  primaryContactId?: string | null;
  avatarUrl?: string;
  logoUrl?: string;
  id: string;
  name: string;
  website?: string;
  industry: string;
  contactName: string;
  email: string;
  phoneNumber?: string;
  color: string;
  contacts?: ClientContact[];
  notes?: string;
  revision?: number;
}
export interface Opportunity extends ClientTags {
  closedOn?: string | null;
  sourceLinks?: SourceLink[];
  nextActionPrivate?: boolean;
  contactId?: string | null;
  referrerContactId?: string | null;
  boardOrder?: string;
  stageEnteredOn?: string | null;
  closeReason?: typeof import("./relationships.js").LOSS_REASONS[number] | null;
  closeNote?: string;
  confirmedContracted?: boolean;
  operationalReviewedBy?: string;
  operationalReviewedAt?: string;
  id: string;
  name: string;
  organizationId: string;
  ownerId: string | null;
  stage: "Unknown" | "Discovery" | "Scoping" | "Proposal out" | "Agreement";
  lifecycle: typeof import("./relationships.js").OPPORTUNITY_LIFECYCLES[number];
  valueCents?: number | null;
  probability?: number | null;
  currency: string;
  nextAction: string;
  nextActionDate: string | null;
  source: string;
  description: string;
  sharedDescription?: string;
  sharedNextAction?: string;
  revision: number;
  convertedProjectId?: string;
}
export interface WorkingLink {
  id: string;
  title: string;
  url: string;
  kind: "Figma" | "Document" | "Website" | "Folder" | "Other";
}
export interface ProjectProposalPlan {
  proposalId: string;
  proposalRevision: number;
  selection: { kind: "package" | "retainer"; id: string };
  scopeHash: string;
  phases: {
    sourcePhaseId: string | null;
    name: string;
    deliverableId: string;
    weeks: number | null;
    offsetWeeks: number;
    revisions: number | null;
  }[];
}
export interface Project {
  proposalPlan?: ProjectProposalPlan;
  activePhaseId?: string;
  paymentTerms?: import("./payment-terms.js").PaymentTerms;
  completionHistory?: {
    closedAt: string;
    closedBy: string;
    deliverables: Deliverable[];
  }[];
  billableByDefault?: boolean;
  removedAt?: string;
  statusBeforeRemoval?: "Active" | "On hold" | "Completed";
  reference?: string;
  operationalReviewedBy?: string;
  operationalReviewedAt?: string;
  operationalDescription?: string;
  operationalPurpose?: string;
  operationalDirection?: string;
  operationalBrief?: string;
  id: string;
  name: string;
  clientId: string;
  description: string;
  purpose: string;
  direction: string;
  phase: string;
  status: "Active" | "On hold" | "Completed";
  health: "On track" | "At risk" | "Needs attention";
  color: string;
  commercialOwnerId: string | null;
  creativeOwnerId: string | null;
  deliveryOwnerId: string | null;
  memberIds: string[];
  startDate?: string | null;
  agreedDate: string | null;
  forecastDate: string | null;
  feeCents?: number | null;
  baselineFeeCents?: number | null;
  currency: string;
  brief: string;
  links: WorkingLink[];
  revision: number;
  offerId?: string;
  opportunityId?: string;
}
export interface Obligation {
  id: string;
  label: string;
  satisfied: boolean;
  evidence: string;
}
export interface Deliverable {
  reference?: string;
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: "Not started" | "In progress" | "Delivered";
  dueDate: string | null;
  obligations: Obligation[];
  revision: number;
}
export interface TaskMention {
  personId: string;
  start: number;
  end: number;
}
export interface TaskAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  shared?: boolean;
}
export interface TaskComment {
  id: string;
  authorId: string;
  text: string;
  createdAt: string;
  mentions?: TaskMention[];
  attachments?: TaskAttachment[];
  reactions?: import("./comment-reactions.js").CommentReaction[];
}
export interface Assignment {
  unstaffedProposalHours?: number;
  reference?: string;
  id: string;
  boardOrder?: string;
  abandoned?: boolean;
  links?: WorkingLink[];
  comments?: TaskComment[];
  commentReads?: Record<string, string>;
  projectId: string;
  deliverableId: string;
  title: string;
  description: string;
  makerId: string;
  reviewerId: string | null;
  status: AssignmentStatus;
  dueDate: string | null;
  reviewDate?: string | null;
  estimatedHours: number | null;
  remainingHours: number | null;
  remainingUpdatedAt: string;
  blocker: string;
  version: number;
  revision: number;
}
export interface Review {
  id: string;
  assignmentId: string;
  projectId: string;
  reviewerId: string | null;
  submittedBy: string;
  version: number;
  artifactUrl: string;
  note: string;
  status: "Pending" | "Approved" | "Changes requested" | "Superseded";
  decisionNote: string;
  submittedAt: string;
  decidedAt: string | null;
}
export interface Source {
  history?: {
    version: number;
    title: string;
    content: string;
    occurredAt: string;
    changedBy: string;
    changedAt: string;
  }[];
  capture?: {
    providerExternalId: string;
    sourceEventId: string;
    receivedAt: string;
    meetingStartsAt: string | null;
    meetingEndsAt: string | null;
    referrer: string;
    campaign: Record<string, string>;
    recordId: string;
    revision: number;
    provider: import("./crm-capture.js").CrmCaptureProvider;
    direction: "inbound" | "outbound" | "unknown";
    meetingStatus: "scheduled" | "cancelled" | "completed" | null;
    contactId: string | null;
    opportunityId: string | null;
    interactionId: string | null;
  } /** Response-only marker; never accepted in stored source records. */;
  publishedUrl?: string;
  organizationId?: string | null;
  operationalReviewedBy?: string;
  operationalReviewedAt?: string;
  operationalTitle?: string;
  operationalContent?: string;
  id: string;
  projectId: string | null;
  title: string;
  kind: "Meeting" | "Document" | "Email" | "Note";
  provider: string;
  externalId: string;
  content: string;
  url: string;
  author: string;
  occurredAt: string;
  capturedAt: string;
  audience: Audience;
  version: number;
  availability: "Readable" | "Link only";
}
export interface TimeEdit {
  actorId: string;
  recordedAt: string;
  changes: Record<string, { before: unknown; after: unknown }>;
}
export interface RecordedInterval {
  start: string;
  end: string;
  timezone: string;
  date: string;
  hours: number;
}
export interface TimeEntry {
  legacyDurationCorrectionDetected?: true;
  sourceTimerId?: string;
  originalInterval?: RecordedInterval;
  intervalCorrections?: {
    previous: RecordedInterval;
    actorId: string;
    recordedAt: string;
    reason: string;
  }[];
  durationBasis?: "corrected";
  timesheetCell?: boolean;
  tags?: string[];
  billRateCents?: number | null;
  billCurrency?: string | null;
  costRateFallback?: boolean;
  importMetadata?: Record<string, unknown>;
  splitGroupId?: string;
  editHistory?: TimeEdit[];
  overlapOverride?: { actorId: string; recordedAt: string };
  displaySnapshot?: import("./work-attribution.js").TimeDisplaySnapshot;
  readOnlyHistory?: boolean;
  attribution?: WorkAttribution;
  attributionHistory?: AttributionRevision[];
  intervalStart?: string;
  intervalEnd?: string;
  intervalTimezone?: string;
  id: string;
  personId: string;
  projectId: string | null;
  assignmentId: string | null;
  phase?: string | null;
  deliverableId?: string | null;
  date: string;
  hours: number;
  note: string;
  billable: boolean;
  source: "Manual" | "Timer" | "Import";
  costRateCents?: number | null;
  revision: number;
  external?: ExternalRef;
}
export interface Timer {
  costRateFallback?: boolean;
  tags?: string[];
  billRateCents?: number | null;
  billCurrency?: string | null;
  external?: ExternalRef;
  importMetadata?: Record<string, unknown>;
  editHistory?: TimeEdit[];
  displaySnapshot?: import("./work-attribution.js").TimeDisplaySnapshot;
  readOnlyHistory?: boolean;
  attribution?: WorkAttribution;
  attributionHistory?: AttributionRevision[];
  intervalStart?: string;
  intervalEnd?: string;
  intervalTimezone?: string;
  id: string;
  personId: string;
  projectId: string | null;
  assignmentId: string | null;
  phase?: string | null;
  deliverableId?: string | null;
  note: string;
  billable: boolean;
  startedAt: string;
  timezone: string;
  costRateCents?: number | null;
}
export interface WeekReview {
  id: string;
  personId: string;
  weekStart: string;
  status: "Submitted" | "Approved" | "Returned";
  reason: string;
  updatedAt: string;
  reviewerId: string | null;
  administrativeFinalization?: {
    actorId: string;
    recordedAt: string;
    reason: string;
  };
  history?: {
    status: "Submitted" | "Approved" | "Returned";
    reason: string;
    updatedAt: string;
    reviewerId: string | null;
    administrativeFinalization?: {
      actorId: string;
      recordedAt: string;
      reason: string;
    };
  }[];
}
export interface Change {
  id: string;
  projectId: string;
  title: string;
  description: string;
  classification: "Included work" | "Additional scope" | "Correction";
  feeCents?: number;
  hours: number | null;
  requestedDate: string | null;
  status: "Proposed" | "Approved" | "Declined";
  sourceId: string | null;
  evidence: string;
  createdBy: string;
  approvedBy: string | null;
  createdAt: string;
}
export interface Offer {
  sourceLinks?: SourceLink[];
  supersedesOfferId?: string;
  proposalSource?: import("./proposal-offer.js").ProposalOfferSource;
  id: string;
  opportunityId: string;
  title: string;
  scope: string;
  feeCents?: number;
  currency: string;
  status: "Draft" | "Issued" | "Authorized";
  version: number;
  artifactText?: string;
  artifactHash?: string;
  issueEvidence: string;
  authorizationEvidence: string;
  authorizedBy: string | null;
  createdAt: string;
  issuedAt: string | null;
  authorizedAt: string | null;
}
export interface ExternalRef {
  provider: "quickbooks" | "mercury" | "toggl" | "granola";
  id: string;
  version: string;
}
export interface Invoice {
  id: string;
  projectId: string;
  number: string;
  amountCents: number;
  paidCents: number;
  issueDate: string;
  dueDate: string;
  status: "Draft" | "Issued" | "Paid" | "Void";
  source: string;
  currency?: string;
  issueEvidence?: string;
  revision?: number;
  voidedAt?: string | null;
  voidReason?: string;
  external?: ExternalRef;
}
export interface InvoicePayment {
  id: string;
  invoiceId: string;
  amountCents: number;
  date: string;
  reference: string;
  evidence: string;
  createdAt: string;
  recordedBy: string;
  reversedAt: string | null;
  reversalReason: string;
  external?: ExternalRef;
}
export interface RevenuePlan {
  year: number;
  currency: string;
  goalCents: number | null;
  projectBilling: { projectId: string; date: string }[];
  opportunityBilling: { opportunityId: string; date: string }[];
  updatedAt: string;
  updatedBy: string;
}
export interface StudioEvent {
  id: string;
  title: string;
  projectId: string | null;
  start: string;
  end: string;
  attendeeIds: string[];
  organizerId: string;
  location: string;
  notes: string;
  status: "Scheduled" | "Cancelled";
  allDay?: boolean;
}
export interface Activity {
  id: string;
  projectId: string | null;
  actorId: string;
  action: string;
  text: string;
  createdAt: string;
  audience: Audience;
}
export interface StudioState {
  migrationArchive?: {
    version: 1;
    entries: {
      kind: "linked-opportunity-category" | "legacy-company-email";
      ownerId: string;
      path: string;
      value: string;
    }[];
  };
  crmDirectoryAliases?: {
    kind: "contact" | "organization";
    canonicalId: string;
    duplicateId: string;
  }[];
  crmRecords?: CrmRecordsState;
  crmGrowth?: CrmGrowthState;
  timeReminders?: Record<
    string,
    { eightHours: boolean; endOfDay: string | null; noTime: boolean }
  >;
  timeFavorites?: Record<string, string[]>;
  timeSettings?: import("./time-settings.js").TimeSettings /** Imported source rows deleted in Helm. They outlive the trash so a later re-import does not bring them back. */;
  importTombstones?: {
    provider: "toggl";
    id: string;
    personId: string;
    deletedAt: string;
  }[];
  timeTrash?: {
    kind: "entry" | "timer";
    record: TimeEntry | Timer;
    deletedAt: string;
    deletedBy: string;
    priorOverlaps?: {
      id: string;
      intervalStart: string;
      intervalEnd: string;
    }[];
  }[];
  togglMappings?: {
    people: Record<string, string>;
    projects: Record<string, string | null>;
    tasks: Record<string, string | null>;
  };
  serverTime?: string;
  contractorOnboarding?: ContractorOnboardingRecord[];
  contractorSupportContact?: ContractorSupportContact;
  contractorMilestones?: ContractorMilestone[];
  contractorAccessFollowUps?: ContractorAccessFollowUp[];
  followUpCompletions?: FollowUpCompletion[];
  timeOff?: TimeOffRequest[];
  interactions?: Interaction[];
  relationshipSettings?: RelationshipSettings;
  officeHours?: OfficeHours;
  workRelocations?: WorkRelocation[];
  workReferenceRegistry?: ReferenceRegistry;
  agreements?: Agreement[];
  workCoverage?: WorkCoverage[];
  billingObligations?: BillingObligation[];
  invoiceCoverage?: InvoiceCoverage[];
  servicePeriods?: ServicePeriod[];
  effortAllocations?: EffortAllocation[];
  pendingTimeIntervals?: PendingTimeInterval[];
  contacts?: Contact[];
  mixtapeContributors?: MixtapeContributor[];
  mixtapeReleases?: MixtapeRelease[];
  mixtapeSettings?: MixtapeSettings;
  governmentBids?: GovernmentBid[];
  proposals?: Proposal[];
  confirmedEngagements?: ConfirmedEngagement[];
  contractReviewHolds?: Record<string, unknown>;
  operationalReviews?: OperationalReview[];
  schemaVersion?: number;
  revision: number;
  currentPersonId: string;
  demo: boolean;
  studio: {
    id?: string;
    name: string;
    timezone: string;
    currency: string;
    today: string /** Time dated on or before this studio date is closed (billed). No one can add, change or delete it until a finance Partner reopens it. */;
    timeLockedThrough?: string | null;
  };
  people: Person[];
  organizations: Organization[];
  opportunities: Opportunity[];
  projects: Project[];
  deliverables: Deliverable[];
  assignments: Assignment[];
  reviews: Review[];
  sources: Source[];
  timeEntries: TimeEntry[];
  timers: Timer[];
  weekReviews: WeekReview[];
  changes: Change[];
  offers: Offer[];
  invoices: Invoice[];
  invoicePayments?: InvoicePayment[];
  revenuePlans?: RevenuePlan[];
  events: StudioEvent[];
  activities: Activity[];
}
export interface ActionRequest {
  action: string;
  payload: Record<string, unknown>;
  expectedRevision: number;
  idempotencyKey: string;
}
export interface Receipt {
  id: string;
  action: string;
  revision: number;
  createdAt: string;
  result: Record<string, unknown>;
}
export interface ActionResponse {
  state: StudioState;
  receipt: Receipt;
}
export interface SessionResponse {
  authenticated: boolean;
  demo: boolean;
  person?: Pick<
    Person,
    "id" | "name" | "title" | "role" | "type" | "financeAccess"
  >;
  personas: Pick<
    Person,
    "id" | "name" | "title" | "role" | "type" | "financeAccess"
  >[];
}

export interface OperationalReview {
  collection:
    | "followUpCompletions"
    | "interactions"
    | "contacts"
    | "taskComments"
    | "personalDetails"
    | "studio"
    | "people"
    | "organizations"
    | "opportunities"
    | "projects"
    | "deliverables"
    | "assignments"
    | "reviews"
    | "sources"
    | "timeEntries"
    | "timers"
    | "weekReviews"
    | "changes"
    | "events"
    | "activities";
  recordId: string;
  sourceHash: string;
  fields: Record<string, string>;
  reviewedBy: string;
  reviewedAt: string;
  workflowFields?: string[];
  fieldReviews?: Record<string, { reviewedBy: string; reviewedAt: string }>;
}

export interface ConfirmedEngagement {
  id: string;
  engagementKey: string;
  organizationId: string;
  opportunityId: string;
  projectIds: string[];
  name: string;
  signedDate: string;
  routing: "Historical" | "Active client contract";
  workState: string;
  outcome: "Confirmed contracted";
  privateEvidence: Record<string, unknown>;
  sourceFileSha256: string;
  recordedBy: string;
  recordedAt: string;
  revision: number;
}

export interface SourceLink {
  id: string;
  version: number;
  title: string;
  content: string;
  url: string;
  linkedAt: string;
  linkedBy: string;
}
