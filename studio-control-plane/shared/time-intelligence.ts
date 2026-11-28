import type { Project } from "./types.js";

export const JEV_TIME_MODEL = "typesafe/jev-1.13";
export const TIME_PHASES = [
  "Discovery",
  "Strategy",
  "Design",
  "Production",
  "Delivery",
  "Operations",
] as const;
export function timePhaseOptions(
  project?: Pick<Project, "phase">,
  savedPhase?: string | null,
): string[] {
  const values = [savedPhase, project?.phase, ...TIME_PHASES].filter(
    (value): value is string => Boolean(value?.trim()),
  );
  return values.filter(
    (value, index) =>
      values.findIndex((item) => item.toLowerCase() === value.toLowerCase()) ===
      index,
  );
}
export interface TimeIntelligenceStatus {
  configured: boolean;
  enabled: boolean;
  canManage: boolean;
  model: string;
  source: "stored" | "environment" | "none";
}
export interface TimeSelection {
  assignmentId?: string | null;
  taskReference?: string | null;
  projectId: string | null;
  clientId: string | null;
  phase: string | null;
  deliverableId: string | null;
}
export interface TimeSuggestionAlternative {
  assignmentId?: string | null;
  taskReference?: string | null;
  taskTitle?: string;
  projectId: string;
  clientId: string;
  projectName: string;
  clientName: string;
  probability: number;
}
export interface TimeSuggestionResponse {
  inputText: string;
  revision: number;
  model: string;
  status: "suggested" | "needs-selection" | "internal";
  selection: TimeSelection;
  confidence: number | null;
  alternatives: TimeSuggestionAlternative[];
  messages: string[];
}
