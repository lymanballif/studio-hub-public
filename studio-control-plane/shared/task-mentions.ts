import type { Person, TaskMention } from "./types.js";

export function mentionCandidates(people: Person[], projectId: string) {
  return people.filter(
    (person) =>
      person.active !== false &&
      (person.type !== "Contractor" || person.projectIds.includes(projectId)),
  );
}

/** Offsets use JavaScript string positions in the stored plain text. Old comments need no metadata. */
export function validTaskMentions(text: string, mentions: TaskMention[]) {
  let end = 0;
  return mentions.every((mention) => {
    const valid =
      Number.isInteger(mention.start) &&
      Number.isInteger(mention.end) &&
      mention.start >= end &&
      mention.end > mention.start + 1 &&
      mention.end <= text.length &&
      text[mention.start] === "@" &&
      !text.slice(mention.start, mention.end).includes("\n");
    end = mention.end;
    return valid;
  });
}

export function trimCommentDraft(text: string, mentions: TaskMention[]) {
  const removed = text.length - text.trimStart().length;
  const trimmed = text.trim();
  return {
    text: trimmed,
    mentions: mentions
      .map((mention) => ({
        ...mention,
        start: mention.start - removed,
        end: mention.end - removed,
      }))
      .filter((mention) => mention.start >= 0 && mention.end <= trimmed.length),
  };
}
