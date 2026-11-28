import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
export async function cliRelease() {
  const bytes = await readFile(new URL("../cli/helm.mjs", import.meta.url));
  const version = /const CLI_VERSION = ["']([^"']+)["'];/.exec(bytes.toString())?.[1];
  const apiVersion = Number(
    /const API_VERSION = (\d+);/.exec(bytes.toString())?.[1],
  );
  if (!version || !apiVersion)
    throw new Error("CLI release metadata is missing.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    manifest: {
      version,
      apiVersion,
      sha256,
      path: `/cli/releases/${sha256}/helm.mjs`,
      minimumNode: "22.16.0",
    },
  };
}
