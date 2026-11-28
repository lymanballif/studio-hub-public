import type { PreparedEffect } from "./ontology-actions.js";
import type { AssistantComponent } from "./assistant-components.js";

/** Contract between the Helm assistant route and the agent box. */
export const ASSISTANT_DEFAULT_MODEL = "openai/gpt-5.6-luna";
export const ASSISTANT_VIEW_MODEL = "typesafe/jev-1.13";
export const ASSISTANT_HISTORY_LIMIT = 20;
export const ASSISTANT_MESSAGE_LIMIT = 4000;

export interface AssistantTurn {
  role: "user" | "assistant";
  content: string;
}
export const ASSISTANT_QUICK_ACTIONS = [
  "my-work",
  "week-time",
  "project-status",
  "team-capacity",
  "finance-summary",
] as const;
export type AssistantQuickAction = (typeof ASSISTANT_QUICK_ACTIONS)[number];
/** `lookup` is the instant lookup the composer already previewed; the server checks it against the person's options and skips its own routing call. */
export type AssistantRequest =
  | {
      message: string;
      history: AssistantTurn[];
      route?: string;
      lookup?: AssistantLookup;
      requestKey?: string;
    }
  | { quickAction: AssistantQuickAction; route?: string };

/** Fixed lookups an answer can start from. The server builds every argument; a lookup key carries no record data. */
export const ASSISTANT_LOOKUPS = [
  "my_day",
  "overdue",
  "team_capacity",
  "hours_by_project",
  "hours_by_person",
  "calendar_week",
  "pipeline",
  "work_by_project",
  "finance_status",
  "this_project",
  "this_client",
] as const;
export type AssistantLookup = (typeof ASSISTANT_LOOKUPS)[number];
export const ASSISTANT_LOOKUP_META: Record<
  AssistantLookup,
  { label: string; example: string }
> = {
  my_day: { label: "Your day", example: "What should I focus on today?" },
  overdue: {
    label: "Overdue work",
    example: "What is overdue, and who owns it?",
  },
  team_capacity: {
    label: "Team capacity",
    example: "Is anyone on the team overloaded?",
  },
  hours_by_project: {
    label: "Hours by project",
    example: "How many hours did we log by project?",
  },
  hours_by_person: {
    label: "Hours by person",
    example: "How many hours has each person logged?",
  },
  calendar_week: {
    label: "This week’s calendar",
    example: "What is on the calendar this week?",
  },
  pipeline: {
    label: "Pipeline",
    example: "Which opportunities need a next step?",
  },
  work_by_project: {
    label: "Work by project",
    example: "Which projects carry the most open work?",
  },
  finance_status: {
    label: "Invoices",
    example: "How much is outstanding on invoices?",
  },
  this_project: {
    label: "This project",
    example: "How is this project doing?",
  },
  this_client: {
    label: "This client",
    example: "What are we doing for this client?",
  },
};

/** What the composer shows while the person types. Probabilities cover only the lookups this person may use on this page. */
export interface AssistantIntent {
  text: string;
  source: "jev" | "offline" | "chosen";
  choice: AssistantLookup | null;
  confidence: number;
  probabilities: Partial<Record<AssistantLookup | "none", number>>;
  preview?: {
    lookup: AssistantLookup;
    views: AssistantView[];
    selection: AssistantViewSelection;
  };
}

/** A navigable studio record. The browser opens it; the model never supplies a URL. */
export interface AssistantRecordLink {
  kind: "project" | "assignment" | "client" | "person" | "page";
  id: string;
}

export interface AssistantColumn {
  key: string;
  label: string;
  numeric?: boolean;
}
export type AssistantCell = string | number | boolean | null;
export interface AssistantRow {
  key: string;
  cells: Record<string, AssistantCell>;
  link?: AssistantRecordLink;
}

export interface AssistantMetric {
  label: string;
  value: number;
  decimals?: number;
  suffix?: string;
  context: string;
}

/** Views are built by the server from tool results, never from model-written markup. */
export type AssistantView = (
  | {
      id: string;
      kind: "table";
      title: string;
      columns: AssistantColumn[];
      rows: AssistantRow[];
      truncated: boolean;
    }
  | {
      id: string;
      kind: "bar-chart";
      title: string;
      period: string;
      unit: string;
      valueLabel: string;
      categoryLabel: string;
      data: { key: string; label: string; axisLabel?: string; value: number }[];
    }
  | { id: string; kind: "metrics"; title: string; metrics: AssistantMetric[] }
  | {
      id: string;
      kind: "gauge";
      title: string;
      value: number;
      max: number;
      label: string;
      detail: string;
    }
  | {
      id: string;
      kind: "records";
      title: string;
      records: {
        key: string;
        title: string;
        subtitle: string;
        badge?: string;
        link: AssistantRecordLink;
      }[];
    }
) & { datasetId?: string };

/** A validated command the person may perform from the agent box. Nothing is saved until they confirm. */
export interface AssistantProposal {
  id: string;
  action: string;
  summary: string;
  payload: Record<string, unknown>;
  fields: { label: string; value: string }[];
  expectedRevision: number;
}

/** Server-owned reviewed effects; command payloads stay in the saved change set. */
export interface AssistantChangeSet {
  id: string;
  digest: string;
  status: "prepared" | "applied";
  summary: string;
  createdAt: string;
  expiresAt: string;
  expectedRevision: number;
  stepCount: number;
  effects: PreparedEffect[];
}

export interface AssistantViewSelection {
  viewId: string | null;
  source: "jev" | "fallback";
  confidence: number | null;
}

export interface AssistantResponse {
  reply: string;
  views: AssistantView[];
  selection: AssistantViewSelection;
  proposals: AssistantProposal[];
  /** Successful writes, generated from the persisted command receipt. */
  executions?: {
    action: string;
    summary: string;
    receiptId: string;
    revision: number;
    result: Record<string, unknown>;
  }[];
  components?: AssistantComponent[];
  changeSets?: AssistantChangeSet[];
  steps: string[];
  model: string;
  revision: number;
  requestId?: string;
  /** Record names found in the reply, resolved to records the person can open. */
  mentions?: { text: string; link: AssistantRecordLink }[];
  /** Short questions the person might ask next. */
  suggestions?: string[];
  timings?: {
    totalMs: number;
    chatMs: number;
    toolMs: number;
    selectionMs: number;
    rounds: number;
    lookupMs?: number;
    previewMs?: number;
    firstTextMs?: number;
  };
}

export interface AssistantStatus {
  commands?: { name: string; description: string }[];
  enabled: boolean;
  model: string;
  viewModel: string;
  reason?: string;
  quickActions?: AssistantQuickAction[];
}
