import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const helper = resolve("deploy/hetzner/remote-agent-deploy");

function call(root, fakeBin, request) {
  const result = spawnSync("python3", [helper], {
    input: `${JSON.stringify(request)}\n`,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      STUDIO_AGENT_ROOT: root,
      FAKE_DOCKER_LOG: join(root, "docker.log"),
    },
  });
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
}

describe("Hetzner remote agent provider", () => {
  it("launches OpenCode with a loopback-only Browse relay", () => {
    const tmp = mkdtempSync(join(tmpdir(), "studio-cloud-test-"));
    const root = join(tmp, "root");
    const fakeBin = join(tmp, "bin");
    mkdirSync(root, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(root, "agent-image"), `sha256:${"0".repeat(64)}\n`);
    writeFileSync(
      join(root, "shared.env"),
      "OPENCODE_MODEL=openai/gpt-5\nOPENAI_API_KEY=test-secret\n",
    );
    writeFileSync(
      join(fakeBin, "docker"),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi
if [ "$1" = "inspect" ]; then echo false; exit 0; fi
exit 0
`,
      { mode: 0o755 },
    );

    const provisioned = call(root, fakeBin, {
      op: "provision",
      name: "Test agent",
      community: "wss://relay.example.com",
      config: { provisionId: "provision-test-1" },
      provider_config: {},
    });
    expect(provisioned.ok).toBe(true);
    const activated = call(root, fakeBin, {
      op: "activate",
      pubkey: provisioned.pubkey,
      name: "Test agent",
      community: "wss://relay.example.com",
      auth: ["auth", "a".repeat(64), "00", "b".repeat(128)],
      config: { instructions: "line one\nline two" },
    });
    expect(activated).toMatchObject({ ok: true, status: "running" });

    const env = readFileSync(
      join(root, "env", `buzz-agent-${provisioned.pubkey}.env`),
      "utf8",
    );
    expect(env).toContain("BUZZ_ACP_AGENT_COMMAND=opencode");
    expect(env).toContain("BUZZ_ACP_AGENT_ARGS=acp");
    expect(env).toContain("OPENCODE_MODEL=openai/gpt-5");
    expect(env).toContain("XDG_CONFIG_HOME=/run/browse/config");
    const port = /OPENCODE_BROWSER_PORT=(\d+)/.exec(env)?.[1];
    expect(port).toBeTruthy();

    const docker = readFileSync(join(root, "docker.log"), "utf8");
    expect(docker).toContain(`-p 127.0.0.1:${port}:${port}`);
    expect(docker).toMatch(/--user \d+:\d+/);
    expect(docker).toContain(":/run/browse:rw");
    expect(docker).not.toContain("0.0.0.0:");
  });
});
