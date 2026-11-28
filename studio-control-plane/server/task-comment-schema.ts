import { z } from "zod";
import { validTaskMentions } from "../shared/task-mentions.js";
import { COMMENT_REACTIONS } from "../shared/comment-reactions.js";

export const commentEmojiSchema = z.enum(
  COMMENT_REACTIONS.map((reaction) => reaction.emoji),
);
export const commentReactionsSchema = z
  .array(
    z
      .object({
        emoji: commentEmojiSchema,
        personIds: z
          .array(z.string().min(1).max(200))
          .min(1)
          .refine(
            (ids) => new Set(ids).size === ids.length,
            "Duplicate reaction participant",
          ),
      })
      .strict(),
  )
  .max(COMMENT_REACTIONS.length)
  .refine(
    (reactions) =>
      new Set(reactions.map((reaction) => reaction.emoji)).size ===
      reactions.length,
    "Duplicate comment reaction",
  );

export const taskMentionsSchema = z
  .array(
    z
      .object({
        personId: z.string().trim().min(1).max(200),
        start: z.number().int().min(0),
        end: z.number().int().positive(),
      })
      .strict(),
  )
  .max(100);
export const validCommentMentions = (comment: {
  text: string;
  mentions?: z.infer<typeof taskMentionsSchema>;
}) => validTaskMentions(comment.text, comment.mentions ?? []);

export {
  attachmentInputSchema,
  attachmentRecordSchema,
} from "./task-attachments.js";
