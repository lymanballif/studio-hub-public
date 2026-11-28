import type { PluginModule } from "../../plugins/api";
import { readStudioConfig, StudioClient } from "./api";
import { StudioPage } from "./StudioPage";
import { studioCloudType } from "./cloud-agent";

export const inject = ["pages", "agents", "host"];

function studio() {
  return new StudioClient(readStudioConfig());
}

function reply(value: unknown) {
  return JSON.stringify(value, null, 2);
}

export const apply: PluginModule["apply"] = (ctx) => {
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
    component: () => <StudioPage />,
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
