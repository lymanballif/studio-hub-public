import { effectiveCoverage } from "./agreement-coverage.js";
import type { StudioState, TimeEntry, Timer } from "./types.js";
export interface WorkAttribution {
  basis: "recorded" | "legacy-derived" | "correction";
  actorId: string | null;
  recordedAt: string | null;
  projectId: string | null;
  assignmentId: string | null;
  deliverableId: string | null;
  projectReference: string | null;
  taskReference: string | null;
  deliverableReference: string | null;
  projectName?: string;
  taskTitle?: string;
  deliverableTitle?: string;
  clientName?: string;
  clientCode?: string;
  coverageIds: string[];
  servicePeriodIds: string[];
}
export function captureAttribution(
  state: StudioState,
  target: Pick<Timer, "projectId" | "assignmentId" | "deliverableId"> & {
    date?: string;
  },
  actorId: string | null,
  recordedAt: string | null,
  basis: WorkAttribution["basis"] = "recorded",
): WorkAttribution {
  const p = state.projects.find((p) => p.id === target.projectId),
    t = state.assignments.find((t) => t.id === target.assignmentId),
    d = state.deliverables.find(
      (d) =>
        d.id ===
        (basis === "legacy-derived"
          ? target.deliverableId
          : (target.deliverableId ?? t?.deliverableId)),
    ),
    c = state.organizations.find((c) => c.id === p?.clientId);
  const links = t
    ? effectiveCoverage(state, t.id, target.date ?? state.studio.today)
    : (state.workCoverage ?? []).filter(
        (link) =>
          link.status === "confirmed" &&
          link.projectId === p?.id &&
          !link.taskId &&
          (d
            ? link.deliverableId === d.id || !link.deliverableId
            : !link.deliverableId),
      );
  const agreementIds = new Set(links.map((c) => c.agreementId));
  const servicePeriodIds =
    basis !== "legacy-derived" && target.date && agreementIds.size === 1
      ? (state.servicePeriods ?? [])
          .filter((period) => {
            if (
              !links.some(
                (c) =>
                  c.agreementId === period.agreementId &&
                  c.versionId === period.versionId,
              )
            )
              return false;
            const a = state.agreements?.find(
                (a) => a.id === period.agreementId,
              ),
              terms = a?.versions.find(
                (v) => v.id === period.versionId,
              )?.retainer;
            if (terms?.timezone !== state.studio.timezone) return false;
            const formatter = new Intl.DateTimeFormat("en-CA", {
                timeZone: terms.timezone,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }),
              start = formatter.format(new Date(period.start)),
              end = formatter.format(new Date(period.end)),
              clock = new Intl.DateTimeFormat("en-GB", {
                timeZone: terms.timezone,
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hourCycle: "h23",
              });
            return (
              (target.date! > start ||
                (target.date === start &&
                  clock.format(new Date(period.start)) === "00:00:00")) &&
              target.date! < end
            );
          })
          .map((p) => p.id)
      : [];
  return {
    basis,
    actorId,
    recordedAt,
    projectId: target.projectId,
    assignmentId: target.assignmentId,
    deliverableId: d?.id ?? null,
    projectReference: p?.reference ?? null,
    taskReference: t?.reference ?? null,
    deliverableReference: d?.reference ?? null,
    ...(basis !== "legacy-derived"
      ? {
          projectName: p?.name,
          taskTitle: t?.title,
          deliverableTitle: d?.title,
          clientName: c?.name,
          clientCode: c?.code,
        }
      : {}),
    coverageIds: links.map((link) => link.id),
    servicePeriodIds,
  };
}
export type TimerReviewReason =
  | "locked-week"
  | "long-running"
  | "invalid-clock"
  | "day-cap"
  | "access-removed"
  | "invalid-attribution"
  | "manager-recovery"
  | "offboarding";
export interface ReviewedTimeSegment {
  start: string;
  end: string;
  projectId?: string | null;
  assignmentId?: string | null;
  note?: string;
  billable?: boolean;
}
export interface CapturedWorkPublication {
  fields: { note?: string; phase?: string };
  reviewedBy: string;
  reviewedAt: string;
  workflowFields?: string[];
  fieldReviews?: Partial<
    Record<"note" | "phase", { reviewedBy: string; reviewedAt: string }>
  >;
}
export interface TimeDisplaySnapshot {
  projectName: string;
  taskTitle?: string;
  capturedAt: string | null;
}
export interface PendingTimeInterval {
  workPublication?: CapturedWorkPublication;
  reviewedTimezone?: string;
  reasonCode?: TimerReviewReason;
  requestedEventAt?: string;
  capturedAt?: string;
  capturedBy?: string;
  originalTimer?: Timer;
  reviewedSegments?: ReviewedTimeSegment[];
  id: string;
  timer: Timer;
  stoppedAt: string;
  portions: { date: string; hours: number }[];
  reason: string;
  status: "needs-review" | "needs-correction" | "posted" | "dismissed";
  entryIds: string[];
  resolvedBy?: string;
  resolvedAt?: string;
  resolutionReason?: string;
  capture?: {
    kind: "access-removal" | "legacy-access";
    actorId: string | null;
    observedAt: string | null;
    cutoffKnown: boolean;
    issue?: string;
  };
  originalCapture?: { timer: Timer; stoppedAt: string };
  corrections?: {
    timer: Timer;
    stoppedAt: string;
    actorId: string;
    recordedAt: string;
    reason: string;
  }[];
}
export interface AttributionRevision {
  previous: WorkAttribution;
  reason: string;
  actorId: string;
  recordedAt: string;
}
export function sameTimeTarget(
  a: Pick<Timer, "projectId" | "assignmentId" | "deliverableId">,
  b: Pick<TimeEntry, "projectId" | "assignmentId" | "deliverableId">,
) {
  return (
    a.projectId === b.projectId &&
    a.assignmentId === b.assignmentId &&
    (a.deliverableId ?? null) === (b.deliverableId ?? null)
  );
}
