import {
  filterTime,
  detailedTimeHeaderFor,
  detailedTimeRows,
  groupTime,
  timeCSV,
  timeTotals,
} from "../shared/time-reports.js";
import { canAccessFinance } from "../shared/permissions.js";
import { randomUUID } from "node:crypto";
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import type { Person, StudioState } from "../shared/types.js";
import { DomainError, visibleState } from "./domain.js";
import { publishContractorIdentity } from "./contractor-onboarding.js";

const previewInput = z
  .object({
    personId: z.string().min(1).max(200).optional(),
    projectIds: z.array(z.string().min(1).max(200)).max(200),
    contactPersonId: z.string().min(1).max(200).optional(),
  })
  .strict();
const exportInput = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    personId: z.string().max(200).optional(),
    projectId: z.string().max(200).optional(),
    clientId: z.string().max(200).optional(),
    classification: z
      .enum(["all", "billable", "non-billable", "internal"])
      .optional(),
    phase: z.string().max(200).optional(),
    text: z.string().max(500).optional(),
    tag: z.string().max(100).optional(),
    group: z.enum(["client", "project", "task", "person", "phase"]).optional(),
    subgroup: z
      .enum(["client", "project", "task", "person", "phase", ""])
      .optional(),
    format: z.enum(["summary", "detailed"]).optional(),
  })
  .strict();
const csvCell = (value: unknown) => {
  let text = value == null ? "" : String(value);
  if (/^[\s]*[=+@\-\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};

/** Read-only preparation. A preview never grants access or creates a session. */
export function contractorPreview(
  state: StudioState,
  actor: Person,
  raw: unknown,
) {
  if (
    actor.active === false ||
    actor.type === "Contractor" ||
    actor.role !== "Partner"
  )
    throw new DomainError(
      403,
      "Only an internal Partner can preview contractor access.",
    );
  const input = previewInput.parse(raw);
  if (new Set(input.projectIds).size !== input.projectIds.length)
    throw new DomainError(422, "Choose each project only once.");
  if (
    input.projectIds.some(
      (id) => !state.projects.some((project) => project.id === id),
    )
  )
    throw new DomainError(404, "A selected project is no longer available.");
  const existing = input.personId
    ? state.people.find((person) => person.id === input.personId)
    : undefined;
  if (input.personId && !existing)
    throw new DomainError(404, "Person not found.");
  const publishesContact =
    Boolean(input.contactPersonId) ||
    !existing ||
    existing.type !== "Contractor";
  const contactId =
    input.contactPersonId ??
    (publishesContact ? actor.id : existing?.contractorContactId);
  const contact = state.people.find(
    (person) =>
      person.id === contactId &&
      person.active !== false &&
      person.type !== "Contractor",
  );
  if (publishesContact && !contact)
    throw new DomainError(422, "Choose an active internal contact.");
  const candidate: Person = {
    ...(existing ?? {
      id: `preview-${randomUUID()}`,
      name: "Contractor preview",
      initials: "CP",
      title: "Contractor",
      color: "#64748b",
      weeklyCapacity: null,
    }),
    type: "Contractor",
    role: "Designer",
    financeAccess: false,
    active: true,
    projectIds: input.projectIds,
    contractorContactId: contactId,
  };
  const temporary = structuredClone(state);
  temporary.people = temporary.people
    .filter((person) => person.id !== candidate.id)
    .concat(candidate);
  const at = new Date().toISOString();
  publishContractorIdentity(temporary, candidate, actor.id, at);
  if (publishesContact)
    publishContractorIdentity(
      temporary,
      temporary.people.find((person) => person.id === contact!.id)!,
      actor.id,
      at,
    );
  const projected = visibleState(temporary, candidate);
  const readiness = projected.projects.map((project) => ({
    projectId: project.id,
    issues: [
      ...(![
        project.brief,
        project.description,
        project.purpose,
        project.direction,
      ].some((value) => value.trim())
        ? ["Publish a readable project brief or direction."]
        : []),
      ...(!project.links.length
        ? [
            "Publish at least one working file link and confirm external access.",
          ]
        : []),
      ...(!state.people.some(
        (person) =>
          person.id === project.deliveryOwnerId &&
          person.active !== false &&
          person.type !== "Contractor",
      )
        ? ["Choose an active internal delivery contact."]
        : []),
      ...(!project.agreedDate && !project.forecastDate
        ? ["Confirm the next project date."]
        : []),
      ...(projected.assignments.some(
        (task) =>
          task.projectId === project.id &&
          !task.abandoned &&
          task.status !== "Done" &&
          !state.people.some(
            (person) =>
              person.id === task.reviewerId &&
              person.id !== task.makerId &&
              person.active !== false &&
              (person.type !== "Contractor" ||
                person.projectIds.includes(project.id)),
          ),
      )
        ? ["Some open tasks still need an active reviewer with project access."]
        : []),
    ],
  }));
  return {
    revision: state.revision,
    projectRevisions: Object.fromEntries(
      projected.projects.map((project) => [project.id, project.revision]),
    ),
    state: projected,
    readiness,
  };
}

export function mountContractorRoutes({
  app,
  readAuthorizedSnapshot,
  serial,
}: {
  app: Express;
  readAuthorizedSnapshot: (
    request: Request,
  ) => Promise<{ state: StudioState; actor: Person | null }>;
  serial: (handler: RequestHandler) => RequestHandler;
}) {
  app.post(
    "/api/contractors/preview",
    serial(async (req, res, next) => {
      try {
        const { state, actor } = await readAuthorizedSnapshot(req);
        if (!actor) throw new DomainError(401, "Sign in to preview access.");
        res.json(contractorPreview(state, actor, req.body));
      } catch (error) {
        next(error);
      }
    }),
  );
  const report = (download: boolean): RequestHandler =>
    serial(async (req, res, next) => {
      try {
        const { state, actor } = await readAuthorizedSnapshot(req);
        if (!actor) throw new DomainError(401, "Sign in to view time.");
        const parsed = exportInput.safeParse(req.query);
        if (!parsed.success)
          throw new DomainError(400, "Choose valid report dates and filters.");
        const filters = parsed.data;
        if (filters.from && filters.to && filters.from > filters.to)
          throw new DomainError(
            400,
            "The end date must follow the start date.",
          );
        const manager =
          actor.type !== "Contractor" &&
          ["Partner", "Operations"].includes(actor.role);
        if (!manager && filters.personId && filters.personId !== actor.id)
          throw new DomainError(403, "You can report only your own time.");
        const view = visibleState(state, actor),
          entries = filterTime(view, {
            ...filters,
            personId: manager ? filters.personId : actor.id,
          }),
          summary = groupTime(view, entries, filters.group, filters.subgroup);
        if (!download) {
          res.json({
            entries,
            summary,
            totals: timeTotals(entries),
            timezone: state.studio.timezone,
          });
          return;
        }
        const rows =
          filters.format === "summary"
            ? [
                [
                  "Group",
                  ...((filters.subgroup ?? "project") ? ["Subgroup"] : []),
                  ...((filters.group ?? "client") === "client" &&
                  (filters.subgroup ?? "project") === "project"
                    ? ["Task"]
                    : []),
                  "Hours",
                  "Billable hours",
                  "Billable %",
                  "Entries",
                ],
                ...summary.map((r) => [
                  ...r.labels,
                  Number(r.hours.toFixed(4)),
                  Number(r.billableHours.toFixed(4)),
                  Number(r.billablePercent.toFixed(2)),
                  r.count,
                ]),
              ]
            : [
                detailedTimeHeaderFor(canAccessFinance(actor)),
                ...detailedTimeRows(view, entries, canAccessFinance(actor)),
              ];
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="helm-time-${state.studio.today}.csv"`,
        );
        res.send(timeCSV(rows));
      } catch (error) {
        next(error);
      }
    });
  app.get("/api/time/export", report(true));
  app.get("/api/time/reports", report(false));
}
