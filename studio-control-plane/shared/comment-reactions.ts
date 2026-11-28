export const COMMENT_REACTIONS = [
  { emoji: "👍", label: "Thumbs up" },
  { emoji: "❤️", label: "Heart" },
  { emoji: "🎉", label: "Celebrate" },
  { emoji: "😂", label: "Laugh" },
  { emoji: "👀", label: "Eyes" },
  { emoji: "🙌", label: "Raised hands" },
  { emoji: "🚀", label: "Rocket" },
  { emoji: "✅", label: "Check mark" },
] as const;

export type CommentEmoji = (typeof COMMENT_REACTIONS)[number]["emoji"];
export interface CommentReaction {
  emoji: CommentEmoji;
  personIds: string[];
}
