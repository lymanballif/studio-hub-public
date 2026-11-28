import type { Receipt } from "./types.js";

export const preparedActionNames = [
  "assignment.create",
  "assignment.update",
  "assignment.move",
  "deliverable.create",
  "deliverable.update",
  "project.update",
] as const;
export type PreparedActionName = (typeof preparedActionNames)[number];
export interface SymbolicReference {
  $ref: string;
}
export type PreparedInputValue =
  | string
  | number
  | boolean
  | null
  | PreparedInputValue[]
  | { [key: string]: PreparedInputValue };
export interface PreparedStepInput {
  key: string;
  action: PreparedActionName;
  payload: Record<string, PreparedInputValue>;
}
export interface PreparedStep extends PreparedStepInput {
  result: Record<string, unknown>;
}
export interface PreparedEffect {
  type: string;
  id: string;
  operation: "create" | "update";
  stepKey?: string;
  stepIndex?: number;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}
export interface PreparedChangeSet {
  id: string;
  digest: string;
  status: "prepared" | "applied";
  summary: string;
  createdAt: string;
  expiresAt: string;
  expectedRevision: number;
  steps: PreparedStep[];
  effects: PreparedEffect[];
  ontologyVersion: string;
  actionVersions: Record<string, number>;
  receipt?: Receipt;
  requiresHumanReview?: boolean;
}
