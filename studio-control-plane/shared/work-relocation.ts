export interface WorkRelocation {
  id: string;
  kind: "task" | "deliverable";
  recordId: string;
  taskIds: string[];
  fromProjectId: string;
  toProjectId: string;
  fromDeliverableIds: string[];
  toDeliverableId: string | null;
  timeEntryIds: string[];
  reviewIds: string[];
  coverageIds: string[];
  invoiceCoverageIds?: string[];
  actorId: string;
  recordedAt: string;
  reason: string;
}
