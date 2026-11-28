import { z } from "zod";

export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const encodedLimit = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4;
export const attachmentInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\x00-\x1f\x7f/\\]/.test(value), "Invalid filename"),
    type: z.string().max(200),
    data: z
      .string()
      .max(encodedLimit + 240)
      .refine((value) => {
        const match = /^data:[^,;]{0,200};base64,([A-Za-z0-9+/]+={0,2})$/.exec(
          value,
        );
        if (!match || match[1].length % 4 !== 0) return false;
        const bytes = Buffer.from(match[1], "base64");
        return (
          bytes.length > 0 &&
          bytes.length <= MAX_ATTACHMENT_BYTES &&
          bytes.toString("base64") === match[1]
        );
      }, "Choose a non-empty file no larger than 2 MB"),
  })
  .strict();
export const attachmentRecordSchema = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(200),
    type: z.string().max(200),
    size: z.number().int().positive().max(MAX_ATTACHMENT_BYTES),
    shared: z.boolean().optional(),
  })
  .strict();
export type AttachmentInput = z.infer<typeof attachmentInputSchema>;
export function attachmentBytes(input: AttachmentInput) {
  return Buffer.from(input.data.slice(input.data.indexOf(",") + 1), "base64");
}
export function attachmentType(bytes: Buffer) {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (
    bytes.length >= 6 &&
    ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))
  )
    return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  )
    return "image/webp";
  return "application/octet-stream";
}
