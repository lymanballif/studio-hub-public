export type RecordedResponse =
  | "accepted"
  | "needsAction"
  | "tentative"
  | "declined";
export const responseLabels: Record<RecordedResponse, string> = {
  accepted: "Accepted",
  needsAction: "Not responded",
  tentative: "Tentative",
  declined: "Declined",
};

/** Read only the known calendar-copy format. Unknown lines remain visible as notes; the original is never changed. */
export function meetingSource(notes: string) {
  const lines = notes.replace(/\r\n?/g, "\n").split("\n");
  const source = /^Source Google Calendar:\s*([^\s:]+@[^\s:]+):([^\s]+)\s*$/;
  const index = lines.findIndex((line) => source.test(line.trim()));
  // Older copies put the identifier on the following line.
  const splitIndex = lines.findIndex(
    (line, i) =>
      line.trim() === "Source Google Calendar:" &&
      source.test(`Source Google Calendar: ${lines[i + 1]?.trim()}`),
  );
  const start = index >= 0 ? index : splitIndex;
  if (start < 0) return null;
  const match = source.exec(
    index >= 0
      ? lines[start].trim()
      : `Source Google Calendar: ${lines[start + 1].trim()}`,
  )!;
  const consumed = new Set([start, ...(index < 0 ? [start + 1] : [])]);
  let url: string | undefined,
    organizer: string | undefined,
    reconciled: string | undefined;
  const responses: { email: string; status: RecordedResponse }[] = [];
  for (let i = start + (index >= 0 ? 1 : 2); i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (!url && /^https:\/\//.test(line)) {
      try {
        const candidate = new URL(line);
        if (
          ["www.google.com", "calendar.google.com"].includes(
            candidate.hostname,
          ) &&
          candidate.pathname.startsWith("/calendar/") &&
          !candidate.username &&
          !candidate.password
        ) {
          url = candidate.href;
          consumed.add(i);
          continue;
        }
      } catch {
        /* Keep unrecognized source text visible. */
      }
    }
    const person = /^Organizer:\s*([^\s]+@[^\s]+)\s*$/.exec(line);
    if (person && !organizer) {
      organizer = person[1];
      consumed.add(i);
      continue;
    }
    if (line.startsWith("Source RSVP states:") && !responses.length) {
      const parts = line
        .slice("Source RSVP states:".length)
        .trim()
        .split(/;\s*/)
        .filter(Boolean);
      const parsed = parts.map((part) =>
        /^([^\s]+@[^\s]+)\s+[—–-]\s+(accepted|needsAction|tentative|declined)$/.exec(
          part.trim(),
        ),
      );
      if (parsed.length && parsed.every(Boolean)) {
        responses.push(
          ...parsed.map((value) => ({
            email: value![1],
            status: value![2] as RecordedResponse,
          })),
        );
        consumed.add(i);
        continue;
      }
    }
    const copy =
      /^Internal reference copy reconciled (.+?)\. No invitations, RSVPs or attendee reminders are created\. Source acceptance is not proof of attendance\.$/.exec(
        line,
      );
    if (copy && !reconciled) {
      reconciled = copy[1];
      consumed.add(i);
    }
    // The import block ends at its reconciliation line or the first unknown line.
    // Never harvest similarly labeled user writing elsewhere in the notes.
    break;
  }
  return {
    account: match[1],
    eventId: match[2],
    url,
    organizer,
    reconciled,
    responses,
    notes: lines
      .filter((_, i) => !consumed.has(i))
      .join("\n")
      .trim(),
    original: notes,
  };
}

export function meetingWhen(
  start: string,
  end: string,
  allDay: boolean | undefined,
  timeZone: string,
) {
  const first = new Date(start),
    last = new Date(Date.parse(end) - (allDay ? 1 : 0));
  if (
    !Number.isFinite(first.getTime()) ||
    !Number.isFinite(last.getTime()) ||
    last < first
  )
    return { date: "Date not available", time: "" };
  const day = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  });
  const clock = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const sameDay = day.format(first) === day.format(last);
  return {
    date: sameDay ? day.format(first) : day.formatRange(first, last),
    time: allDay
      ? "All day"
      : sameDay
        ? clock.formatRange(first, last)
        : `${clock.format(first)} – ${clock.format(last)}`,
  };
}
