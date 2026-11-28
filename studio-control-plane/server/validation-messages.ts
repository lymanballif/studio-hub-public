import type { z } from "zod";

type Issue = z.core.$ZodIssue;

const labels: Record<string, string> = {
  name: "Name",
  title: "Title",
  note: "Note",
  description: "Description",
  purpose: "Purpose",
  direction: "Direction",
  phase: "Phase",
  brief: "Brief",
  email: "Email address",
  contactName: "Contact name",
  artifactUrl: "Link",
  url: "Link",
  evidence: "Evidence",
  source: "Source",
  reason: "Reason",
  nextAction: "Next action",
  decisionNote: "Decision note",
  estimatedHours: "Estimated hours",
  remainingHours: "Remaining hours",
  weeklyCapacity: "Weekly capacity",
  feeCents: "Fee",
  valueCents: "Expected fee",
  amountCents: "Amount",
  probability: "Probability",
  clientId: "Client",
  projectId: "Project",
  makerId: "Assignee",
  reviewerId: "Reviewer",
  ownerId: "Owner",
  organizationId: "Organization",
  currency: "Currency",
  issueDate: "Issue date",
  dueDate: "Due date",
  agreedDate: "Agreed date",
  date: "Date",
  start: "Start time",
  end: "End time",
  status: "Status",
  health: "Health",
  classification: "Classification",
  kind: "Type",
};

/** A readable label for a field path, such as `estimatedHours` → "Estimated hours". */
export function fieldLabel(path: readonly PropertyKey[]): string {
  const key = String(path.at(-1) ?? "");
  if (labels[key]) return labels[key];
  const words = key
    .replace(/Id$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "This value";
}

/** One plain sentence per problem. Validator wording and field paths never reach the person. */
export function friendlyIssue(issue: Issue): string {
  const label = fieldLabel(issue.path);
  const lower = label.toLowerCase();
  switch (issue.code) {
    case "too_small": {
      const minimum = Number(issue.minimum);
      if (issue.origin === "string")
        return minimum <= 1
          ? `${label} is required.`
          : `${label} must be at least ${minimum} characters.`;
      if (issue.origin === "array")
        return `${label} needs at least ${minimum} ${minimum === 1 ? "entry" : "entries"}.`;
      return `${label} must be ${issue.inclusive === false ? "more than" : "at least"} ${minimum}.`;
    }
    case "too_big": {
      const maximum = Number(issue.maximum);
      if (issue.origin === "string")
        return `${label} must be ${maximum} characters or fewer.`;
      if (issue.origin === "array")
        return `${label} can include at most ${maximum} ${maximum === 1 ? "entry" : "entries"}.`;
      return `${label} must be ${issue.inclusive === false ? "less than" : "at most"} ${maximum}.`;
    }
    case "invalid_type":
      return issue.input === undefined
        ? `${label} is required.`
        : `Enter a valid ${lower}.`;
    case "invalid_value":
      return `Choose a valid ${lower}.`;
    case "invalid_format": {
      const format = String(issue.format);
      if (format === "email") return "Enter a valid email address.";
      if (format === "url")
        return "Enter a link that starts with https:// or http://.";
      if (format === "datetime")
        return `Enter a valid date and time for ${lower}.`;
      if (format === "date") return `Enter a valid date for ${lower}.`;
      return `Enter a valid ${lower}.`;
    }
    case "unrecognized_keys": {
      const keys = (issue as { keys?: string[] }).keys ?? [];
      return keys.length
        ? `Remove unsupported ${keys.length === 1 ? "field" : "fields"}: ${keys.join(", ")}.`
        : "This request includes an unsupported field.";
    }
    case "custom":
      // Authored refinements are already plain sentences; the generic fallback is not.
      return !issue.message || issue.message === "Invalid input"
        ? `${label} is not valid.`
        : issue.message;
    default:
      return `${label} is not valid.`;
  }
}

/** Joins distinct sentences for a response body. Field paths stay out of the text. */
export function friendlyMessage(issues: readonly Issue[]): string {
  const sentences = [...new Set(issues.map(friendlyIssue))];
  return sentences.length ? sentences.join(" ") : "This request is not valid.";
}
