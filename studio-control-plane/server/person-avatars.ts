import type { Express, Request } from "express";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Person, StudioState } from "../shared/types.js";
import { visibleState } from "./domain.js";
import { suppliedProfile } from "./team-profiles.js";

export function mountPersonAvatarRoutes({
  app,
  readAuthorizedSnapshot,
  runExclusive,
}: {
  app: Express;
  readAuthorizedSnapshot: (
    request: Request,
  ) => Promise<{ state: StudioState; actor: Person | null }>;
  runExclusive: <T>(work: () => Promise<T> | T) => Promise<T>;
}) {
  app.get("/api/people/:personId/avatar", async (req, res, next) => {
    try {
      await runExclusive(async () => {
        const { state, actor } = await readAuthorizedSnapshot(req);
        if (!actor) {
          res.status(401).json({ error: "Sign in to view team portraits." });
          return;
        }
        const person = visibleState(state, actor).people.find(
          (member) => member.id === req.params.personId,
        );
        const original =
          person && state.people.find((member) => member.id === person.id);
        const profile = original && suppliedProfile(original);
        if (!profile) {
          res.status(404).json({ error: "Portrait not available." });
          return;
        }
        // The filename comes only from the verified registry, never a request.
        const path = fileURLToPath(
          new URL(`./assets/team/${profile.asset}`, import.meta.url),
        );
        if (!existsSync(path)) {
          res.status(404).json({ error: "Portrait not available." });
          return;
        }
        res.setHeader("Cache-Control", "private, no-store");
        res.sendFile(basename(path), { root: dirname(path), dotfiles: "deny" });
      });
    } catch (error) {
      next(error);
    }
  });
}
