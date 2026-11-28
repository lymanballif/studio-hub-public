import { createHash } from "node:crypto";

// This is an execution boundary, not a permission grant. The ordinary command
// path still checks the actor, record revisions, validation and audit history.
const fields: Record<string, readonly string[] | null> = {
  "contact.create": null,
  "contact.update": null,
  "contact.affiliation.add": null,
  "contact.affiliation.update": null,
  "organization.create": [
    "name",
    "contactName",
    "email",
    "phoneNumber",
    "website",
    "industry",
  ],
  "organization.update": [
    "id",
    "expectedOrganizationRevision",
    "name",
    "contactName",
    "email",
    "phoneNumber",
    "website",
    "industry",
    "nextFollowUpOn",
  ],
  "assignment.create": null,
  "assignment.update": [
    "id",
    "title",
    "description",
    "dueDate",
    "reviewDate",
    "remainingHours",
    "blocker",
    "status",
  ],
  "assignment.move": ["id", "status", "beforeId", "afterId", "blocker"],
  "event.create": null,
  "event.update": [
    "id",
    "title",
    "description",
    "notes",
    "location",
    "start",
    "end",
    "allDay",
  ],
  "interaction.log": null,
};

/** Questions, hypotheticals and drafts never implicitly authorize a write. */
export function explicitActionRequest(message: string): boolean {
  const text = message
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/^(?:hey|hi|helm)[,!\s]+/i, "");
  if (
    /\b(?:not yet|do not do|don't do|dont do|(?:when|once|after|until) (?:i|we) (?:confirm|approve|review|say))\b/i.test(
      text,
    )
  )
    return false;
  if (
    /\b(?:do not|don't|dont|without|before you)\b.{0,60}\b(?:sav\w*|chang\w*|updat\w*|creat\w*|add\w*|writ\w*|execut\w*|commit\w*|apply\w*)\b|\b(?:only (?:after|if|when)|after (?:i|we) (?:approve|confirm)|wait (?:for|until)|unless|until i|if i approve)\b|\b(?:draft|preview|suggest|recommend|how (?:do|can|would)|what (?:would|if))\b/i.test(
      text,
    )
  )
    return false;
  return /^(?:(?:please|now|go ahead and)\s+|(?:(?:can|could|would|will) you|i (?:want|need) you to)\s+)*(?:create|add|update|change|set|rename|move|mark|schedule|reschedule|log|record|save|connect|link|clear)\b/i.test(
    text,
  );
}

export function automaticActionAllowed(
  action: string,
  payload: Record<string, unknown>,
): boolean {
  if (!Object.hasOwn(fields, action)) return false;
  // Publishing private CRM data to the studio always requires a reviewed card.
  if (payload.shareWithStudio === true) return false;
  if (
    /^(?:contact|organization)\./.test(action) &&
    ("relationshipNotes" in payload || "nextFollowUp" in payload)
  )
    return false;
  if (
    action === "interaction.log" &&
    (payload.audience !== "finance" ||
      payload.followUp ||
      payload.contactFollowUp)
  )
    return false;
  const allowed = fields[action];
  return (
    allowed === null ||
    Object.keys(payload).every((key) => allowed?.includes(key))
  );
}

export const automaticActionNames = Object.keys(fields);

/** Stable across browser retries and repeated model calls; never use model IDs. */
export function actionRetryKey(
  requestKey: string,
  action: string,
  payload: Record<string, unknown>,
): string {
  const ordered = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(ordered)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => !/^expected.*Revision$/.test(key))
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, item]) => [key, ordered(item)]),
          )
        : value;
  return (
    "assistant:" +
    createHash("sha256")
      .update(JSON.stringify([requestKey, action, ordered(payload)]))
      .digest("hex")
  );
}
