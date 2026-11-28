import {
  operationalCollections,
  operationalRecords,
  operationalSourceHash,
  operationalReview,
  operationalFieldAllowed,
} from "./operational-review.js";
import { backupInstructions } from "./backup-instructions.js";
import { effortPreview } from "./agreement-coverage.js";
import { canAccessFinance } from "../shared/permissions.js";
import {
  resolveWork,
  workCandidates,
  type WorkCandidate,
} from "../shared/work-references.js";
import { clientCodeSuggestions } from "../shared/work-references.js";
import type { Express, Request } from "express";
import type { Person, StudioState } from "../shared/types.js";
import { visibleState } from "./domain.js";

export function mountStudioDataRoutes({
  app,
  readAuthorizedSnapshot,
  now,
  dbPath,
  runExclusive = async (work) => work(),
}: {
  app: Express;
  dbPath: string;
  readAuthorizedSnapshot: (
    request: Request,
  ) => Promise<{ state: StudioState; actor: Person | null }>;
  now: () => Date;
  runExclusive?: <T>(work: () => Promise<T> | T) => Promise<T>;
}) {
  app.get("/api/operational-review", async (req, res, next) => {
    try {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor || !canAccessFinance(actor)) {
        res.status(403).json({ error: "Partner permission required" });
        return;
      }
      const collection = operationalCollections.find(
        (c) => c === req.query.collection,
      );
      if (!collection) {
        res.status(400).json({ error: "Choose a record type" });
        return;
      }
      const record = operationalRecords(state, collection).find(
        (r) => r.id === req.query.id,
      );
      if (!record) {
        res.status(404).json({ error: "Record not found" });
        return;
      }
      const review = operationalReview(state, collection, record);
      const fields = Object.fromEntries(
        Object.entries(record).filter(
          ([key, value]) =>
            typeof value === "string" &&
            operationalFieldAllowed(collection, record, key),
        ),
      );
      res.json({
        sourceHash: operationalSourceHash(collection, record),
        fields,
        review: review ?? null,
        private: record.audience === "finance",
      });
    } catch (error) {
      next(error);
    }
  });
  const referenceIndexes = new Map<string, WorkCandidate[]>();
  app.get("/api/work/effort-preview", async (req, res, next) => {
    try {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor || !canAccessFinance(actor)) {
        res
          .status(403)
          .json({ error: "Financial Partner permission required" });
        return;
      }
      const groupKind = req.query.groupKind;
      if (groupKind !== "project" && groupKind !== "deliverable") {
        res.status(400).json({ error: "Choose a project or deliverable" });
        return;
      }
      res.json(
        effortPreview(state, {
          periodId: String(req.query.periodId ?? ""),
          groupKind,
          groupId: String(req.query.groupId ?? ""),
          replace: req.query.replace === "true",
        }),
      );
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/work/resolve", async (req, res, next) => {
    try {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) {
        res
          .status(401)
          .json({
            error: "Sign in to continue",
            code: "AUTH_REQUIRED",
            recovery: "Connect with helm login --pair or sign in to Helm.",
          });
        return;
      }
      const input = String(req.query.q ?? "").slice(0, 1000),
        visible = visibleState(state, actor),
        permitted = new Set(visible.organizations.map((c) => c.id));
      const aliases = Object.fromEntries(
        (state.workReferenceRegistry?.clientCodes ?? [])
          .filter((c) => permitted.has(c.organizationId))
          .map((c) => [c.code, c.organizationId]),
      );
      const key = JSON.stringify([
        state.studio.id,
        state.revision,
        actor.id,
        actor.type,
        actor.role,
        actor.financeAccess,
        actor.projectIds,
      ]);
      let directory = referenceIndexes.get(key);
      if (!directory) {
        directory = workCandidates(visible);
        referenceIndexes.set(key, directory);
        if (referenceIndexes.size > 16)
          referenceIndexes.delete(referenceIndexes.keys().next().value!);
      }
      res.json(resolveWork(visible, input, { aliases, directory }));
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/work/client-codes", async (req, res, next) => {
    try {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (
        !actor ||
        actor.type === "Contractor" ||
        !["Partner", "Operations"].includes(actor.role)
      ) {
        res
          .status(403)
          .json({ error: "Client management permission required" });
        return;
      }
      const used = (state.workReferenceRegistry?.clientCodes ?? [])
        .filter((c) => c.organizationId !== req.query.id)
        .map((c) => c.code);
      res.json({
        suggestions: clientCodeSuggestions(
          String(req.query.name ?? "").slice(0, 200),
          used,
        ),
      });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/studio-data/export", async (req, res, next) => {
    try {
      await runExclusive(async () => {
        const { state, actor } = await readAuthorizedSnapshot(req);
        if (!actor) {
          res
            .status(401)
            .json({
              error: "Sign in to export your permitted records.",
              code: "AUTH_REQUIRED",
              recovery: "Connect with helm login --pair or sign in to Helm.",
            });
          return;
        }
        const exported = visibleState(state, actor);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="helm-records-${state.studio.today}.json"`,
        );
        res.json({
          format: "radish-studio-records",
          version: 1,
          exportedAt: now().toISOString(),
          scope: "Current account permissions",
          includesAccounts: false,
          includesAttachmentFiles: false,
          state: exported,
        });
      });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/studio-data/status", async (req, res, next) => {
    try {
      await runExclusive(async () => {
        const { state, actor } = await readAuthorizedSnapshot(req);
        if (!actor) {
          res
            .status(401)
            .json({
              error: "Sign in to inspect your records.",
              code: "AUTH_REQUIRED",
              recovery: "Connect with helm login --pair or sign in to Helm.",
            });
          return;
        }
        const visible = visibleState(state, actor);
        res.json({
          revision: state.revision,
          mode: state.demo ? "demo" : "private",
          backup:
            actor.role === "Partner" && actor.type !== "Contractor"
              ? backupInstructions(dbPath, now().toISOString())
              : null,
          canOperateBackups:
            actor.role === "Partner" && actor.type !== "Contractor",
          counts: {
            followUpCompletions: visible.followUpCompletions?.length ?? 0,
            interactions: visible.interactions?.length ?? 0,
            mixtapeContributors: visible.mixtapeContributors?.length ?? 0,
            mixtapeReleases: visible.mixtapeReleases?.length ?? 0,
            people: visible.people.length,
            contacts: visible.contacts?.length ?? 0,
            clients: visible.organizations.length,
            proposals: visible.proposals?.length ?? 0,
            governmentBids: visible.governmentBids?.length ?? 0,
            projects: visible.projects.length,
            assignments: visible.assignments.length,
            timeEntries: visible.timeEntries.length,
            invoices: visible.invoices.length,
          },
          exportScope:
            "Only the records and financial fields available to your account. Accounts, passwords, sessions, security tokens, and attachment files are excluded.",
        });
      });
    } catch (error) {
      next(error);
    }
  });
}
