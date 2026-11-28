/** Presentation only: the underlying record titles, notes and next actions stay intact. */
const compact = (text: string) => text.replace(/\s+/gu, " ").trim();

export function briefingTitle(kind: string, title: string, client?: string) {
  if (kind === "followup") {
    // A company name is already a useful label; don't repeat its CRM opportunity name.
    const name = (compact(client ?? "") || compact(title)).replace(
      /\.{2,}$/u,
      ".",
    );
    return !client?.trim() && /\blead$/iu.test(name)
      ? name
      : `${name || "This"} lead`;
  }
  return compact(title)
    .replace(/[.!?…]+$/u, "")
    .trim();
}

export function briefingSentence(text: string) {
  const value = compact(text).replace(/\.{2,}(?=[”"')]*$)/u, ".");
  return /[.!?…][”"')]*$/u.test(value) ? value : `${value}.`;
}

export type BriefingWording = {
  kind: string;
  title: string;
  client?: string;
  nextAction?: string;
  dateLabel?: string;
  reason?: string;
  overdue?: boolean;
  reviewDateLabel?: string;
  person?: string;
  timeLabel?: string;
  allDay?: boolean;
  continues?: boolean;
};

export function leadBriefingText({
  title,
  nextAction,
  dateLabel,
}: BriefingWording) {
  const action = nextAction?.trim();
  if (!action) return `${title} needs a next step.`;
  const when = dateLabel ? ` (${dateLabel})` : "";
  // Free-form CRM notes can contain paragraphs or several instructions. The record
  // disclosure keeps them available without turning the overview into a notes dump.
  if (
    action.length > 160 ||
    action.split(/\s+/u).length > 24 ||
    /[\n\r;]/u.test(action)
  ) {
    return `${title} has a next step recorded${when}.`;
  }
  return briefingSentence(`${title}${when}: ${action}`);
}

export function fallbackBriefingText(signal: BriefingWording) {
  if (signal.kind === "followup") return leadBriefingText(signal);
  const client = compact(signal.client ?? "");
  const clientPattern = client.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionsClient =
    client &&
    new RegExp(
      `(?:^|[^\\p{L}\\p{N}])${clientPattern}(?=$|[^\\p{L}\\p{N}])`,
      "iu",
    ).test(signal.title);
  const subject = `${signal.title}${client && !mentionsClient ? ` for ${client}` : ""}`;
  const when = signal.dateLabel
    ? ` ${["today", "tomorrow", "yesterday"].includes(signal.dateLabel) ? signal.dateLabel : `for ${signal.dateLabel}`}`
    : "";
  switch (signal.kind) {
    case "blocked":
      return briefingSentence(
        `${subject} is blocked${signal.reason ? `. ${signal.reason}` : ""}`,
      );
    case "review":
      return briefingSentence(
        `${subject} is waiting for your review${signal.reviewDateLabel ? `. A review is planned for ${signal.reviewDateLabel}` : ""}`,
      );
    case "review-plan":
      return briefingSentence(
        `A review of ${subject} is planned${signal.dateLabel ? ` for ${signal.dateLabel}` : ""}`,
      );
    case "waiting":
      return briefingSentence(
        `${subject} is with ${compact(signal.person ?? "") || "its appointed reviewer"} for review`,
      );
    case "meeting": {
      if (signal.continues)
        return briefingSentence(`${subject} continues today`);
      const date = signal.dateLabel
        ? ` ${["today", "tomorrow", "yesterday"].includes(signal.dateLabel) ? signal.dateLabel : `on ${signal.dateLabel}`}`
        : "";
      return briefingSentence(
        `${subject} is scheduled${signal.allDay ? " all day" : ""}${date}${!signal.allDay && signal.timeLabel ? ` at ${signal.timeLabel}` : ""}`,
      );
    }
    case "source":
      return briefingSentence(`${signal.title} is available`);
    case "scope":
      return briefingSentence(`${subject} needs a scope decision`);
    case "invoice":
      return briefingSentence(
        signal.overdue
          ? `${subject} is past its due date and needs a payment follow-up`
          : `${subject}${signal.dateLabel ? ` is due ${signal.dateLabel}` : " has a payment date to check"}`,
      );
    case "readiness":
      return briefingSentence(
        `${subject} ${signal.reason || "has planning details to check"}`,
      );
    case "delivery":
      return briefingSentence(
        `${subject} ${signal.overdue ? "had" : "has"} a delivery checkpoint${when || " to review"}`,
      );
    case "work":
      return briefingSentence(
        `${subject}${when ? ` ${signal.overdue ? "had" : "has"} a checkpoint${when}` : " is on your list"}`,
      );
    default:
      return briefingSentence(`${subject} is on your list${when}`);
  }
}
