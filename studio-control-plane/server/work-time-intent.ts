import { randomUUID } from "node:crypto";
import type { StudioState } from "../shared/types.js";
import type { AssistantResponse } from "../shared/assistant.js";
import {
  parseReferences,
  resolveWork,
  fullWorkLabel,
} from "../shared/work-references.js";
import { parseTimeDuration } from "../shared/time-language.js";
import { defaultBillable } from "../shared/time-settings.js";
import {
  effectiveCoverage,
  taskBillingRelationships,
} from "../shared/agreement-coverage.js";
export function referenceTimeIntent(
  state: StudioState,
  message: string,
  aliases: Record<string, string> = {},
  actorId?: string,
): AssistantResponse | null {
  if (!parseReferences(message).length) return null;
  const start =
      /^\s*(?:please\s+)?start\s+(?:timing|(?:(?:a|the)\s+)?timer)\b/i.test(
        message,
      ),
    stop = /^\s*(?:please\s+)?stop\s+(?:my\s+|the\s+)?timer\b/i.test(message),
    switching = /^\s*(?:please\s+)?switch\s+(?:my\s+|the\s+)?timer\b/i.test(
      message,
    ),
    log = /^\s*(?:please\s+)?(?:log|record)\b/i.test(message);
  if (
    !start &&
    !stop &&
    !switching &&
    !log &&
    !/\bagreement\b|\binvoic(?:e|ed|ing)\b/i.test(message)
  )
    return null;
  const resolution = resolveWork(state, message, { kind: "task", aliases }),
    base = {
      views: [],
      selection: {
        viewId: null,
        source: "fallback" as const,
        confidence: null,
      },
      proposals: [],
      steps: ["resolve_work"],
      model: "deterministic",
      revision: state.revision,
    };
  if (resolution.status !== "resolved") {
    const candidates = resolution.candidates
      .map((c) => fullWorkLabel(c))
      .join("\n");
    return {
      ...base,
      reply:
        resolution.status === "context_mismatch"
          ? `The reference has different current context. Choose the intended work before saving.\n${candidates}`
          : candidates
            ? `Choose the intended task:\n${candidates}`
            : "No matching task is available.",
    };
  }
  const row = resolution.candidates[0]!,
    task = state.assignments.find((t) => t.id === row.id)!;
  if (/\bagreement\b|\binvoic(?:e|ed|ing)\b/i.test(message)) {
    if (!state.agreements) return { ...base, reply: fullWorkLabel(row) };
    const coverage = effectiveCoverage(state, task.id),
      billing = taskBillingRelationships(state, task.id);
    return {
      ...base,
      reply: [
        fullWorkLabel(row),
        ...coverage.map((c) => {
          const a = state.agreements!.find((a) => a.id === c.agreementId),
            v = a?.versions.find((v) => v.id === c.versionId);
          return `${a?.title} · ${a?.reference} · approved version ${v?.version}`;
        }),
        ...billing.map(
          (b) => `${b.label}: ${b.invoice?.number} · ${b.invoice?.status}`,
        ),
        ...(!coverage.length ? ["Agreement coverage unresolved."] : []),
        ...(!billing.length ? ["No verified billing link."] : []),
      ].join("\n"),
    };
  }
  const billable = defaultBillable(state, task.projectId),
    note =
      message.match(/(?:\bnote\s*:\s*|\s[—–]\s*)(.+)$/i)?.[1]?.trim() ||
      task.title,
    timer = actorId
      ? state.timers.find((t) => t.personId === actorId)
      : undefined;
  let action = "",
    payload: Record<string, unknown> = {},
    summary = "";
  if (stop) {
    if (!timer || timer.assignmentId !== task.id)
      return {
        ...base,
        reply: "No running timer matches this task. Your time has not changed.",
      };
    action = "timer.stop";
    payload = { id: timer.id };
    summary = `Stop timing ${fullWorkLabel(row)}`;
  } else if (switching || (start && timer)) {
    if (!timer)
      return {
        ...base,
        reply: "No timer is running to switch. Your time has not changed.",
      };
    action = "timer.switch";
    payload = {
      id: timer.id,
      projectId: task.projectId,
      assignmentId: task.id,
      note,
      billable,
      timezone: state.studio.timezone,
    };
    summary = `Switch to ${fullWorkLabel(row)} · ${billable ? "billable" : "non-billable"}`;
  } else if (start) {
    action = "timer.start";
    payload = {
      projectId: task.projectId,
      assignmentId: task.id,
      note,
      billable,
      timezone: state.studio.timezone,
    };
    summary = `Start timing ${fullWorkLabel(row)} · ${billable ? "billable" : "non-billable"}`;
  } else if (log) {
    const duration = message
        .match(/^\s*(?:please\s+)?(?:log|record)\s+(.+?)\s+(?:on|for)\s+/i)?.[1]
        ?.replace(/\s+(?:today|yesterday|\d{4}-\d{2}-\d{2})$/i, ""),
      hours = duration ? parseTimeDuration(duration) : null;
    if (hours === null)
      return {
        ...base,
        reply: `Choose an explicit duration for ${fullWorkLabel(row)}, such as 90 minutes. Your time has not changed.`,
      };
    let date = state.studio.today;
    const explicit = message.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
    if (explicit) date = explicit;
    else if (/\byesterday\b/i.test(message)) {
      const d = new Date(date + "T12:00:00Z");
      d.setUTCDate(d.getUTCDate() - 1);
      date = d.toISOString().slice(0, 10);
    } else if (!/\btoday\b/i.test(message))
      return {
        ...base,
        reply: `Choose the date for ${hours} hours on ${fullWorkLabel(row)}. Your time has not changed.`,
      };
    if (/\b(?:tomorrow|last\s+\w+|UTC|GMT|[A-Z]{2,4}T)\b/.test(message))
      return {
        ...base,
        reply:
          "Choose an unambiguous calendar date in the studio timezone before logging this time.",
      };
    action = "time.create";
    payload = {
      projectId: task.projectId,
      assignmentId: task.id,
      deliverableId: task.deliverableId,
      date,
      hours,
      note,
      billable,
    };
    summary = `Log ${Number(hours.toFixed(2))}h on ${fullWorkLabel(row)} · ${date} (${state.studio.timezone}) · ${billable ? "billable" : "non-billable"}`;
  }
  if (!action) return null;
  return {
    ...base,
    reply: "Review the work, date and billability before confirming.",
    proposals: [
      {
        id: randomUUID(),
        action,
        payload,
        summary,
        fields: [
          { label: "Work", value: fullWorkLabel(row) },
          ...(action === "timer.stop"
            ? []
            : [{ label: "Billable", value: billable ? "Yes" : "No" }]),
          ...(payload.date
            ? [
                {
                  label: "Date",
                  value: `${payload.date} (${state.studio.timezone})`,
                },
                { label: "Hours", value: String(payload.hours) },
              ]
            : []),
        ],
        expectedRevision: state.revision,
      },
    ],
  };
}
