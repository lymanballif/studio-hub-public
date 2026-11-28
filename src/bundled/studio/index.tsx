import type { PluginModule } from "../../plugins/api";
import { isTauri } from "@tauri-apps/api/core";
import { communityDestination } from "../../features/communities/destination";
import { nativeRelaySigner } from "../../features/relay/native";
import { readStudioConfig, StudioClient, type StudioConfig } from "./api";
import { StudioPage } from "./StudioPage";
import { studioCloudType } from "./cloud-agent";

export const inject = ["pages", "agents", "host", "communityReader"];

function reply(value: unknown) {
  return JSON.stringify(value, null, 2);
}

function canonicalStudioUrl(url: string) {
  const target = import.meta.env.VITE_STUDIO_CONTROL_PLANE_URL;
  const proxied = new URL(url, window.location.href);
  if (
    !target ||
    proxied.origin !== window.location.origin ||
    !proxied.pathname.startsWith("/studio-api/")
  )
    return proxied.toString();
  const upstreamPath = `${proxied.pathname.slice("/studio-api".length)}${proxied.search}`;
  return new URL(upstreamPath, target).toString();
}

function sha256Hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const apply: PluginModule["apply"] = (ctx) => {
  const createStudioClient = (config: StudioConfig) => {
    if (!isTauri()) return new StudioClient(config);
    return new StudioClient(config, async ({ url, method, body }) => {
      const selected = ctx.communityReader.snapshot().selected;
      if (!selected) return {};
      const absolute = canonicalStudioUrl(url);
      const tags = [
        ["u", absolute],
        ["method", method],
      ];
      if (body !== undefined && crypto.subtle) {
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(body),
        );
        tags.push(["payload", sha256Hex(digest)]);
      }
      const event = await nativeRelaySigner(
        communityDestination(selected).url,
      ).signEvent({
        kind: 27235,
        created_at: Math.floor(Date.now() / 1000),
        tags,
        content: "",
      });
      return { "X-Buzz-Identity": btoa(JSON.stringify(event)) };
    });
  };
  const studio = () => createStudioClient(readStudioConfig());

  ctx.pages.register({
    id: "studio",
    title: "Studio",
    layout: "workspace",
    primary: true,
    placement: "dock",
    route: {
      version: 1,
      validate: (params) => params === null || params === "home",
    },
    component: () => <StudioPage createClient={createStudioClient} />,
  });

  ctx.agents.register(studioCloudType(ctx.host));

  ctx.agents.addInstructions({
    id: "studio-domain-guidance",
    text: "Studio Hub connects Buzz to a permission-checked studio control plane. For studio questions or changes, inspect studio_state or studio_schema first. Never invent project, finance, time, CRM, or personnel facts. Mutations must use exact domain commands from the schema; prefer validating consequential writes before executing them, respect optimistic-concurrency and permission errors, and report the resulting revision or validation problem plainly.",
  });

  ctx.agents.addTool({
    name: "studio_state",
    description:
      "Read the connected person's current permission-projected studio state, including projects, delivery work, time, CRM, finance records, people, notifications and revision. This is authoritative state; do not infer missing facts.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async call() {
      const client = studio();
      return reply(await client.state());
    },
  });

  ctx.agents.addTool({
    name: "studio_schema",
    description:
      "Read the studio control plane's catalog of exact validated actions, authentication modes, capabilities, workflows and response contracts before using studio_command.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async call() {
      return reply(await studio().schema());
    },
  });

  ctx.agents.addTool({
    name: "studio_command",
    description:
      "Validate or execute one exact studio domain command from studio_schema. Writes use the connected actor's permissions, expected revision, idempotency, audit recording, and server-side validation. Always consult the schema first and preserve required record relationships.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description:
            "Exact action name, for example assignment.create or time.create.",
        },
        payload: {
          type: "object",
          description:
            "The exact action input object documented by studio_schema.",
        },
        validate_only: {
          type: "boolean",
          description: "Validate without committing. Default false.",
        },
      },
      required: ["action", "payload"],
      additionalProperties: false,
    },
    async call(_clientInfo, _context, args) {
      const client = studio();
      const action = typeof args.action === "string" ? args.action : "";
      const payload =
        typeof args.payload === "object" &&
        args.payload &&
        !Array.isArray(args.payload)
          ? args.payload
          : {};
      if (args.validate_only) {
        return reply(
          await client.request("/api/actions/validate", {
            method: "POST",
            body: JSON.stringify({ action, payload }),
          }),
        );
      }
      const state = await client.state();
      const next = await client.action(
        state,
        action,
        payload as Record<string, unknown>,
      );
      return reply({ revision: next.revision, state: next });
    },
  });

  ctx.agents.addTool({
    name: "studio_agent_runs",
    description:
      "List durable studio workflow runs or start project-risk analysis. Runs are permission-filtered, restart-safe and auditable; approvals remain human decisions.",
    inputSchema: {
      type: "object",
      properties: {
        start_project_risk: {
          type: "string",
          description:
            "Optional project id. When supplied, starts the project-risk workflow for that project.",
        },
      },
      additionalProperties: false,
    },
    async call(_clientInfo, _context, args) {
      const client = studio();
      if (
        typeof args.start_project_risk === "string" &&
        args.start_project_risk
      ) {
        return reply(
          await client.startAgentRun({
            workflow: "project-risk",
            input: { projectId: args.start_project_risk },
          }),
        );
      }
      return reply(await client.agentRuns());
    },
  });
};
