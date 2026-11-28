import type { AssistantForm } from "./assistant-form.js";
export const ASSISTANT_NATIVE_COMPONENT_KINDS = [
  "time-tracker",
  "package-approval",
] as const;
export const ASSISTANT_COMPONENT_KINDS = [
  ...ASSISTANT_NATIVE_COMPONENT_KINDS,
  "action-form",
] as const;
export type AssistantComponentKind = (typeof ASSISTANT_COMPONENT_KINDS)[number];
export type AssistantNativeComponentKind =
  (typeof ASSISTANT_NATIVE_COMPONENT_KINDS)[number];
export type AssistantComponent = (
  | {
      id: string;
      kind: "time-tracker";
      projectId: string | null;
      assignmentId: string | null;
      note: string;
    }
  | {
      id: string;
      kind: "package-approval";
      opportunityId: string | null;
      offerIds: string[];
      expectedRevision: number;
      evidence: string;
      request: string;
      route?: string;
    }
  | { id: string; kind: "action-form"; form: AssistantForm }
) & { selection?: { source: "jev" | "fallback"; confidence: number | null } };
