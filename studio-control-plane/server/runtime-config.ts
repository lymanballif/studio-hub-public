import { isIP } from "node:net";

/** Trust only explicitly named reverse-proxy peers; never all forwarded headers. */
export function trustedProxyConfiguration(
  value: string | string[] | undefined,
): false | string[] {
  if (value === undefined || value === "") return false;
  const entries = (Array.isArray(value) ? value : value.split(",")).map(
    (entry) => entry.trim(),
  );
  for (const entry of entries) {
    if (["loopback", "linklocal", "uniquelocal"].includes(entry)) continue;
    const [address, prefix, ...extra] = entry.split("/");
    const family = isIP(address!);
    if (
      !family ||
      extra.length ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) ||
          Number(prefix) < 1 ||
          Number(prefix) > (family === 4 ? 32 : 128)))
    )
      throw new Error(
        "RADISH_TRUST_PROXY must list explicit proxy IP addresses, non-global CIDRs, or loopback/linklocal/uniquelocal",
      );
  }
  return entries.length ? entries : false;
}

export function serverConfiguration(env: NodeJS.ProcessEnv = process.env) {
  const host = env.HOST ?? "127.0.0.1";
  if (host !== "localhost" && !isIP(host))
    throw new Error("HOST must be a listening IP address or localhost");
  const value = env.PORT ?? "4181";
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)
    throw new Error("PORT must be an integer between 1 and 65535");
  return { host, port: Number(value) };
}
