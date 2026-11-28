/** A readable subject taken directly from the record, without inventing a new title. */
export function briefingReference(title: string) {
  const match = title.match(
    /^(?:Explore|Refine|Review|Finish|Confirm|Inspect|Prepare|Create|Develop|Draft|Update|Complete|Revise|Finalize|Finalise|Deliver|Build|Write|Present|Approve)\s+(?:the\s+)?(.+)$/i,
  );
  const subject = match?.[1]?.trim();
  return subject && subject.split(/\s+/).length >= 2 ? subject : title;
}

export function briefingReferencePlural(label: string) {
  if (
    /^(?:two|three|four|five|six|seven|eight|nine|ten|both|several|multiple|many|few|[2-9]\d*)(?=\s)/i.test(
      label,
    )
  )
    return true;
  const noun =
    label
      .split(/\s+(?:for|of|with|in|on)\s+/i)[0]!
      .trim()
      .split(/\s+/)
      .at(-1) ?? "";
  return /s$/i.test(noun) && !/(?:ss|us|is|news|series)$/i.test(noun);
}

export function briefingNameMentions(text: string, name: string) {
  if (!name.trim()) return 0;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    ...text.matchAll(
      new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"),
    ),
  ].length;
}

/** Repair an action title used as a sentence subject, while retaining the sourced object and status. */
export function briefingNaturalSentence(
  text: string,
  title: string,
  client?: string,
  subject = "Your",
) {
  const label = briefingReference(title);
  if (label === title) return text;
  const escape = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const clientPattern = client ? escape(client) : "(?!)";
  const expression = new RegExp(
    `^(?:(Your|The|${clientPattern}[’']s)\\s+)?(?:${escape(title)}|${escape(label)})(\\s+for\\s+${clientPattern})?\\s+(is|are|needs|need|has|have|awaits|await)\\b`,
    "iu",
  );
  return text.replace(
    expression,
    (
      _match,
      prefix: string | undefined,
      forClient: string | undefined,
      verb: string,
    ) => {
      const possessive = prefix && /[’']s$/u.test(prefix);
      const lead = prefix && !possessive ? prefix : subject;
      const clientSuffix =
        forClient ??
        (possessive && client && !briefingNameMentions(label, client)
          ? ` for ${client}`
          : "");
      const forms: Record<string, [string, string]> = {
        is: ["is", "are"],
        are: ["is", "are"],
        needs: ["needs", "need"],
        need: ["needs", "need"],
        has: ["has", "have"],
        have: ["has", "have"],
        awaits: ["awaits", "await"],
        await: ["awaits", "await"],
      };
      return `${lead} ${label}${clientSuffix} ${forms[verb.toLowerCase()]![briefingReferencePlural(label) ? 1 : 0]}`;
    },
  );
}
