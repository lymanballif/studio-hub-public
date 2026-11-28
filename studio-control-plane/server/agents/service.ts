import type { Express, Request } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { hasAuthorization } from "../agent-auth.js";
import type { createStudioAuth } from "../auth.js";
import { DomainError, domainErrorBody } from "../domain.js";
import { projectContext } from "../ontology/project-context.js";
import { contentDigest } from "../ontology/change-sets.js";
import type {
  AgentRunTransaction,
  AuthorizedStudioSnapshot,
  StudioChangeOwner,
} from "../studio-change.js";
import {
  agentGrantInputSchema,
  createGrantStore,
  type GrantOwner,
} from "./grants.js";
import { createAgentProvider, type AgentProvider } from "./provider.js";
import {
  agentWorkflowDefinitions,
  agentWorkflowInputSchemas,
  createAgentRuns,
  type AgentRunRequester,
} from "./runs.js";
import { preparedPlanScope } from "./scope.js";

export const isDelegationRequest = (request: Request) =>
  typeof request.headers.authorization === "string" &&
  /^Bearer helmd_/i.test(request.headers.authorization);
export const delegationRoutePermitted = (method: string, path: string) =>
  (method === "GET" &&
    /^\/api\/agent-runs(?:\/workflows|\/[a-f0-9-]{36}(?:\/(?:plan|context|report))?)?$/.test(
      path,
    )) ||
  (method === "POST" &&
    /^\/api\/agent-runs(?:\/delegate|\/[a-f0-9-]{36}\/(?:cancel|retry))?$/.test(
      path,
    ));

export function createAgentRunService({
  db,
  owner,
  account,
  demo,
  now,
  provider = createAgentProvider(),
}: {
  db: DatabaseSync;
  owner: StudioChangeOwner;
  account: () => ReturnType<typeof createStudioAuth> | null;
  demo: boolean;
  now: () => Date;
  provider?: AgentProvider;
}) {
  const grants = createGrantStore({
    db,
    now,
    resolveOwner: (state, userId, personId, email) => {
      if (demo && userId === "demo")
        return (
          state.people.find(
            (person) =>
              person.id === personId &&
              person.active !== false &&
              (person.email ?? "").trim().toLowerCase() === email,
          ) ?? null
        );
      return (
        account()?.agents.boundIdentity(userId, state, {
          person_id: personId,
          email,
        })?.actor ?? null
      );
    },
  });
  const engine = createAgentRuns({ db, owner, grants, now, provider });
  db.exec(
    "CREATE TABLE IF NOT EXISTS helm_assistant_run_requests(user_id TEXT NOT NULL,actor_id TEXT NOT NULL,retry_key TEXT NOT NULL,intent_digest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(user_id,actor_id,retry_key))",
  );
  const binding = (snapshot: AuthorizedStudioSnapshot): GrantOwner => {
    if (!snapshot.actor)
      throw new DomainError(
        401,
        "Sign in to manage agent workflows.",
        "AUTH_REQUIRED",
      );
    return {
      userId: snapshot.agent?.user.id ?? snapshot.session?.user.id ?? "demo",
      personId: snapshot.actor.id,
      email: (snapshot.actor.email ?? "").trim().toLowerCase(),
    };
  };
  function token(request: Request) {
    const occurrences = request.rawHeaders.filter(
      (name, index) =>
        index % 2 === 0 && name.toLowerCase() === "authorization",
    ).length;
    const match =
      occurrences <= 1 && typeof request.headers.authorization === "string"
        ? /^Bearer (helmd_[A-Za-z0-9_-]{43})$/i.exec(
            request.headers.authorization,
          )
        : null;
    if (!match)
      throw new DomainError(
        401,
        "Use a valid durable delegation credential.",
        "AGENT_GRANT_TOKEN_INVALID",
      );
    return match[1]!;
  }
  function access<T>(
    request: Request,
    work: (
      tx: AgentRunTransaction,
      requester: AgentRunRequester,
      ownerBinding: GrantOwner,
    ) => T,
    write = false,
  ): Promise<T> {
    if (isDelegationRequest(request))
      return owner.transactAgentRun((tx) => {
        const authorized = grants.authenticate(token(request), tx.read());
        return work(
          tx,
          {
            ownerUserId: authorized.owner.userId,
            actorId: authorized.actor.id,
            grantId: authorized.grant.id,
          },
          authorized.owner,
        );
      });
    return owner.transactAgentRequest(
      request,
      (snapshot, tx) => {
        const who = binding(snapshot);
        return work(
          tx,
          {
            ownerUserId: who.userId,
            actorId: who.personId,
            preparedPrincipal: snapshot.agent
              ? `agent:${snapshot.agent.record.id}`
              : `account:${who.userId}:${who.personId}`,
          },
          who,
        );
      },
      write,
    );
  }
  function browserOnly(request: Request) {
    if (hasAuthorization(request))
      throw new DomainError(
        403,
        "Use your signed-in account to issue or revoke root delegations.",
        "AGENT_GRANT_BROWSER_REQUIRED",
      );
  }
  function listGrants(request: Request) {
    browserOnly(request);
    return access(request, (tx, _requester, who) => ({
      grants: grants.list(tx.read(), who),
    }));
  }
  function createGrant(request: Request, input: unknown) {
    browserOnly(request);
    return access(
      request,
      (tx, _requester, who) => {
        const actor = tx
          .read()
          .people.find((person) => person.id === who.personId)!;
        if (actor.type === "Contractor")
          throw new DomainError(
            403,
            "An internal studio account is required to issue a delegation.",
          );
        const parsed = agentGrantInputSchema.safeParse(input);
        if (parsed.success && parsed.data.providerPolicy) {
          const availability = provider.availability();
          if (
            !availability.enabled ||
            !parsed.data.providerPolicy.models.every((model) =>
              availability.models.includes(model),
            )
          )
            throw new DomainError(
              409,
              "Choose an enabled provider and an allowed model.",
              "AGENT_PROVIDER_UNAVAILABLE",
            );
        }
        return grants.createRoot(tx.read(), who, input);
      },
      true,
    );
  }
  function listWorkflows(request: Request) {
    return access(request, (tx, requester, who) => {
      const available = requester.grantId
        ? [grants.authorize(requester.grantId, tx.read()).grant]
        : grants.list(tx.read(), who).filter((grant) => {
            try {
              grants.authorize(grant.id, tx.read());
              return true;
            } catch (error) {
              if (error instanceof DomainError) return false;
              throw error;
            }
          });
      return {
        workflows: agentWorkflowDefinitions,
        grants: available,
        provider: provider.availability(),
      };
    });
  }
  function listRuns(request: Request) {
    const filter = z
      .object({
        grantId: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .strict()
      .safeParse(request.query ?? {});
    if (!filter.success) throw new DomainError(400, "Use a valid run filter.");
    return access(request, (tx, requester) => ({
      runs: engine.listTx(tx, requester, filter.data),
    }));
  }
  const startRun = (request: Request, input: unknown) =>
    access(
      request,
      (tx, requester) => engine.enqueueTx(tx, requester, input),
      true,
    );
  async function startAssistantRun(request: Request, raw: unknown) {
    if (hasAuthorization(request))
      throw new DomainError(
        403,
        "Use the signed-in chat to start this request.",
      );
    const parsed = z
      .object({
        grantId: z.string().uuid(),
        workflow: z.enum([
          "project-risk",
          "intake-prepare",
          "project-agent",
          "project-plan-agent",
          "project-coordination",
          "delivery-prepare",
        ]),
        input: z.unknown(),
        requestKey: z.string().regex(/^chat-run:[a-f0-9]{64}$/),
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success || Buffer.byteLength(JSON.stringify(raw)) > 128_000)
      throw new DomainError(400, "Provide a valid chat workflow request.");
    const input = agentWorkflowInputSchemas[parsed.data.workflow].safeParse(
      parsed.data.input,
    );
    if (!input.success)
      throw new DomainError(400, "Provide valid workflow input.");
    const normalized = { ...parsed.data, input: input.data };
    const { expectedRevision: _revision, ...intentInput } =
      input.data as Record<string, unknown>;
    const fingerprint = contentDigest({ ...normalized, input: intentInput });
    // Pin the first server-added revision even if enqueue subsequently refuses
    // stale inputs. Retries recover that envelope; they never silently rebase.
    const original = await access(
      request,
      (tx, requester) => {
        const authorized = grants.authorize(normalized.grantId, tx.read());
        if (
          authorized.owner.userId !== requester.ownerUserId ||
          authorized.actor.id !== requester.actorId ||
          !authorized.grant.workflows.includes(normalized.workflow)
        )
          throw new DomainError(
            403,
            "This workflow is outside your delegation.",
          );
        const saved = db
          .prepare(
            "SELECT intent_digest,body FROM helm_assistant_run_requests WHERE user_id=? AND actor_id=? AND retry_key=?",
          )
          .get(
            requester.ownerUserId,
            requester.actorId,
            normalized.requestKey,
          ) as { intent_digest: string; body: string } | undefined;
        if (saved) {
          if (saved.intent_digest !== fingerprint)
            throw new DomainError(
              409,
              "This chat request already identifies different work.",
              "AGENT_RUN_IDEMPOTENCY_CONFLICT",
            );
          return JSON.parse(saved.body) as unknown;
        }
        db.prepare(
          "INSERT INTO helm_assistant_run_requests(user_id,actor_id,retry_key,intent_digest,body) VALUES(?,?,?,?,?)",
        ).run(
          requester.ownerUserId,
          requester.actorId,
          normalized.requestKey,
          fingerprint,
          JSON.stringify(normalized),
        );
        return normalized;
      },
      true,
    );
    return startRun(request, original);
  }
  const getRun = (request: Request, id: string) =>
    access(request, (tx, requester) => engine.getTx(tx, requester, id));
  const getReport = (request: Request, id: string) =>
    access(request, (tx, requester) => engine.getReportTx(tx, requester, id));
  const approveRun = (request: Request, id: string) => {
    if (hasAuthorization(request))
      throw new DomainError(
        403,
        "Use your signed-in account to approve reviewed changes.",
        "AGENT_PLAN_BROWSER_REVIEW_REQUIRED",
      );
    return access(
      request,
      (tx, requester) => engine.approveTx(tx, requester, id, request.body),
      true,
    );
  };
  function getPlan(request: Request, id: string) {
    return access(request, (tx, requester) => {
      const run = engine.getTx(tx, requester, id);
      if (!run.outcome?.planId)
        throw new DomainError(404, "This run has no prepared plan.");
      const authorized = grants.authorize(run.grantId, tx.read());
      let principal = authorized.principal;
      let inspected;
      try {
        inspected = tx.inspectPrepared(
          authorized.actor,
          principal,
          run.outcome.planId,
        );
      } catch (error) {
        if (
          requester.grantId ||
          !requester.preparedPrincipal ||
          !(error instanceof DomainError)
        )
          throw error;
        principal = requester.preparedPrincipal;
        inspected = tx.inspectPrepared(
          authorized.actor,
          principal,
          run.outcome.planId,
        );
      }
      const scope = preparedPlanScope(
        tx.read(),
        inspected,
        authorized.grant.projectIds,
      );
      grants.assertScope(authorized.grant, {
        workflow: run.workflow,
        ...scope,
      });
      const plan = tx.getPrepared(
        authorized.actor,
        principal,
        run.outcome.planId,
      );
      // Scoped credentials never receive private authored payloads, raw preimages
      // from an ordinary account plan, or model-facing narrative snapshots.
      return requester.grantId
        ? {
            ...plan,
            summary: "Prepared internal work",
            steps: plan.steps.map((step) => ({
              key: step.key,
              action: step.action,
              payload: {},
              result: {},
            })),
            effects: inspected.operationalProjection ? plan.effects : [],
            receipt: undefined,
          }
        : plan;
    });
  }
  function getContext(request: Request, id: string) {
    return access(request, (tx, requester) => {
      const run = engine.getTx(tx, requester, id),
        authorized = grants.authorize(run.grantId, tx.read()),
        projectId = run.outcome?.projectId;
      if (run.workflow !== "project-risk" || !projectId)
        throw new DomainError(404, "This run has no project context.");
      grants.assertScope(authorized.grant, {
        workflow: "project-risk",
        projectIds: [projectId],
        actions: [],
        steps: 1,
      });
      return projectContext(
        tx.read(),
        { ...authorized.actor, financeAccess: false },
        projectId,
        { selfIdentity: false, limit: 20 },
      );
    });
  }
  function mount(app: Express) {
    const route =
      (
        work: (req: Request) => Promise<unknown> | unknown,
      ): import("express").RequestHandler =>
      async (req, res) => {
        try {
          res.json(await work(req));
        } catch (error) {
          if (error instanceof DomainError)
            res.status(error.status).json(domainErrorBody(error));
          else {
            console.error(
              "Agent workflow request failed",
              error instanceof Error ? error.name : "Unknown",
            );
            res
              .status(500)
              .json({
                error:
                  "The agent workflow request could not finish. Retry the same request key if its outcome is unconfirmed.",
              });
          }
        }
      };
    app.get("/api/agent-grants", route(listGrants));
    app.post(
      "/api/agent-grants",
      route((req) => createGrant(req, req.body)),
    );
    app.post(
      "/api/agent-grants/:id/revoke",
      route((req) => {
        browserOnly(req);
        return access(
          req,
          (tx, _requester, who) => ({
            grant: grants.revoke(String(req.params.id), tx.read(), who),
          }),
          true,
        );
      }),
    );
    app.get("/api/agent-runs/workflows", route(listWorkflows));
    app.get("/api/agent-runs", route(listRuns));
    app.post(
      "/api/agent-runs",
      route((req) => startRun(req, req.body)),
    );
    app.post(
      "/api/agent-runs/delegate",
      route((req) =>
        access(
          req,
          (tx, requester) => {
            const parsed = z
              .object({ parentId: z.string().uuid(), grant: z.unknown() })
              .strict()
              .safeParse(req.body);
            if (!parsed.success)
              throw new DomainError(
                400,
                "Provide a parent delegation and narrower grant.",
              );
            const parent = grants.authorize(parsed.data.parentId, tx.read());
            if (
              parent.owner.userId !== requester.ownerUserId ||
              parent.actor.id !== requester.actorId ||
              (requester.grantId && requester.grantId !== parent.grant.id)
            )
              throw new DomainError(404, "Delegation not found.");
            return grants.delegate(
              parent.grant.id,
              tx.read(),
              parsed.data.grant,
            );
          },
          true,
        ),
      ),
    );
    app.get(
      "/api/agent-runs/:id/plan",
      route((req) => getPlan(req, String(req.params.id))),
    );
    app.get(
      "/api/agent-runs/:id/context",
      route((req) => getContext(req, String(req.params.id))),
    );
    app.get(
      "/api/agent-runs/:id/report",
      route((req) => getReport(req, String(req.params.id))),
    );
    app.get(
      "/api/agent-runs/:id",
      route((req) => getRun(req, String(req.params.id))),
    );
    app.post(
      "/api/agent-runs/:id/approve",
      route((req) => approveRun(req, String(req.params.id))),
    );
    app.post(
      "/api/agent-runs/:id/cancel",
      route((req) =>
        access(
          req,
          (tx, requester) =>
            engine.cancelTx(tx, requester, String(req.params.id)),
          true,
        ),
      ),
    );
    app.post(
      "/api/agent-runs/:id/retry",
      route((req) =>
        access(
          req,
          (tx, requester) =>
            engine.retryTx(tx, requester, String(req.params.id)),
          true,
        ),
      ),
    );
  }
  return {
    grants,
    engine,
    tick: engine.tick,
    close: () => engine.close(),
    mount,
    listWorkflows,
    listRuns,
    startRun,
    startAssistantRun,
    getRun,
    getPlan,
    getContext,
    getReport,
    approveRun,
  };
}
