import { describe, expect, it } from "vitest";
import type { Host, HostProcessOptions } from "../../features/host/service";
import { studioCloudType } from "./cloud-agent";

type Spawned = {
  input?: string | undefined;
  options?: HostProcessOptions | undefined;
  reply: Record<string, unknown>;
};

function hostWith(spawned: Spawned[]): Host {
  let at = 0;
  return {
    spawn: async (_id: string, options: HostProcessOptions = {}) => {
      const item = spawned[at++];
      if (!item) throw new Error("unexpected spawn");
      item.options = options;
      return {
        write: async () => undefined,
        end: async (data?: string) => {
          item.input = data ?? "";
          options?.onStdout?.(`${JSON.stringify(item.reply)}\n`);
        },
        kill: async () => undefined,
        exited: Promise.resolve(0),
      };
    },
  } as unknown as Host;
}

function requireRemote(type: ReturnType<typeof studioCloudType>) {
  if (!type.remote) throw new Error("studio cloud must be hosted");
  return type.remote;
}
function sent(spawned: Spawned[], index: number) {
  const input = spawned[index]?.input;
  expect(typeof input).toBe("string");
  return JSON.parse(input ?? "{}") as Record<string, unknown>;
}

const signal = new AbortController().signal;
const config = {
  provisionId: "provision-test-1",
  instructions: "Help the studio",
};

describe("studio cloud hosted type", () => {
  it("provisions and activates through the declared Hetzner bridge", async () => {
    const spawned: Spawned[] = [
      { reply: { ok: true, pubkey: "a".repeat(64) } },
      { reply: { ok: true } },
    ];
    const type = studioCloudType(hostWith(spawned));
    const made = await requireRemote(type).provision({
      name: "Ops",
      community: "wss://relay.example",
      config,
      signal,
    });
    expect(made.pubkey).toBe("a".repeat(64));
    expect(sent(spawned, 0)).toMatchObject({
      op: "provision",
      name: "Ops",
      community: "wss://relay.example",
      config,
    });
    const auth = ["auth", "b".repeat(64), "", "f".repeat(128)] as const;
    await requireRemote(type).activate({
      pubkey: made.pubkey,
      name: "Ops",
      community: "wss://relay.example",
      auth,
      config,
      signal,
    });
    expect(sent(spawned, 1)).toMatchObject({
      op: "activate",
      pubkey: made.pubkey,
      auth,
      config,
    });
  });

  it("reads, replaces and removes provider-held instructions", async () => {
    const spawned: Spawned[] = [
      { reply: { ok: true, instructions: "one\ntwo" } },
      { reply: { ok: true } },
      { reply: { ok: true } },
    ];
    const type = studioCloudType(hostWith(spawned));
    const pubkey = "a".repeat(64);
    const instructions = requireRemote(type).instructions;
    if (!instructions) throw new Error("instructions support is missing");
    await expect(
      instructions.get({
        pubkey,
        community: "wss://relay.example",
        signal,
      }),
    ).resolves.toBe("one\ntwo");
    await instructions.set({
      pubkey,
      community: "wss://relay.example",
      instructions: "three",
      signal,
    });
    expect(sent(spawned, 1)).toMatchObject({
      op: "instructions_set",
      instructions: "three",
    });
    await requireRemote(type).remove({
      pubkey,
      community: "wss://relay.example",
      signal,
    });
    expect(sent(spawned, 2)).toMatchObject({
      op: "remove",
      pubkey,
    });
  });

  it("surfaces provider failures instead of treating them as success", async () => {
    const type = studioCloudType(
      hostWith([{ reply: { ok: false, error: "ssh down" } }]),
    );
    await expect(
      requireRemote(type).remove({
        pubkey: "a".repeat(64),
        community: "wss://relay.example",
        signal,
      }),
    ).rejects.toThrow("ssh down");
  });
});
