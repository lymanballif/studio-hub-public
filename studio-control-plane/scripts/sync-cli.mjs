import { readFile, writeFile, mkdir } from "node:fs/promises";
import { cliRelease } from "./cli-release.mjs";
const { bytes, manifest } = await cliRelease();
const files = [
  ["public/cli/helm.mjs", bytes],
  ["public" + manifest.path, bytes],
  ["public" + manifest.path + ".sha256", `${manifest.sha256}  helm.mjs\n`],
  ["public/cli/release.json", JSON.stringify(manifest, null, 2) + "\n"],
];
for (const [path, content] of files) {
  const url = new URL("../" + path, import.meta.url);
  if (process.argv.includes("--check")) {
    if (!Buffer.from(content).equals(await readFile(url)))
      throw new Error(`Stale CLI release file: ${path}`);
  } else {
    // Content-addressed downloads are immutable, including when later versions are prepared.
    if (path.includes("/releases/")) {
      try {
        if (!Buffer.from(content).equals(await readFile(url)))
          throw new Error(`Refusing to replace immutable CLI file: ${path}`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await mkdir(new URL(".", url), { recursive: true });
    await writeFile(url, content, { mode: 0o644 });
  }
}
