import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { DomainError } from "../domain.js";
import type { StudioChangeOwner } from "../studio-change.js";
import { ontologyCatalog, ontologyVersion } from "./registry.js";
import { ontologyQuerySchema, queryOntology } from "./query.js";
import { projectContext, projectContextSchema } from "./project-context.js";
import { ontologyActionCatalog } from "./actions.js";

/** Every surface enters through a fresh authenticated snapshot; these routes never write studio state. */
export function mountOntologyRoutes({
  app,
  readAuthorizedSnapshot,
  serial,
}: {
  app: Express;
  readAuthorizedSnapshot: StudioChangeOwner["readAuthorizedSnapshot"];
  serial: (handler: RequestHandler) => RequestHandler;
}) {
  app.get(
    "/api/ontology",
    serial(async (req, res) => {
      const { actor } = await readAuthorizedSnapshot(req);
      if (!actor)
        throw new DomainError(
          401,
          "Sign in to inspect studio objects.",
          "AUTH_REQUIRED",
        );
      res.json({
        version: ontologyVersion,
        types: ontologyCatalog(actor),
        actions: ontologyActionCatalog(actor),
        workflows: {
          discovery: "/api/agent-runs/workflows",
          runs: "/api/agent-runs",
          scope: "Explicit delegation required; bounded local workflows.",
        },
        querySchema: z.toJSONSchema(ontologyQuerySchema),
        functions: [
          {
            name: "project.context",
            version: 1,
            readOnly: true,
            description:
              "Connected project facts and evidence from current permitted records, with explicit coverage limits.",
            inputSchema: z.toJSONSchema(projectContextSchema),
            route: "POST /api/functions/project.context",
          },
        ],
      });
    }),
  );
  app.post(
    "/api/objects/query",
    serial(async (req, res) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor)
        throw new DomainError(
          401,
          "Sign in to query studio objects.",
          "AUTH_REQUIRED",
        );
      res.json(queryOntology(state, actor, req.body));
    }),
  );
  app.post(
    "/api/functions/project.context",
    serial(async (req, res) => {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor)
        throw new DomainError(
          401,
          "Sign in to read project context.",
          "AUTH_REQUIRED",
        );
      const input = projectContextSchema.safeParse(req.body);
      if (!input.success)
        throw new DomainError(
          400,
          "Provide a project ID and valid context options.",
          "ONTOLOGY_INPUT_INVALID",
        );
      res.json(
        projectContext(state, actor, input.data.projectId, {
          limit: input.data.limit,
        }),
      );
    }),
  );
}
