import { z } from "zod";

export const bootstrapOptionsSchema = z
  .object({
    studioName: z.string().trim().min(1).max(200).optional(),
    ownerEmail: z
      .string()
      .trim()
      .email()
      .max(320)
      .transform((value) => value.toLowerCase())
      .optional(),
    ownerName: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type BootstrapOptions = z.input<typeof bootstrapOptionsSchema>;

export function parseAuthArguments(
  args: string[],
):
  | { command: "bootstrap"; options: BootstrapOptions }
  | { command: "recover"; email: string } {
  const [command, ...rest] = args;
  if (command === "recover") {
    if (rest.length !== 1)
      throw new Error("Usage: npm run auth:recover -- person@example.com");
    return {
      command,
      email: z.string().trim().email().max(320).parse(rest[0]).toLowerCase(),
    };
  }
  if (command !== "bootstrap")
    throw new Error(
      'Usage: npm run auth:bootstrap -- [--studio-name "Studio"] [--owner-email person@example.com] [--owner-name "Owner"] | npm run auth:recover -- person@example.com',
    );
  const names: Record<string, keyof BootstrapOptions> = {
    "--studio-name": "studioName",
    "--owner-email": "ownerEmail",
    "--owner-name": "ownerName",
  };
  const values: BootstrapOptions = {};
  for (let index = 0; index < rest.length; index++) {
    const entry = rest[index]!;
    const split = entry.indexOf("=");
    const flag = split < 0 ? entry : entry.slice(0, split);
    const key = names[flag];
    if (!key) throw new Error(`Unknown bootstrap option: ${flag}`);
    if (key in values)
      throw new Error(`Bootstrap option was provided more than once: ${flag}`);
    const value = split < 0 ? rest[++index] : entry.slice(split + 1);
    if (value === undefined || value.startsWith("--"))
      throw new Error(`Provide a value for ${flag}`);
    values[key] = value;
  }
  return { command, options: bootstrapOptionsSchema.parse(values) };
}
