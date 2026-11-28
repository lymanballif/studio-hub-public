import type { Assignment } from "./types";

export function taskComments(
  task: Pick<Assignment, "comments" | "commentReads">,
  personId: string,
) {
  const comments = task.comments ?? [];
  const readIndex = comments.findIndex(
    (comment) => comment.id === task.commentReads?.[personId],
  );
  const unread = comments.filter(
    (comment, index) => index > readIndex && comment.authorId !== personId,
  );
  return {
    comments,
    unread,
    latest: comments.at(-1),
    latestUnread: unread.at(-1),
  };
}
