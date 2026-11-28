import { randomUUID } from "node:crypto";
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import type { Person, StudioState, Receipt } from "../shared/types.js";
import type { TogglRow } from "../shared/toggl-import.js";
import { canAccessFinance } from "../shared/permissions.js";
import { DomainError, splitTimer } from "./domain.js";
import { previewTimeImport, rememberTimeImportPreview } from "./time-import.js";
import { fetchTogglHistoryBatch, type TogglCursor } from "./toggl-reports.js";
export function mountTimeImportRoutes({
  app,
  readAuthorizedSnapshot,
  serial,
  now,
  fetchImpl,
  commit,
}: {
  app: Express;
  readAuthorizedSnapshot: (
    r: Request,
  ) => Promise<{ state: StudioState; actor: Person | null }>;
  serial: (h: RequestHandler) => RequestHandler;
  now: () => Date;
  fetchImpl?: typeof fetch;
  commit: (request: Request, input: unknown) => Promise<Receipt>;
}) {
  const resumes = new Map<
    string,
    {
      actor: string;
      workspace: number;
      from: string;
      to: string;
      rows: TogglRow[];
      cursor: TogglCursor;
      expires: number;
    }
  >();
  const publicRow = (row: TogglRow, finance: boolean) => {
    if (finance) return row;
    const { amount, rate, currency, ...safe } = row;
    return safe;
  };
  // Preview is read-only and does not take the workspace write lock. Its token is bound to the revision that was reviewed.
  app.post("/api/time/import/preview", async (req, res, next) => {
    try {
      const { state, actor } = await readAuthorizedSnapshot(req);
      if (!actor) throw new DomainError(401, "Sign in to import time.");
      if (actor.type === "Contractor")
        throw new DomainError(
          403,
          "An internal studio account must import history.",
        );
      const preview = previewTimeImport(
          state,
          actor,
          req.body,
          now(),
          splitTimer,
        ),
        previewToken = rememberTimeImportPreview(state, actor, preview, now()),
        { input, ...result } = preview,
        finance = canAccessFinance(actor);
      res.json({
        ...result,
        mappings: ["Partner", "Operations"].includes(actor.role)
          ? result.mappings
          : (input.mappings ?? { people: {}, projects: {}, tasks: {} }),
        previewToken,
        preview: preview.preview.map(({ timer, plan, ...entry }) => ({
          ...entry,
          row: publicRow(entry.row, finance),
          portions: plan?.daily,
          ...(finance
            ? { costRateFallback: timer?.importMetadata?.costRateFallback }
            : {}),
        })),
        revision: state.revision,
      });
    } catch (error) {
      next(
        error instanceof DomainError
          ? error
          : new DomainError(
              422,
              error instanceof Error
                ? error.message
                : "The time import could not be read.",
            ),
      );
    }
  });
  app.post("/api/time/import/commit", async (req, res, next) => {
    try {
      const p = z
        .object({
          previewToken: z.string().min(1).max(200),
          expectedRevision: z.number().int().positive(),
          idempotencyKey: z.string().min(8).max(200),
        })
        .strict()
        .parse(req.body);
      const receipt = await commit(req, {
        action: "time.import.batch",
        payload: { previewToken: p.previewToken },
        expectedRevision: p.expectedRevision,
        idempotencyKey: p.idempotencyKey,
      });
      res.json({ receipt, serverTime: now().toISOString() });
    } catch (error) {
      next(
        error instanceof DomainError
          ? error
          : new DomainError(
              422,
              error instanceof Error
                ? error.message
                : "This import chunk could not be saved. Review the source again; rows already imported are preserved and skipped on re-import.",
            ),
      );
    }
  });
  app.post("/api/time/import/toggl", async (req, res, next) => {
    try {
      const { actor } = await readAuthorizedSnapshot(req);
      if (
        !actor ||
        actor.type === "Contractor" ||
        !["Partner", "Operations"].includes(actor.role)
      )
        throw new DomainError(
          403,
          "A studio time manager must fetch team history.",
        );
      const p = z
        .object({
          token: z.string().min(1).max(500),
          workspaceId: z.number().int().positive(),
          from: z.iso.date(),
          to: z.iso.date(),
          resume: z.string().max(200).optional(),
        })
        .strict()
        .parse(req.body);
      if (p.from > p.to)
        throw new DomainError(400, "Choose a valid date range.");
      for (const [id, value] of resumes)
        if (value.expires < now().getTime()) resumes.delete(id);
      const previous = p.resume ? resumes.get(p.resume) : undefined;
      if (
        p.resume &&
        (!previous ||
          previous.actor !== actor.id ||
          previous.workspace !== p.workspaceId ||
          previous.from !== p.from ||
          previous.to !== p.to)
      )
        throw new DomainError(
          422,
          "This Toggl fetch cannot be resumed. Fetch the date range again.",
        );
      const result = await fetchTogglHistoryBatch(
        p.token,
        p.workspaceId,
        p.from,
        p.to,
        fetchImpl,
        undefined,
        previous?.cursor,
        previous?.rows,
      );
      const current = await readAuthorizedSnapshot(req);
      if (
        !current.actor ||
        current.actor.id !== actor.id ||
        current.actor.type === "Contractor" ||
        !["Partner", "Operations"].includes(current.actor.role)
      )
        throw new DomainError(
          409,
          "Your access changed while fetching Toggl history. Fetch again with your current access.",
        );
      if (p.resume) resumes.delete(p.resume);
      let resume: string | undefined;
      if (result.cursor) {
        while (resumes.size >= 3) resumes.delete(resumes.keys().next().value!);
        resume = randomUUID();
        resumes.set(resume, {
          actor: actor.id,
          workspace: p.workspaceId,
          from: p.from,
          to: p.to,
          rows: result.rows,
          cursor: result.cursor,
          expires: now().getTime() + 24 * 3600000,
        });
      }
      res.json({
        rows: result.rows.map((row) =>
          publicRow(row, canAccessFinance(current.actor!)),
        ),
        partial: result.partial,
        message: result.message,
        resume,
      });
    } catch (error) {
      next(
        error instanceof DomainError
          ? error
          : new DomainError(
              422,
              error instanceof Error
                ? error.message
                : "The time import could not be read.",
            ),
      );
    }
  });
}
