import type { PreparedActionName } from "./ontology-actions.js";

export const agentWorkflowNames = [
  "project-risk",
  "intake-prepare",
  "apply-prepared",
  "project-agent",
  "project-plan-agent",
  "project-coordination",
  "delivery-prepare",
] as const;
export const agentSpecialistRoles = [
  "delivery",
  "review",
  "scheduling",
] as const;
export type AgentSpecialistRole = (typeof agentSpecialistRoles)[number];
export const agentSpecialistActions: Record<
  AgentSpecialistRole,
  readonly PreparedActionName[]
> = {
  delivery: ["deliverable.create", "deliverable.update", "assignment.create"],
  review: ["assignment.create", "assignment.update"],
  scheduling: [
    "project.update",
    "deliverable.update",
    "assignment.update",
    "assignment.move",
  ],
};
export type AgentWorkflowName = (typeof agentWorkflowNames)[number];
export interface AgentProviderPolicy {
  provider: "openrouter";
  models: string[];
  maxCalls: number;
  maxInputBytes: number;
  maxOutputTokens: number;
}
export interface AgentProviderUsage {
  calls: number;
  inputBytes: number;
  outputTokens: number;
}
export interface AgentProviderReservation {
  runId: string;
  provider: "openrouter";
  model: string;
  inputBytes: number;
  maxOutputTokens: number;
  callKey?: string;
}
export interface AgentProviderReport {
  summary: string;
  findings: { title: string; detail: string; evidenceIds: string[] }[];
  recommendations: string[];
  limitations: string[];
}
export interface AgentRunReport {
  runId: string;
  projectId: string;
  asOfRevision: number;
  provider: "openrouter";
  model: string;
  report: AgentProviderReport;
  usage?: { inputTokens?: number; outputTokens?: number; cost?: number };
}
export interface AgentGrantInput {
  name: string;
  projectIds: string[];
  workflows: AgentWorkflowName[];
  allowedActions: PreparedActionName[];
  expiresAt: string;
  maxRuns: number;
  maxSteps: number;
  maxDepth: number;
  providerPolicy?: AgentProviderPolicy;
}
/** Public metadata. Credentials and account-binding emails never belong here. */
export interface PublicGrant extends AgentGrantInput {
  id: string;
  parentId: string | null;
  rootId: string;
  ownerPersonId: string;
  depth: number;
  createdAt: string;
  revokedAt: string | null;
  usedRuns: number;
  usedSteps: number;
  providerCalls: number;
  providerUsage?: AgentProviderUsage;
}
export interface GrantReservation {
  runId: string;
  workflow: AgentWorkflowName;
  projectIds: string[];
  actions: PreparedActionName[];
  steps: number;
}
export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting-review"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "blocked"
  | "paused"
  | "uncertain";
export interface AgentRunError {
  code: string;
  message: string;
}
export interface AgentRunOutcome {
  kind: "project-risk" | "prepared" | "applied" | "project-agent";
  summary: string;
  projectId?: string;
  asOfRevision?: number;
  planId?: string;
  digest?: string;
  receiptId?: string;
  revision?: number;
}
/** Workflow-specific inputs are validated by the executable workflow registry. */
export interface AgentRunInput {
  grantId: string;
  workflow: AgentWorkflowName;
  input: unknown;
  requestKey: string;
}
export interface AgentRun {
  id: string;
  grantId: string;
  workflow: AgentWorkflowName;
  workflowVersion: number;
  status: AgentRunStatus;
  projectIds: string[];
  createdAt: string;
  updatedAt: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: AgentRunError;
  outcome?: AgentRunOutcome;
  toolProgress?: {
    turns: number;
    maxTurns: number;
    toolCalls: number;
    maxToolCalls: number;
    maxPlanSteps: number;
  };
  parentRunId?: string;
  coordination?: {
    specialists: {
      runId: string;
      role: AgentSpecialistRole;
      status: AgentRunStatus;
    }[];
    maxPlanSteps: number;
  };
}
export interface AgentRunStep {
  id: string;
  key: string;
  index: number;
  status: AgentRunStatus;
  attempts: number;
  startedAt?: string;
  finishedAt?: string;
  error?: AgentRunError;
}
export interface AgentRunEvent {
  id: string;
  type: string;
  createdAt: string;
  message: string;
}
export interface AgentRunDetail extends AgentRun {
  steps: AgentRunStep[];
  events: AgentRunEvent[];
}
