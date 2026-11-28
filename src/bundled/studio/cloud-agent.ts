import type { AgentType } from "../../features/agents/service";
import type { Host } from "../../features/host/service";
import { CloudIcon } from "../../shared/design-system/icons";

type CloudConfig = {
  provisionId: string;
  instructions?: string;
};
type ProviderReply = {
  ok?: boolean;
  error?: string;
  pubkey?: string;
  picture?: string;
  instructions?: string;
};

const PROVIDER_PROCESS = "hetzner";

function cloudConfig(config: unknown): CloudConfig {
  const value = (config ?? {}) as Partial<CloudConfig>;
  if (typeof value.provisionId !== "string" || value.provisionId.length < 8)
    throw new Error(
      "This Studio cloud agent draft is missing its provisioning id. Create it again.",
    );
  return {
    provisionId: value.provisionId,
    ...(typeof value.instructions === "string"
      ? { instructions: value.instructions }
      : {}),
  };
}

async function callProvider(
  spawn: NonNullable<Host["spawn"]>,
  request: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<ProviderReply> {
  signal.throwIfAborted();
  let stdout = "";
  let stderr = "";
  const process = await spawn(PROVIDER_PROCESS, {
    onStdout: (data) => {
      stdout += data;
    },
    onStderr: (data) => {
      stderr += data;
    },
  });
  const abort = () => void process.kill().catch(() => undefined);
  signal.addEventListener("abort", abort, { once: true });
  try {
    await process.end(JSON.stringify(request));
    const code = await process.exited;
    signal.throwIfAborted();
    const line = stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
    let reply: ProviderReply = {};
    try {
      reply = JSON.parse(line) as ProviderReply;
    } catch {
      // Handled by the shared failure below.
    }
    if (reply.ok === true) return reply;
    throw new Error(
      reply.error ||
        stderr.trim() ||
        `the Hetzner provider exited with status ${code ?? "unknown"}`,
    );
  } finally {
    signal.removeEventListener("abort", abort);
    if (signal.aborted) await process.kill().catch(() => undefined);
  }
}

function requireSpawn(host: Host) {
  if (!host.spawn)
    throw new Error("Studio cloud agents run from the desktop app.");
  return host.spawn.bind(host);
}

/** Buzz's hosted-agent lifecycle backed by the Hetzner provider executable. */
export function studioCloudType(host: Host): AgentType<CloudConfig> {
  const call = (
    request: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => callProvider(requireSpawn(host), request, signal);
  return {
    id: "studio-cloud",
    title: "Studio cloud",
    icon: CloudIcon,
    description:
      "Run an OpenCode agent with OpenCode Browse on your Hetzner server. Set up deploy/hetzner first.",
    defaults: () => ({
      config: { provisionId: crypto.randomUUID(), instructions: "" },
    }),
    summary: () => "Hetzner cloud",
    remote: {
      provision: async ({ name, picture, community, config, signal }) => {
        const reply = await call(
          {
            op: "provision",
            name,
            ...(picture ? { picture } : {}),
            community,
            config: cloudConfig(config),
          },
          signal,
        );
        if (typeof reply.pubkey !== "string")
          throw new Error("The Hetzner provider did not return the agent key.");
        return {
          pubkey: reply.pubkey,
          ...(reply.picture ? { picture: reply.picture } : {}),
        };
      },
      activate: ({ pubkey, name, community, auth, config, signal }) =>
        call(
          {
            op: "activate",
            pubkey,
            name,
            community,
            auth,
            config: cloudConfig(config),
          },
          signal,
        ).then(() => undefined),
      profile: ({ pubkey, community, name, picture, signal }) =>
        call(
          {
            op: "profile",
            pubkey,
            community,
            name,
            ...(picture ? { picture } : {}),
          },
          signal,
        ).then(() => undefined),
      instructions: {
        get: async ({ pubkey, signal }) =>
          (await call({ op: "instructions_get", pubkey }, signal))
            .instructions ?? "",
        set: ({ pubkey, instructions, signal }) =>
          call({ op: "instructions_set", pubkey, instructions }, signal).then(
            () => undefined,
          ),
      },
      remove: ({ pubkey, signal }) =>
        call({ op: "remove", pubkey }, signal).then(() => undefined),
    },
  };
}
