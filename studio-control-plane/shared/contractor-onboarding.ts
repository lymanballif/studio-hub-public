export const CONTRACTOR_GUIDE_VERSION = 1 as const;
export const CONTRACTOR_SCHEMA_VERSION = 23;

export const CONTRACTOR_LESSONS = [
  {
    id: "find-work",
    title: "Find your work",
    description:
      "Your tasks are in My work. Projects gives you the brief, dates, files, and the wider context.",
    route: "work",
  },
  {
    id: "share-progress",
    title: "Keep the team informed",
    description:
      "Update your progress, report a blocker, and use project comments and attachments to share work.",
    route: "work",
  },
  {
    id: "submit-review",
    title: "Send work for review",
    description:
      "Submit a version with a working link and a question for your appointed reviewer. A status change is not an approval.",
    route: "work",
  },
  {
    id: "record-time",
    title: "Record your time",
    description:
      "Start from a task, stop when finished, switch work deliberately, and add or correct missed time.",
    route: "time",
  },
  {
    id: "finish-week",
    title: "Finish your week",
    description:
      "Check your hours, stop your timer, and submit the week. Returned weeks can be corrected and resubmitted.",
    route: "time",
  },
] as const;
export type ContractorLessonId = (typeof CONTRACTOR_LESSONS)[number]["id"];
export interface ContractorOnboardingRecord {
  personId: string;
  guideVersion: typeof CONTRACTOR_GUIDE_VERSION;
  startedAt: string | null;
  completedAt: string | null;
  dismissedAt: string | null;
  completedLessonIds: ContractorLessonId[];
  updatedAt: string;
}
export interface ContractorSupportContact {
  personId: string;
  name: string;
  email: string;
  needsReassignment: boolean;
}
export interface ContractorMilestone {
  personId: string;
  firstTimeLogged: boolean;
  firstWeekSubmitted: boolean;
}
export interface ContractorAccessFollowUp {
  id: string;
  personId: string;
  projectId: string;
  taskIds: string[];
  createdAt: string;
  createdBy: string;
}

export function contractorGuideComplete(
  record?: ContractorOnboardingRecord,
): boolean {
  return (
    !!record &&
    CONTRACTOR_LESSONS.every((lesson) =>
      record.completedLessonIds.includes(lesson.id),
    )
  );
}

/** Dismissal is independent of completion and can be resumed without losing lessons. */
export function contractorGuideTransition(
  record: ContractorOnboardingRecord,
  event: {
    action: "start" | "acknowledge" | "dismiss" | "resume";
    lessonId?: ContractorLessonId;
  },
  at: string,
): ContractorOnboardingRecord {
  const next = {
    ...record,
    completedLessonIds: [...record.completedLessonIds],
    updatedAt: at,
  };
  if (event.action === "dismiss") next.dismissedAt = at;
  else {
    next.startedAt ??= at;
    next.dismissedAt = null;
    if (event.lessonId && !next.completedLessonIds.includes(event.lessonId))
      next.completedLessonIds.push(event.lessonId);
    if (contractorGuideComplete(next)) next.completedAt ??= at;
  }
  return next;
}
