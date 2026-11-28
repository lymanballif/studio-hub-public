/** Working links are navigation only. Never allow executable URLs or embedded credentials. */
export function safeWorkUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 10000) return false;
  try {
    const url = new URL(value);
    return (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
