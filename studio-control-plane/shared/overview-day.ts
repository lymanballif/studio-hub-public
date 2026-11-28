import { canApproveTimeOff, projectTimeOff } from "./time-off.js";
import { contactAttention, relationshipAttention } from "./relationships.js";
import { canAccessFinance } from "./permissions.js";
import { assignmentDecisions } from "./assignment-decisions.js";
import type { Person, StudioState } from "./types.js";

export type DayKind =
  | "review"
  | "review-plan"
  | "work"
  | "blocked"
  | "waiting"
  | "meeting"
  | "followup"
  | "scope"
  | "delivery"
  | "invoice"
  | "time"
  | "readiness";
export interface DayItem {
  id: string;
  kind: DayKind;
  title: string;
  detail: string;
  date: string | null;
  projectId?: string;
  clientId?: string;
  personId?: string;
  assignmentId?: string;
  nextAction?: string;
  reviewDate?: string | null;
  reason?: string;
  route: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  continues?: boolean;
  priority: number;
  period: "today" | "week" | "ongoing";
}

export function shiftedDay(day: string, offset: number) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
export function dayInZone(value: string | Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

/** A complete personal attention list from current permitted records, independent of chart filters. */
export function overviewDay(
  state: StudioState,
  person: Person,
  now = new Date(),
) {
  const today = state.studio.today;
  const weekEnd = shiftedDay(today, 6);
  const financial = canAccessFinance(person);
  const visible = state.projects.filter(
    (project) =>
      person.type !== "Contractor" || person.projectIds.includes(project.id),
  );
  const projects = new Map(visible.map((project) => [project.id, project]));
  const owned = new Set(
    visible
      .filter((project) =>
        [
          project.deliveryOwnerId,
          project.creativeOwnerId,
          project.commercialOwnerId,
        ].includes(person.id),
      )
      .map((project) => project.id),
  );
  const items: DayItem[] = [];
  const add = (item: Omit<DayItem, "period">, immediate = false) => {
    if (item.projectId && !projects.has(item.projectId)) return;
    if (!immediate && item.date && item.date > weekEnd) return;
    items.push({
      ...item,
      clientId:
        item.clientId ??
        (item.projectId ? projects.get(item.projectId)?.clientId : undefined),
      period:
        immediate || (item.date !== null && item.date <= today)
          ? "today"
          : item.date
            ? "week"
            : "ongoing",
    });
  };

  for (const task of state.assignments) {
    if (
      task.abandoned ||
      task.status === "Done" ||
      !projects.has(task.projectId)
    )
      continue;
    const decision = assignmentDecisions(state, person, task);
    const base = {
      id: `task:${task.id}`,
      title: task.title,
      date: task.dueDate,
      projectId: task.projectId,
      assignmentId: task.id,
      route: "work",
      reviewDate: task.reviewDate,
    };
    if (decision.canReview && decision.currentReview) {
      add(
        {
          ...base,
          kind: "review",
          personId: decision.currentReview.submittedBy,
          detail:
            `Version ${decision.currentReview.version} is waiting for your decision. ${decision.currentReview.note}`.trim(),
          priority: task.reviewDate && task.reviewDate <= today ? 1 : 4,
        },
        true,
      );
    } else if (
      task.blocker &&
      (task.makerId === person.id || owned.has(task.projectId))
    ) {
      add(
        {
          ...base,
          kind: "blocked",
          personId: task.makerId,
          detail: task.blocker,
          priority: task.dueDate && task.dueDate <= today ? 0.5 : 2,
        },
        true,
      );
    } else if (task.makerId === person.id) {
      const waiting = task.status === "In review";
      add(
        {
          ...base,
          kind: waiting ? "waiting" : "work",
          personId: waiting ? (task.reviewerId ?? undefined) : undefined,
          detail: waiting
            ? "Your current submission is waiting for its appointed reviewer."
            : task.description,
          priority: waiting
            ? 7
            : task.dueDate && task.dueDate < today
              ? 1
              : task.dueDate === today
                ? 2
                : 4,
        },
        waiting || task.status === "In progress",
      );
    }
    if (
      !decision.canReview &&
      task.reviewDate &&
      task.reviewDate >= today &&
      (task.makerId === person.id || task.reviewerId === person.id)
    ) {
      add({
        ...base,
        id: `planned-review:${task.id}`,
        kind: "review-plan",
        date: task.reviewDate,
        detail:
          "A planned review date, separate from the task deadline. Submission and approval remain separate steps.",
        priority: task.reviewDate === today ? 2 : 4,
      });
    }
  }

  for (const event of state.events) {
    if (event.status !== "Scheduled" || !event.attendeeIds.includes(person.id))
      continue;
    if (event.projectId && !projects.has(event.projectId)) continue;
    const startDay = dayInZone(event.start, state.studio.timezone);
    const lastDay = dayInZone(
      new Date(new Date(event.end).getTime() - 1),
      state.studio.timezone,
    );
    if (lastDay < today || startDay > weekEnd) continue;
    const date = startDay < today ? today : startDay;
    // Keep today's earlier events visible in the agenda, with their actual time.
    add({
      id: `event:${event.id}`,
      kind: "meeting",
      title: event.title,
      detail: [event.notes, event.location].filter(Boolean).join("\n"),
      date,
      projectId: event.projectId ?? undefined,
      personId: event.organizerId,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      continues: startDay < today,
      route: "calendar",
      priority:
        new Date(event.end) > now
          ? new Date(event.start).getTime() - now.getTime() <= 30 * 60000 &&
            !event.allDay
            ? 0
            : 3
          : 8,
    });
  }

  if (person.type !== "Contractor") {
    for (const company of state.organizations.filter(
      (o) => o.relationshipOwnerId === person.id,
    )) {
      if (company.nextFollowUpOn)
        add({
          id: `company-followup:${company.id}`,
          kind: "followup",
          title: company.name,
          detail: company.nextFollowUp || "Relationship follow-up",
          nextAction: company.nextFollowUp,
          date: company.nextFollowUpOn,
          clientId: company.id,
          route: `companies/${company.id}`,
          priority: 3,
        });
      const reasons = relationshipAttention(state, company).filter(
        (reason) =>
          reason !== "Overdue follow-up" &&
          reason !== "Opportunity needs a date",
      );
      if (reasons.length)
        add(
          {
            id: `company-attention:${company.id}`,
            kind: "readiness",
            title: company.name,
            detail: reasons.join(" · "),
            date: null,
            clientId: company.id,
            route: `companies/${company.id}`,
            priority: 5,
          },
          true,
        );
    }
    for (const contact of (state.contacts ?? []).filter(
      (c) => c.relationshipOwnerId === person.id,
    )) {
      if (contact.nextFollowUpOn)
        add({
          id: `contact-followup:${contact.id}`,
          kind: "followup",
          title: contact.name,
          detail: contact.nextFollowUp || "Relationship follow-up",
          nextAction: contact.nextFollowUp,
          date: contact.nextFollowUpOn,
          route: `contacts/${contact.id}`,
          priority: 3,
        });
      const reasons = contactAttention(state, contact).filter(
        (reason) => reason !== "Overdue follow-up",
      );
      if (reasons.length)
        add(
          {
            id: `contact-attention:${contact.id}`,
            kind: "readiness",
            title: contact.name,
            detail: reasons.join(" · "),
            date: null,
            route: `contacts/${contact.id}`,
            priority: 5,
          },
          true,
        );
    }
    for (const opportunity of state.opportunities.filter(
      (item) => item.lifecycle === "Active" && item.ownerId === person.id,
    )) {
      add(
        {
          id: `opportunity:${opportunity.id}`,
          kind: "followup",
          title: opportunity.name,
          detail:
            opportunity.nextAction ||
            "Record the next action for this opportunity.",
          nextAction: opportunity.nextAction,
          date: opportunity.nextActionDate,
          clientId: opportunity.organizationId,
          route: "pipeline",
          priority: 3,
        },
        !opportunity.nextActionDate,
      );
    }
    for (const change of state.changes.filter(
      (item) => item.status === "Proposed" && owned.has(item.projectId),
    )) {
      add(
        {
          id: `change:${change.id}`,
          kind: "scope",
          title: change.title,
          detail: `${change.description}\n${change.evidence}`.trim(),
          date: change.requestedDate,
          projectId: change.projectId,
          personId: change.createdBy,
          route: `projects/${change.projectId}`,
          priority: 3,
        },
        true,
      );
    }
    for (const deliverable of state.deliverables.filter(
      (item) => item.status !== "Delivered" && owned.has(item.projectId),
    )) {
      const outstanding = deliverable.obligations.filter(
        (item) => !item.satisfied,
      );
      add({
        id: `deliverable:${deliverable.id}`,
        kind: "delivery",
        title: deliverable.title,
        detail: outstanding.length
          ? `Still needed: ${outstanding.map((item) => item.label).join("; ")}.`
          : "Review the delivery and record its handoff.",
        date: deliverable.dueDate,
        projectId: deliverable.projectId,
        route: `projects/${deliverable.projectId}`,
        priority: 5,
      });
    }
    for (const project of visible.filter(
      (item) => owned.has(item.id) && item.status === "Active",
    )) {
      const gaps = [
        !project.creativeOwnerId && "a creative owner",
        !project.deliveryOwnerId && "a delivery owner",
        !project.commercialOwnerId && "a commercial owner",
        !project.direction.trim() && "confirmed direction",
      ].filter(Boolean);
      if (gaps.length)
        add(
          {
            id: `readiness:${project.id}`,
            kind: "readiness",
            title: project.name,
            detail: `This project needs ${gaps.join(", ")}.`,
            reason: `needs ${gaps.join(", ")}`,
            date: null,
            projectId: project.id,
            route: `projects/${project.id}`,
            priority: 6,
          },
          true,
        );
      if (
        project.agreedDate &&
        project.forecastDate &&
        project.forecastDate > project.agreedDate
      )
        add(
          {
            id: `forecast:${project.id}`,
            kind: "readiness",
            title: project.name,
            reason: `has a forecast later than its agreed date`,
            detail: `The current forecast is ${project.forecastDate}; the agreed date remains ${project.agreedDate}. Review the plan and the commitment.`,
            date: project.agreedDate,
            projectId: project.id,
            route: `projects/${project.id}`,
            priority: 2,
          },
          true,
        );
    }
  }

  if (financial)
    for (const invoice of state.invoices) {
      if (
        invoice.status !== "Issued" ||
        invoice.paidCents >= invoice.amountCents ||
        !projects.has(invoice.projectId)
      )
        continue;
      const currency =
        invoice.currency ?? projects.get(invoice.projectId)!.currency;
      add({
        id: `invoice:${invoice.id}`,
        kind: "invoice",
        title: `Invoice ${invoice.number}`,
        detail: `${new Intl.NumberFormat("en-US", { style: "currency", currency }).format((invoice.amountCents - invoice.paidCents) / 100)} remains outstanding. Due ${invoice.dueDate}.`,
        date: invoice.dueDate,
        projectId: invoice.projectId,
        route: "finance",
        priority: invoice.dueDate < today ? 2 : 5,
      });
    }
  for (const timer of state.timers.filter(
    (item) =>
      item.personId === person.id &&
      (!item.projectId || projects.has(item.projectId)),
  ))
    add(
      {
        id: `timer:${timer.id}`,
        kind: "time",
        title: "Your timer is running",
        detail:
          timer.note ||
          "Check the timer and save the recorded work when you finish.",
        date: today,
        projectId: timer.projectId ?? undefined,
        route: "time",
        priority: 6,
      },
      true,
    );
  for (const week of state.weekReviews.filter(
    (item) => item.personId === person.id && item.status === "Returned",
  ))
    add(
      {
        id: `time:${week.weekStart}`,
        kind: "time",
        title: "Your time needs a correction",
        detail:
          week.reason || "Review the returned week before submitting it again.",
        date: week.weekStart,
        route: "time",
        priority: 4,
      },
      true,
    );

  const timeOff = projectTimeOff(state.timeOff, person),
    pendingTimeOff = timeOff.filter(
      (r) => r.status === "Pending" && canApproveTimeOff(person, r),
    );
  if (pendingTimeOff.length)
    add(
      {
        id: "time-off:review",
        kind: "review",
        title: `${pendingTimeOff.length} time off request${pendingTimeOff.length === 1 ? "" : "s"} to review`,
        detail: "Review the dates and team schedule.",
        date: null,
        route: "time-off",
        priority: 3,
      },
      true,
    );
  for (const r of timeOff.filter(
    (r) => r.personId === person.id && r.status === "Declined",
  ))
    add(
      {
        id: `time-off:${r.id}`,
        kind: "time",
        title: "Your time off request was declined",
        detail: "Open your request to read the reason.",
        date: null,
        route: `time-off/${r.id}`,
        priority: 4,
      },
      true,
    );

  items.sort(
    (a, b) =>
      a.priority - b.priority ||
      (a.date ?? "9999").localeCompare(b.date ?? "9999") ||
      (a.start ?? "").localeCompare(b.start ?? "") ||
      a.id.localeCompare(b.id),
  );
  const days = Array.from({ length: 7 }, (_, index) =>
    shiftedDay(today, index - 7),
  );
  const recordedTime = days.map((date) => ({
    date,
    hours: state.timeEntries
      .filter(
        (entry) =>
          entry.personId === person.id &&
          entry.date === date &&
          (!entry.projectId || projects.has(entry.projectId)),
      )
      .reduce((sum, entry) => sum + entry.hours, 0),
  }));
  return {
    today,
    weekEnd,
    items,
    todayItems: items.filter((item) => item.period === "today"),
    weekItems: items.filter((item) => item.period === "week"),
    ongoingItems: items.filter((item) => item.period === "ongoing"),
    recordedTime,
  };
}
