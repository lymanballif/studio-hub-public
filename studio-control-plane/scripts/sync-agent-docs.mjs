import { readFile, writeFile, mkdir } from "node:fs/promises";
import { cliRelease } from "./cli-release.mjs";
const source = new URL("../docs/AGENT-CLI.md", import.meta.url);
const target = new URL("../public/agents/README.md", import.meta.url);
const companions = [
  "ONTOLOGY.md",
  "AGENT-RUNS.md",
  "AGENT-PROVIDERS.md",
  "AGENT-TOOLS.md",
  "AGENT-COORDINATION.md",
];
const { manifest } = await cliRelease();
const old = await readFile(source, "utf8");
const block = `<!-- CLI-INSTALL:START -->
CLI **${manifest.version}**, API contract **${manifest.apiVersion}**, Node **${manifest.minimumNode}+**. The download below is immutable. Verify its hash before running it.

\`\`\`sh
curl -fsS http://127.0.0.1:4181${manifest.path} -o helm.mjs
printf '%s  helm.mjs\\n' '${manifest.sha256}' | shasum -a 256 -c -
node helm.mjs --version
\`\`\`

SHA-256: \`${manifest.sha256}\`. Linux may use \`sha256sum -c -\` in place of \`shasum -a 256 -c -\`.
<!-- CLI-INSTALL:END -->`;
if (
  !old.includes("<!-- CLI-INSTALL:START -->") ||
  !old.includes("<!-- CLI-INSTALL:END -->")
)
  throw new Error("CLI install markers are missing.");
const content = old.replace(
  /<!-- CLI-INSTALL:START -->[\s\S]*?<!-- CLI-INSTALL:END -->/,
  () => block,
);
if (process.argv.includes("--check")) {
  if (old !== content || content !== (await readFile(target, "utf8")))
    throw new Error(
      "Agent guide or pinned CLI metadata is stale. Run npm run agents:sync.",
    );
} else {
  await mkdir(new URL(".", target), { recursive: true });
  await writeFile(source, content);
  await writeFile(target, content);
}
for (const name of companions) {
  const content = await readFile(
    new URL(`../docs/${name}`, import.meta.url),
    "utf8",
  );
  const target = new URL(`../public/agents/${name}`, import.meta.url);
  if (process.argv.includes("--check")) {
    if (content !== (await readFile(target, "utf8")))
      throw new Error(`Hosted ${name} is stale. Run npm run agents:sync.`);
  } else {
    await writeFile(target, content);
  }
}
if (process.argv.includes("--check"))
  console.log("Hosted agent guides and pinned CLI metadata match source.");
