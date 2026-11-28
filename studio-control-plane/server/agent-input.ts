import { z } from "zod";
export const agentName = z
  .string()
  .trim()
  .min(3, "Name the agent and its purpose (at least 3 characters).")
  .max(100)
  .refine(
    (value) => !/^(agent|helm agent|token|default|cli)$/i.test(value),
    "Use a recognizable name, such as Editorial research agent.",
  )
  .refine(
    (value) => !/[\x00-\x1f\x7f]/.test(value),
    "Use a name without control characters.",
  );
export const agentTokenInput = z
  .object({
    name: agentName,
    scope: z.enum(["read", "write"]).default("read"),
    expiresInDays: z
      .union([z.literal(7), z.literal(30), z.literal(90)])
      .default(30),
  })
  .strict();
export const pairingCodeInput = z
  .object({
    code: z
      .string()
      .trim()
      .transform((value) => value.toUpperCase().replaceAll("-", ""))
      .pipe(z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/)),
  })
  .strict();
