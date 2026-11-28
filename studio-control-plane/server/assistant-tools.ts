import { ontologyCatalog, ontologyVersion } from "./ontology/registry.js";
import {
  queryProjectedOntology,
  ontologyQuerySchema,
} from "./ontology/query.js";
import {
  projectContextFromProjection,
  projectContextSchema,
} from "./ontology/project-context.js";
import {
  canonicalCrmId,
  crmContactDisplay,
  visibleCrmRecords,
} from "../shared/crm-records.js";
import {
  resolveWork,
  fullWorkLabel,
  workCandidates,
} from "../shared/work-references.js";
import { z } from "zod";
import { canAccessFinance } from "../shared/permissions.js";
import type {
  AssistantColumn,
  AssistantMetric,
  AssistantRecordLink,
  AssistantRow,
  AssistantView,
} from "../shared/assistant.js";
import type {
  Assignment,
  Person,
  Project,
  StudioEvent,
  StudioState,
  TimeEntry,
} from "../shared/types.js";

/**
 * Read tools for the Helm assistant. Every tool receives the actor's
 * permission-filtered state (`visibleState`), so a tool can only repeat what the
 * person could already open in Helm. Tools also register datasets; the server,
 * not the model, turns those datasets into the views the agent box may render.
 */
export interface Dataset {
  id: string;
  title: string;
  columns: AssistantColumn[];
  rows: AssistantRow[];
  truncated: boolean;
  chart?: {
    valueKey: string;
    unit: string;
    valueLabel: string;
    categoryLabel: string;
    period: string;
  };
  metrics?: AssistantMetric[];
  gauge?: { value: number; max: number; label: string; detail: string };
  records?: boolean;
}
export interface ToolContext {
  state: StudioState;
  actor: Person;
  datasets: Dataset[];
}
type ToolDefinition<S extends z.ZodObject> = {
  name: string;
  description: string;
  input: S;
  run: (context: ToolContext, input: z.output<S>) => unknown;
};
const tool = <S extends z.ZodObject>(definition: ToolDefinition<S>) =>
  definition as unknown as ToolDefinition<z.ZodObject>;

const ROW_LIMIT = 50;
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clip = (value: unknown, length = 240) =>
  typeof value === "string"
    ? value.length > length
      ? value.slice(0, length - 1) + "…"
      : value
    : value;
const round = (value: number, places = 2) =>
  Math.round(value * 10 ** places) / 10 ** places;
const nameOf = (
  rows: { id: string; name: string }[],
  id: string | null | undefined,
  fallback = "",
) => rows.find((row) => row.id === id)?.name ?? fallback;
const projectLink = (id: string): AssistantRecordLink => ({
  kind: "project",
  id,
});
const matches = (query: string, ...values: (string | null | undefined)[]) => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = values.filter(Boolean).join(" ").toLowerCase();
  return terms.every((term) => text.includes(term));
};
const weekStart = (date: string) => {
  const day = new Date(date + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
};
const addDays = (date: string, days: number) => {
  const day = new Date(date + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
};
const currencyUnits = (cents: number) => round(cents / 100);
/** Event instants as studio wall-clock text ("2026-10-12 09:30"), so the model never converts time zones. */
function localTime(instant: string, timeZone: string, dateOnly = false) {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return instant;
  const part = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((row) => [row.type, row.value]),
  );
  return (
    `${part.year}-${part.month}-${part.day}` +
    (dateOnly ? "" : ` ${part.hour}:${part.minute}`)
  );
}

function register(context: ToolContext, dataset: Omit<Dataset, "id">) {
  const id = `d${context.datasets.length}`;
  context.datasets.push({ ...dataset, id });
  return id;
}
/** The model sees compact rows; the browser sees the same rows with record links. */
function tableResult(
  context: ToolContext,
  title: string,
  columns: AssistantColumn[],
  all: AssistantRow[],
  extra: Partial<
    Omit<Dataset, "id" | "title" | "columns" | "rows" | "truncated">
  > = {},
  limit = ROW_LIMIT,
  offset = 0,
) {
  const rows = all.slice(offset, offset + limit);
  const dataset = register(context, {
    title,
    columns,
    rows,
    truncated: all.length > rows.length,
    ...extra,
  });
  return {
    dataset,
    title,
    total: all.length,
    shown: rows.length,
    offset,
    nextOffset: offset + rows.length < all.length ? offset + rows.length : null,
    rows: rows.map((row) => ({ id: row.key, ...row.cells })),
  };
}

const collections = [
  "contacts",
  "interactions",
  "agreements",
  "service_periods",
  "projects",
  "assignments",
  "clients",
  "people",
  "opportunities",
  "deliverables",
  "reviews",
  "events",
  "invoices",
  "time_entries",
  "changes",
  "proposals",
  "activities",
] as const;
type Collection = (typeof collections)[number];

/** Narrows every collection to one client's records, so list_records can answer "what are we doing for this client". */
function clientScope(state: StudioState, clientId: string): StudioState {
  const projects = new Set(
      state.projects.filter((p) => p.clientId === clientId).map((p) => p.id),
    ),
    inClient = (row: { projectId: string | null }) =>
      !!row.projectId && projects.has(row.projectId);
  const agreementIds = new Set(
    (state.agreements ?? [])
      .filter((a) => a.clientId === clientId)
      .map((a) => a.id),
  );
  return {
    ...state,
    contacts: (state.contacts ?? []).filter((c) =>
      c.affiliations.some((a) => a.organizationId === clientId),
    ),
    interactions: (state.interactions ?? []).filter(
      (i) => i.organizationId === clientId,
    ),
    agreements: (state.agreements ?? []).filter((a) => agreementIds.has(a.id)),
    servicePeriods: (state.servicePeriods ?? []).filter((p) =>
      agreementIds.has(p.agreementId),
    ),
    projects: state.projects.filter((p) => projects.has(p.id)),
    assignments: state.assignments.filter(inClient),
    deliverables: state.deliverables.filter(inClient),
    reviews: state.reviews.filter(inClient),
    invoices: state.invoices.filter(inClient),
    timeEntries: state.timeEntries.filter(inClient),
    changes: state.changes.filter(inClient),
    events: state.events.filter(inClient),
    activities: state.activities.filter(
      (row) => !!row.projectId && projects.has(row.projectId),
    ),
    opportunities: state.opportunities.filter(
      (o) => o.organizationId === clientId,
    ),
    organizations: state.organizations.filter((o) => o.id === clientId),
    proposals: (state.proposals ?? []).filter(
      (p) => p.organizationId === clientId,
    ),
  };
}
function listRows(
  state: StudioState,
  collection: Collection,
  filter: {
    projectId?: string;
    personId?: string;
    status?: string;
    from?: string;
    to?: string;
    query?: string;
  },
): { columns: AssistantColumn[]; rows: AssistantRow[] } {
  const project = (id: string | null | undefined) =>
    nameOf(state.projects, id, id ? "Unknown project" : "Internal");
  const person = (id: string | null | undefined) =>
    nameOf(state.people, id, id ? "Unknown person" : "Unassigned");
  const client = (id: string | null | undefined) =>
    nameOf(state.organizations, id, "Unknown client");
  const inRange = (date: string | null | undefined) =>
    !!date &&
    (!filter.from || date >= filter.from) &&
    (!filter.to || date <= filter.to);
  const datesFiltered = !!(filter.from || filter.to);
  const status = (value: string) =>
    !filter.status || value.toLowerCase() === filter.status.toLowerCase();
  const q = filter.query?.trim() ?? "";
  switch (collection) {
    case "contacts":
      return {
        columns: [
          { key: "name", label: "Contact" },
          { key: "emails", label: "Email" },
          { key: "companies", label: "Companies" },
        ],
        rows: visibleCrmRecords(state, "contact")
          .map((contact) => crmContactDisplay(state, contact))
          .filter((c) => !q || matches(q, c.name, ...c.emails))
          .map((c) => ({
            key: c.id,
            cells: {
              name: c.name,
              emails: c.emails.join(", "),
              companies: c.affiliations
                .map((a) => client(a.organizationId))
                .join(", "),
            },
          })),
      };
    case "interactions":
      return {
        columns: [
          { key: "kind", label: "Touch" },
          { key: "date", label: "Date" },
          { key: "company", label: "Company" },
          { key: "summary", label: "Summary" },
        ],
        rows: (state.interactions ?? [])
          .filter(
            (i) =>
              (!filter.projectId || i.projectId === filter.projectId) &&
              (!filter.personId || i.authorId === filter.personId) &&
              (!datesFiltered || inRange(i.occurredOn)) &&
              (!q || matches(q, i.summary, client(i.organizationId))),
          )
          .map((i) => ({
            key: i.id,
            cells: {
              kind: i.kind,
              date: i.occurredOn,
              company: client(i.organizationId),
              summary: i.summary,
            },
          })),
      };
    case "agreements":
      return {
        columns: [
          { key: "title", label: "Agreement" },
          { key: "reference", label: "Reference" },
          { key: "client", label: "Client" },
          { key: "status", label: "Latest version" },
        ],
        rows: (state.agreements ?? [])
          .filter(
            (a) =>
              (!q || matches(q, a.title, a.reference)) &&
              (!filter.projectId ||
                state.workCoverage?.some(
                  (c) =>
                    c.agreementId === a.id && c.projectId === filter.projectId,
                )),
          )
          .map((a) => ({
            key: a.id,
            cells: {
              title: a.title,
              reference: a.reference ?? "",
              client: client(a.clientId),
              status: a.versions.at(-1)?.status ?? "Unresolved",
            },
          })),
      };
    case "service_periods":
      return {
        columns: [
          { key: "label", label: "Service period" },
          { key: "agreement", label: "Agreement" },
          { key: "start", label: "Start" },
          { key: "end", label: "End" },
        ],
        rows: (state.servicePeriods ?? [])
          .filter(
            (p) =>
              (!q || matches(q, p.label)) &&
              (!filter.projectId ||
                state.workCoverage?.some(
                  (c) =>
                    c.agreementId === p.agreementId &&
                    c.projectId === filter.projectId,
                )),
          )
          .map((p) => ({
            key: p.id,
            cells: {
              label: p.label,
              agreement:
                state.agreements?.find((a) => a.id === p.agreementId)
                  ?.reference ?? "",
              start: p.start,
              end: p.end,
            },
          })),
      };

    case "projects":
      return {
        columns: [
          { key: "name", label: "Project" },
          { key: "client", label: "Client" },
          { key: "status", label: "Status" },
          { key: "health", label: "Health" },
          { key: "phase", label: "Phase" },
          { key: "forecastDate", label: "Forecast" },
        ],
        rows: state.projects
          .filter(
            (p) =>
              status(p.status) &&
              (!filter.personId || p.memberIds.includes(filter.personId)) &&
              (!q || matches(q, p.name, client(p.clientId), p.description)),
          )
          .map((p) => ({
            key: p.id,
            link: projectLink(p.id),
            cells: {
              name: p.name,
              client: client(p.clientId),
              status: p.status,
              health: p.health,
              phase: p.phase,
              forecastDate: p.forecastDate ?? p.agreedDate,
            },
          })),
      };
    case "assignments":
      return {
        columns: [
          { key: "title", label: "Assignment" },
          { key: "project", label: "Project" },
          { key: "maker", label: "Maker" },
          { key: "status", label: "Status" },
          { key: "dueDate", label: "Due" },
          { key: "remainingHours", label: "Remaining h", numeric: true },
        ],
        rows: state.assignments
          .filter(
            (t) =>
              !t.abandoned &&
              status(t.status) &&
              (!filter.projectId || t.projectId === filter.projectId) &&
              (!filter.personId ||
                t.makerId === filter.personId ||
                t.reviewerId === filter.personId) &&
              (!datesFiltered || inRange(t.dueDate)) &&
              (!q || matches(q, t.title, t.description, project(t.projectId))),
          )
          .sort((a, b) =>
            (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"),
          )
          .map((t) => ({
            key: t.id,
            link: { kind: "assignment", id: t.id },
            cells: {
              title: t.title,
              project: project(t.projectId),
              maker: person(t.makerId),
              reviewer: t.reviewerId ? person(t.reviewerId) : null,
              status: t.status,
              dueDate: t.dueDate,
              remainingHours: t.remainingHours,
              blocker: t.blocker ? (clip(t.blocker, 160) as string) : null,
            },
          })),
      };
    case "clients":
      return {
        columns: [
          { key: "name", label: "Client" },
          { key: "industry", label: "Industry" },
          { key: "contact", label: "Contact" },
          { key: "projects", label: "Projects", numeric: true },
        ],
        rows: visibleCrmRecords(state, "organization")
          .filter((o) => !q || matches(q, o.name, o.industry, o.contactName))
          .map((o) => ({
            key: o.id,
            link: { kind: "client", id: o.id },
            cells: {
              name: o.name,
              industry: o.industry,
              contact: o.contactName,
              projects: state.projects.filter((p) => p.clientId === o.id)
                .length,
            },
          })),
      };
    case "people":
      return {
        columns: [
          { key: "name", label: "Person" },
          { key: "title", label: "Title" },
          { key: "role", label: "Role" },
          { key: "type", label: "Type" },
          { key: "weeklyCapacity", label: "Weekly capacity h", numeric: true },
        ],
        rows: state.people
          .filter(
            (p) =>
              p.active !== false &&
              (!filter.projectId ||
                state.projects
                  .find((x) => x.id === filter.projectId)
                  ?.memberIds.includes(p.id)) &&
              (!q || matches(q, p.name, p.title)),
          )
          .map((p) => ({
            key: p.id,
            link: { kind: "person", id: p.id },
            cells: {
              name: p.name,
              title: p.title,
              role: p.role,
              type: p.type,
              weeklyCapacity: p.weeklyCapacity,
            },
          })),
      };
    case "opportunities":
      return {
        columns: [
          { key: "name", label: "Opportunity" },
          { key: "client", label: "Client" },
          { key: "stage", label: "Stage" },
          { key: "lifecycle", label: "Lifecycle" },
          { key: "nextAction", label: "Next action" },
          { key: "nextActionDate", label: "Next date" },
        ],
        rows: state.opportunities
          .filter(
            (o) =>
              (!filter.status || status(o.stage) || status(o.lifecycle)) &&
              (!filter.personId || o.ownerId === filter.personId) &&
              (!q || matches(q, o.name, client(o.organizationId))),
          )
          .map((o) => ({
            key: o.id,
            link: { kind: "page", id: "pipeline" },
            cells: {
              name: o.name,
              client: client(o.organizationId),
              stage: o.stage,
              lifecycle: o.lifecycle,
              nextAction: clip(o.nextAction, 120) as string,
              nextActionDate: o.nextActionDate,
              ...(o.valueCents != null
                ? { value: currencyUnits(o.valueCents), currency: o.currency }
                : {}),
            },
          })),
      };
    case "deliverables":
      return {
        columns: [
          { key: "title", label: "Deliverable" },
          { key: "project", label: "Project" },
          { key: "status", label: "Status" },
          { key: "dueDate", label: "Due" },
          { key: "obligationsOpen", label: "Open requirements", numeric: true },
        ],
        rows: state.deliverables
          .filter(
            (d) =>
              status(d.status) &&
              (!filter.projectId || d.projectId === filter.projectId) &&
              (!datesFiltered || inRange(d.dueDate)) &&
              (!q || matches(q, d.title, project(d.projectId))),
          )
          .map((d) => ({
            key: d.id,
            link: projectLink(d.projectId),
            cells: {
              title: d.title,
              project: project(d.projectId),
              status: d.status,
              dueDate: d.dueDate,
              obligationsOpen: d.obligations.filter((o) => !o.satisfied).length,
            },
          })),
      };
    case "reviews":
      return {
        columns: [
          { key: "assignment", label: "Assignment" },
          { key: "reviewer", label: "Reviewer" },
          { key: "status", label: "Status" },
          { key: "version", label: "Version", numeric: true },
          { key: "submittedAt", label: "Submitted" },
        ],
        rows: state.reviews
          .filter(
            (r) =>
              status(r.status) &&
              (!filter.projectId || r.projectId === filter.projectId) &&
              (!filter.personId ||
                r.reviewerId === filter.personId ||
                r.submittedBy === filter.personId),
          )
          .map((r) => ({
            key: r.id,
            link: { kind: "assignment", id: r.assignmentId },
            cells: {
              assignment:
                state.assignments.find((t) => t.id === r.assignmentId)?.title ??
                "Assignment",
              reviewer: person(r.reviewerId),
              submittedBy: person(r.submittedBy),
              status: r.status,
              version: r.version,
              submittedAt: r.submittedAt.slice(0, 10),
            },
          })),
      };
    case "events": {
      const zone = state.studio.timezone,
        local = (instant: string, allDay?: boolean) =>
          localTime(instant, zone, allDay);
      return {
        columns: [
          { key: "title", label: "Event" },
          { key: "start", label: "Starts" },
          { key: "project", label: "Project" },
          { key: "attendees", label: "Attendees", numeric: true },
        ],
        rows: state.events
          .filter(
            (e) =>
              e.status !== "Cancelled" &&
              (!filter.projectId || e.projectId === filter.projectId) &&
              (!filter.personId ||
                e.attendeeIds.includes(filter.personId) ||
                e.organizerId === filter.personId) &&
              (!datesFiltered || inRange(local(e.start, true))) &&
              (!q || matches(q, e.title, e.location)),
          )
          .sort((a, b) => a.start.localeCompare(b.start))
          .map((e) => ({
            key: e.id,
            link: { kind: "page", id: "calendar" },
            cells: {
              title: e.title,
              start: local(e.start, e.allDay),
              end: local(e.end, e.allDay),
              ...(e.allDay ? { allDay: true } : {}),
              project: e.projectId ? project(e.projectId) : null,
              attendees: e.attendeeIds.length,
              location: e.location,
            },
          })),
      };
    }
    case "invoices":
      return {
        columns: [
          { key: "number", label: "Invoice" },
          { key: "project", label: "Project" },
          { key: "status", label: "Status" },
          { key: "amount", label: "Amount", numeric: true },
          { key: "outstanding", label: "Outstanding", numeric: true },
          { key: "dueDate", label: "Due" },
        ],
        rows: state.invoices
          .filter(
            (i) =>
              status(i.status) &&
              (!filter.projectId || i.projectId === filter.projectId) &&
              (!datesFiltered || inRange(i.issueDate)),
          )
          .map((i) => ({
            key: i.id,
            link: { kind: "page", id: "finance" },
            cells: {
              number: i.number,
              project: project(i.projectId),
              status: i.status,
              currency: i.currency ?? state.studio.currency,
              amount: currencyUnits(i.amountCents),
              outstanding: ["Draft", "Void"].includes(i.status)
                ? 0
                : currencyUnits(Math.max(0, i.amountCents - i.paidCents)),
              issueDate: i.issueDate,
              dueDate: i.dueDate,
            },
          })),
      };
    case "time_entries":
      return {
        columns: [
          { key: "date", label: "Date" },
          { key: "person", label: "Person" },
          { key: "project", label: "Project" },
          { key: "hours", label: "Hours", numeric: true },
          { key: "billable", label: "Billable" },
          { key: "note", label: "Note" },
        ],
        rows: state.timeEntries
          .filter(
            (t) =>
              (!filter.projectId || t.projectId === filter.projectId) &&
              (!filter.personId || t.personId === filter.personId) &&
              (!datesFiltered || inRange(t.date)) &&
              (!q || matches(q, t.note, project(t.projectId))),
          )
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((t) => ({
            key: t.id,
            link: t.projectId
              ? projectLink(t.projectId)
              : { kind: "page", id: "time" },
            cells: {
              date: t.date,
              person: person(t.personId),
              project: project(t.projectId),
              phase: t.phase ?? null,
              hours: t.hours,
              billable: t.billable,
              note: clip(t.note, 120) as string,
            },
          })),
      };
    case "changes":
      return {
        columns: [
          { key: "title", label: "Change" },
          { key: "project", label: "Project" },
          { key: "classification", label: "Classification" },
          { key: "status", label: "Status" },
          { key: "hours", label: "Hours", numeric: true },
        ],
        rows: state.changes
          .filter(
            (c) =>
              status(c.status) &&
              (!filter.projectId || c.projectId === filter.projectId) &&
              (!q || matches(q, c.title)),
          )
          .map((c) => ({
            key: c.id,
            link: projectLink(c.projectId),
            cells: {
              title: c.title,
              project: project(c.projectId),
              classification: c.classification,
              status: c.status,
              hours: c.hours,
              requestedDate: c.requestedDate,
            },
          })),
      };
    case "proposals":
      return {
        columns: [
          { key: "name", label: "Proposal" },
          { key: "client", label: "Client" },
          { key: "startDate", label: "Starts" },
        ],
        rows: (state.proposals ?? [])
          .filter(
            (p) =>
              !p.archived &&
              (!q || matches(q, p.name, client(p.organizationId))),
          )
          .map((p) => ({
            key: p.id,
            link: { kind: "page", id: "proposals/" + p.id },
            cells: {
              name: p.name,
              client: client(p.organizationId),
              startDate: p.startDate,
              openQuestions: p.questions.filter((x) => !x.resolved).length,
            },
          })),
      };
    case "activities":
      return {
        columns: [
          { key: "createdAt", label: "When" },
          { key: "actor", label: "Person" },
          { key: "text", label: "Activity" },
        ],
        rows: state.activities
          .filter(
            (a) =>
              (!filter.projectId || a.projectId === filter.projectId) &&
              (!filter.personId || a.actorId === filter.personId) &&
              (!datesFiltered || inRange(a.createdAt.slice(0, 10))),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((a) => ({
            key: a.id,
            link: a.projectId
              ? projectLink(a.projectId)
              : { kind: "page", id: "activity" },
            cells: {
              createdAt: a.createdAt.slice(0, 16),
              actor: person(a.actorId),
              project: a.projectId ? project(a.projectId) : null,
              text: clip(a.text, 160) as string,
            },
          })),
      };
  }
}

const openWork = (task: Assignment) =>
  !task.abandoned && task.status !== "Done";
function groupTime(
  state: StudioState,
  entries: TimeEntry[],
  groupBy:
    | "project"
    | "person"
    | "client"
    | "day"
    | "week"
    | "billable"
    | "phase",
) {
  const groups = new Map<
    string,
    {
      label: string;
      hours: number;
      billable: number;
      link?: AssistantRecordLink;
    }
  >();
  for (const entry of entries) {
    const project = state.projects.find((p) => p.id === entry.projectId);
    const [key, label, link]: [
      string,
      string,
      AssistantRecordLink | undefined,
    ] =
      groupBy === "project"
        ? [
            entry.projectId ?? "internal",
            project?.name ?? "Internal",
            project ? projectLink(project.id) : undefined,
          ]
        : groupBy === "person"
          ? [
              entry.personId,
              nameOf(state.people, entry.personId, "Unknown person"),
              { kind: "person", id: entry.personId },
            ]
          : groupBy === "client"
            ? [
                project?.clientId ?? "internal",
                project
                  ? nameOf(
                      state.organizations,
                      project.clientId,
                      "Unknown client",
                    )
                  : "Internal",
                project ? { kind: "client", id: project.clientId } : undefined,
              ]
            : groupBy === "day"
              ? [entry.date, entry.date, undefined]
              : groupBy === "week"
                ? [
                    weekStart(entry.date),
                    "Week of " + weekStart(entry.date),
                    undefined,
                  ]
                : groupBy === "phase"
                  ? [
                      entry.phase ?? "none",
                      entry.phase ?? "No phase",
                      undefined,
                    ]
                  : [
                      entry.billable ? "billable" : "nonbillable",
                      entry.billable ? "Billable" : "Non-billable",
                      undefined,
                    ];
    const group = groups.get(key) ?? { label, hours: 0, billable: 0, link };
    group.hours += entry.hours;
    if (entry.billable) group.billable += entry.hours;
    groups.set(key, group);
  }
  const ordered = [...groups.entries()];
  ordered.sort(
    groupBy === "day" || groupBy === "week"
      ? (a, b) => a[0].localeCompare(b[0])
      : (a, b) => b[1].hours - a[1].hours,
  );
  return ordered;
}

export const assistantTools = [
  tool({
    name: "ontology_schema",
    description:
      "Discover typed studio objects and links. Omit type for a compact directory; supply a type name for its permitted fields and relationships. Discovery does not authorize writes.",
    input: z.object({ type: z.string().max(100).optional() }).strict(),
    run({ actor }, input) {
      const types = ontologyCatalog(actor);
      return {
        version: ontologyVersion,
        types: input.type
          ? types.filter((type) => type.name === input.type)
          : types.map((type) => ({
              name: type.name,
              description: type.description,
              links: type.links.map((link) => ({
                name: link.name,
                targetType: link.targetType,
              })),
            })),
      };
    },
  }),
  tool({
    name: "query_objects",
    description:
      "Query typed permitted objects with field selection, filters, ordering and one-hop links. Discover fields with ontology_schema. Continue using nextCursor with identical query parameters; a stale cursor requires restarting. Unknown fields are rejected.",
    input: ontologyQuerySchema.extend({
      limit: z.number().int().min(1).max(20).default(10),
    }),
    run(context, input) {
      const result = queryProjectedOntology(
        context.state,
        context.actor,
        input,
        { selfIdentity: false },
      );
      if (JSON.stringify(result).length > 14500)
        return {
          error:
            "This query is too large for chat. Reduce limit, select fewer fields or omit includes, then retry.",
          code: "ONTOLOGY_CHAT_RESULT_TOO_LARGE",
        };
      const rows: AssistantRow[] = result.data.map((row) => {
        const keys = Object.keys(row.properties)
          .filter((key) => key !== "id")
          .slice(0, 5);
        const kind =
          row.ref.type === "Project"
            ? "project"
            : row.ref.type === "Assignment"
              ? "assignment"
              : row.ref.type === "StudioPerson"
                ? "person"
                : undefined;
        return {
          key: row.ref.id,
          cells: Object.fromEntries(
            keys.map((key) => [
              key,
              Array.isArray(row.properties[key])
                ? (row.properties[key] as unknown[]).join(", ")
                : row.properties[key],
            ]),
          ) as AssistantRow["cells"],
          ...(kind
            ? { link: { kind, id: row.ref.id } as AssistantRecordLink }
            : {}),
        };
      });
      const dataset = register(context, {
        title: input.type,
        columns: Object.keys(rows[0]?.cells ?? {}).map((key) => ({
          key,
          label: key,
        })),
        rows,
        truncated: result.truncated,
      });
      return { ...result, dataset };
    },
  }),
  tool({
    name: "project_context",
    description:
      "Read a connected project explanation: purpose, recorded commitments and dates, deliverables, open work, current reviews, remaining effort, visible time and source evidence. Includes explicit missing-data and impact-coverage limits. Read-only; no schedule or commercial changes.",
    input: projectContextSchema.extend({
      limit: z.number().int().min(1).max(10).default(5),
    }),
    run(context, input) {
      const result = projectContextFromProjection(
        context.state,
        context.actor,
        input.projectId,
        { limit: input.limit },
      );
      if (JSON.stringify(result).length > 14500)
        return {
          error:
            "Project context exceeds the chat budget. Retry with a smaller limit or query individual objects.",
          code: "ONTOLOGY_CHAT_RESULT_TOO_LARGE",
        };
      const dataset = register(context, {
        title: result.project.name + " · connected work",
        columns: [
          { key: "title", label: "Assignment" },
          { key: "status", label: "Status" },
          { key: "dueDate", label: "Due" },
          { key: "remainingHours", label: "Remaining hours", numeric: true },
        ],
        rows: result.assignments.items.map((item) => ({
          key: item.ref.id,
          link: { kind: "assignment", id: item.ref.id },
          cells: {
            title: item.title,
            status: item.status,
            dueDate: item.dueDate,
            remainingHours: item.remainingHours,
          },
        })),
        truncated: result.assignments.truncated,
      });
      return { ...result, dataset };
    },
  }),
  tool({
    name: "studio_snapshot",
    description:
      "Start here for broad studio questions. Returns today, the signed-in person, record counts, and headline numbers about current work. For the person's own day, use my_day.",
    input: z.object({}).strict(),
    run(context) {
      const { state, actor } = context,
        today = state.studio.today;
      const open = state.assignments.filter(openWork),
        mine = open.filter((t) => t.makerId === actor.id);
      const overdue = open.filter((t) => t.dueDate && t.dueDate < today),
        blocked = open.filter((t) => t.blocker);
      const awaiting = state.reviews.filter(
        (r) => r.status === "Pending" && r.reviewerId === actor.id,
      );
      const metrics: AssistantMetric[] = [
        {
          label: "Active projects",
          value: state.projects.filter((p) => p.status === "Active").length,
          context: `${state.projects.length} visible in total`,
        },
        {
          label: "Open assignments",
          value: open.length,
          context: `${mine.length} assigned to you`,
        },
        {
          label: "Overdue",
          value: overdue.length,
          context: "Open assignments past their due date",
        },
        {
          label: "Reviews for you",
          value: awaiting.length,
          context: "Pending submissions awaiting your decision",
        },
      ];
      const dataset = register(context, {
        title: "Studio at a glance",
        columns: [],
        rows: [],
        truncated: false,
        metrics,
      });
      return {
        dataset,
        today,
        timezone: state.studio.timezone,
        studio: state.studio.name,
        currency: state.studio.currency,
        you: {
          id: actor.id,
          name:
            state.people.find((person) => person.id === actor.id)?.name ??
            "Team member",
          role: actor.role,
          type: actor.type,
          financeAccess: canAccessFinance(actor),
        },
        counts: {
          projects: state.projects.length,
          activeProjects: metrics[0]!.value,
          clients: state.organizations.length,
          people: state.people.filter((p) => p.active !== false).length,
          openAssignments: open.length,
          myOpenAssignments: mine.length,
          overdue: overdue.length,
          blocked: blocked.length,
          reviewsAwaitingYou: awaiting.length,
          opportunities: state.opportunities.length,
          invoices: state.invoices.length,
        },
        atRiskProjects: state.projects
          .filter((p) => p.status === "Active" && p.health !== "On track")
          .map((p) => ({ id: p.id, name: p.name, health: p.health }))
          .slice(0, 10),
      };
    },
  }),
  tool({
    name: "my_day",
    description:
      'Start here for "what should I focus on", "my day" or "what is on my plate". One call returns the signed-in person\'s open work, reviews waiting on them, work they review that is due soon, today\'s events in studio-local time, and every overdue assignment, with what is theirs marked.',
    input: z.object({}).strict(),
    run(context) {
      const { state, actor } = context,
        today = state.studio.today,
        zone = state.studio.timezone,
        soon = addDays(today, 2);
      const project = (id: string) =>
          nameOf(state.projects, id, "Unknown project"),
        person = (id: string | null) =>
          id ? nameOf(state.people, id, "Unknown person") : null;
      const due = (task: Assignment) =>
        !task.dueDate
          ? null
          : task.dueDate < today
            ? "overdue"
            : task.dueDate === today
              ? "today"
              : task.dueDate <= soon
                ? "soon"
                : "later";
      const brief = (task: Assignment) => ({
        id: task.id,
        title: task.title,
        project: project(task.projectId),
        status: task.status,
        dueDate: task.dueDate,
        due: due(task),
        remainingHours: task.remainingHours,
        ...(task.blocker ? { blocker: clip(task.blocker, 160) } : {}),
      });
      const open = state.assignments
        .filter(openWork)
        .sort((a, b) =>
          (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"),
        );
      const mine = open.filter((t) => t.makerId === actor.id),
        reviewing = open.filter(
          (t) =>
            t.reviewerId === actor.id &&
            t.makerId !== actor.id &&
            t.dueDate &&
            t.dueDate <= soon,
        );
      const overdue = open.filter((t) => t.dueDate && t.dueDate < today);
      const reviews = state.reviews
        .filter((r) => r.status === "Pending" && r.reviewerId === actor.id)
        .map((r) => {
          const task = state.assignments.find((t) => t.id === r.assignmentId);
          return {
            assignmentId: r.assignmentId,
            assignment: task?.title ?? "Assignment",
            project: project(r.projectId),
            submittedBy: person(r.submittedBy),
            submittedAt: r.submittedAt.slice(0, 10),
            version: r.version,
            assignmentDue: task?.dueDate ?? null,
          };
        });
      const events = state.events
        .filter(
          (e) =>
            e.status !== "Cancelled" &&
            localTime(e.start, zone, true) <= today &&
            localTime(e.end, zone, true) >= today,
        )
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((e) => ({
          title: e.title,
          start: localTime(e.start, zone, e.allDay),
          end: localTime(e.end, zone, e.allDay),
          ...(e.allDay ? { allDay: true } : {}),
          project: e.projectId ? project(e.projectId) : null,
          location: e.location,
          youAttend:
            e.organizerId === actor.id || e.attendeeIds.includes(actor.id),
        }));
      const yours = (task: Assignment) =>
        task.makerId === actor.id
          ? "maker"
          : task.reviewerId === actor.id
            ? "reviewer"
            : null;
      const metrics: AssistantMetric[] = [
        {
          label: "Your open work",
          value: mine.length,
          context: `${mine.filter((t) => due(t) === "overdue" || due(t) === "today").length} overdue or due today`,
        },
        {
          label: "Reviews for you",
          value: reviews.length,
          context: "Submissions awaiting your decision",
        },
        {
          label: "Events today",
          value: events.length,
          context: `${events.filter((e) => e.youAttend).length} you attend`,
        },
        {
          label: "Overdue",
          value: overdue.length,
          context: `${overdue.filter(yours).length} involve you`,
        },
      ];
      register(context, {
        title: "Your day",
        columns: [],
        rows: [],
        truncated: false,
        metrics,
      });
      const { columns, rows } = listRows(state, "assignments", {
          personId: actor.id,
        }),
        ids = new Set(mine.map((t) => t.id));
      tableResult(
        context,
        "Your open work",
        columns,
        rows.filter((row) => ids.has(row.key)),
        { records: true },
      );
      const late = new Set(overdue.map((t) => t.id)),
        all = listRows(state, "assignments", {});
      tableResult(
        context,
        "Overdue assignments",
        all.columns,
        all.rows.filter((row) => late.has(row.key)),
        { records: true },
      );
      return {
        today,
        timezone: zone,
        note:
          'Event times are studio-local. "reviewingDueSoon" is other people\'s work you review, due by ' +
          soon +
          "; it is not yours to make.",
        myOpenWork: mine.slice(0, 30).map(brief),
        reviewsWaitingOnYou: reviews.slice(0, 20),
        reviewingDueSoon: reviewing
          .slice(0, 20)
          .map((t) => ({ ...brief(t), maker: person(t.makerId) })),
        todayEvents: events.slice(0, 20),
        overdue: overdue
          .slice(0, 30)
          .map((t) => ({
            ...brief(t),
            maker: person(t.makerId),
            reviewer: person(t.reviewerId),
            yours: yours(t),
          })),
      };
    },
  }),
  tool({
    name: "search_records",
    description:
      "Find records by name, email or text across contacts, projects, clients, assignments, people, opportunities, deliverables and events. Use it to resolve names to IDs. Ambiguous names require choosing the intended record.",
    input: z
      .object({
        query: z.string().trim().min(1).max(200),
        limit: z.number().int().min(1).max(25).optional(),
      })
      .strict(),
    run(context, { query, limit = 12 }) {
      const { state } = context;
      const resolution = resolveWork(state, query);
      const references = new Set(resolution.candidates.map((c) => c.id));
      const records: {
        key: string;
        title: string;
        subtitle: string;
        badge?: string;
        link: AssistantRecordLink;
      }[] = [
        ...visibleCrmRecords(state, "contact")
          .map((contact) => crmContactDisplay(state, contact))
          .filter((contact) =>
            matches(
              query,
              contact.name,
              ...contact.emails,
              contact.phoneNumber,
            ),
          )
          .map((contact) => ({
            key: contact.id,
            title: contact.name,
            subtitle: "Contact · " + contact.emails.join(", "),
            link: { kind: "page", id: "contacts" } as AssistantRecordLink,
          })),
        ...(state.agreements ?? [])
          .filter(
            (a) => references.has(a.id) || matches(query, a.title, a.reference),
          )
          .map((a) => ({
            key: a.id,
            title: a.title,
            subtitle: `Agreement · ${a.reference}`,
            link: {
              kind: "page",
              id: "agreements/" + a.id,
            } as AssistantRecordLink,
          })),
        ...state.projects
          .filter(
            (p) =>
              references.has(p.id) ||
              matches(
                query,
                p.reference,
                p.name,
                nameOf(state.organizations, p.clientId),
              ),
          )
          .map((p) => ({
            key: p.id,
            title: p.name,
            subtitle: "Project · " + nameOf(state.organizations, p.clientId),
            badge: p.health,
            link: projectLink(p.id),
          })),
        ...visibleCrmRecords(state, "organization")
          .filter((o) => matches(query, o.code, o.name, o.industry))
          .map((o) => ({
            key: o.id,
            title: o.name,
            subtitle: "Client",
            link: { kind: "client", id: o.id } as AssistantRecordLink,
          })),
        ...state.assignments
          .filter(
            (t) =>
              !t.abandoned &&
              (references.has(t.id) || matches(query, t.reference, t.title)),
          )
          .map((t) => ({
            key: t.id,
            title: t.title,
            subtitle: "Assignment · " + nameOf(state.projects, t.projectId),
            badge: t.status,
            link: { kind: "assignment", id: t.id } as AssistantRecordLink,
          })),
        ...state.people
          .filter((p) => p.active !== false && matches(query, p.name, p.title))
          .map((p) => ({
            key: p.id,
            title: p.name,
            subtitle: "Person · " + p.title,
            link: { kind: "person", id: p.id } as AssistantRecordLink,
          })),
        ...state.opportunities
          .filter((o) => matches(query, o.name))
          .map((o) => ({
            key: o.id,
            title: o.name,
            subtitle: "Opportunity · " + o.stage,
            link: { kind: "page", id: "pipeline" } as AssistantRecordLink,
          })),
        ...state.deliverables
          .filter(
            (d) => references.has(d.id) || matches(query, d.reference, d.title),
          )
          .map((d) => ({
            key: d.id,
            title: d.title,
            subtitle: "Deliverable · " + nameOf(state.projects, d.projectId),
            badge: d.status,
            link: projectLink(d.projectId),
          })),
        ...state.events
          .filter((e) => e.status !== "Cancelled" && matches(query, e.title))
          .map((e) => ({
            key: e.id,
            title: e.title,
            subtitle:
              "Event · " + localTime(e.start, state.studio.timezone, e.allDay),
            link: { kind: "page", id: "calendar" } as AssistantRecordLink,
          })),
      ];
      const shown = records.slice(0, limit);
      const rows = shown.map((r) => ({
        key: r.key,
        link: r.link,
        cells: {
          title: r.title,
          kind: r.subtitle.split(" · ")[0]!,
          detail: r.subtitle.split(" · ")[1] ?? "",
        },
      }));
      const dataset = register(context, {
        title: `Results for “${clip(query, 60)}”`,
        columns: [
          { key: "title", label: "Record" },
          { key: "kind", label: "Kind" },
          { key: "detail", label: "Detail" },
        ],
        rows,
        truncated: records.length > shown.length,
        records: true,
      });
      return {
        resolution: resolution.status,
        candidates: resolution.candidates,
        dataset,
        total: records.length,
        results: shown.map((r) => ({
          id: r.key,
          kind: r.subtitle.split(" · ")[0],
          title: r.title,
          detail: r.subtitle,
          status: r.badge,
        })),
      };
    },
  }),
  tool({
    name: "list_records",
    description: `List records from one collection with optional filters; clientId narrows to that client's projects and their records. Collections: ${collections.join(", ")}. Use nextOffset as offset to read further pages; never treat a partial page as the whole collection. Dates are YYYY-MM-DD. Event times are already in the studio's local time. Invoices are empty without financial access.`,
    input: z
      .object({
        collection: z.enum(collections),
        projectId: z.string().max(200).optional(),
        personId: z.string().max(200).optional(),
        clientId: z.string().max(200).optional(),
        status: z.string().max(80).optional(),
        from: dateText.optional(),
        to: dateText.optional(),
        query: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(ROW_LIMIT).optional(),
        offset: z.number().int().min(0).max(1000000).optional(),
      })
      .strict(),
    run(context, input) {
      if (
        input.clientId &&
        !context.state.organizations.some((o) => o.id === input.clientId)
      )
        return { error: "That client is not visible to you." };
      const { columns, rows } = listRows(
        input.clientId
          ? clientScope(context.state, input.clientId)
          : context.state,
        input.collection,
        input,
      );
      return tableResult(
        context,
        input.collection
          .replace("_", " ")
          .replace(/^\w/, (c) => c.toUpperCase()),
        columns,
        rows,
        {
          records: ["projects", "assignments", "clients", "people"].includes(
            input.collection,
          ),
        },
        input.limit ?? ROW_LIMIT,
        input.offset ?? 0,
      );
    },
  }),
  tool({
    name: "get_record",
    description:
      "Read one record in full by collection and ID, with related names resolved.",
    input: z
      .object({
        collection: z.enum(collections),
        id: z.string().min(1).max(200),
      })
      .strict(),
    run({ state }, { collection, id }) {
      const source: Record<Collection, readonly { id: string }[]> = {
        contacts: state.contacts ?? [],
        interactions: state.interactions ?? [],
        agreements: state.agreements ?? [],
        service_periods: state.servicePeriods ?? [],
        projects: state.projects,
        assignments: state.assignments,
        clients: state.organizations,
        people: state.people,
        opportunities: state.opportunities,
        deliverables: state.deliverables,
        reviews: state.reviews,
        events: state.events,
        invoices: state.invoices,
        time_entries: state.timeEntries,
        changes: state.changes,
        proposals: state.proposals ?? [],
        activities: state.activities,
      };
      const resolvedId =
        collection === "contacts"
          ? canonicalCrmId(state, "contact", id)
          : collection === "clients"
            ? canonicalCrmId(state, "organization", id)
            : id;
      const record = source[collection].find((row) => row.id === resolvedId);
      if (!record)
        return {
          error: `No ${collection} record with that ID is visible to you.`,
        };
      const trimmed = JSON.parse(
        JSON.stringify(record, (_key, value) => clip(value, 1200)),
      );
      const related: Record<string, unknown> = {};
      if (collection === "projects") {
        const project = record as Project;
        Object.assign(related, {
          client: nameOf(state.organizations, project.clientId),
          members: project.memberIds.map((m) => nameOf(state.people, m)),
          deliverables: state.deliverables
            .filter((d) => d.projectId === id)
            .map((d) => ({
              id: d.id,
              title: d.title,
              status: d.status,
              dueDate: d.dueDate,
            })),
          openAssignments: state.assignments
            .filter((t) => t.projectId === id && openWork(t))
            .map((t) => ({
              id: t.id,
              title: t.title,
              status: t.status,
              maker: nameOf(state.people, t.makerId),
              dueDate: t.dueDate,
            }))
            .slice(0, 30),
          hoursRecorded: round(
            state.timeEntries
              .filter((t) => t.projectId === id)
              .reduce((sum, t) => sum + t.hours, 0),
          ),
        });
      }
      if (collection === "assignments") {
        const task = record as Assignment;
        Object.assign(related, {
          project: nameOf(state.projects, task.projectId),
          deliverable: state.deliverables.find(
            (d) => d.id === task.deliverableId,
          )?.title,
          maker: nameOf(state.people, task.makerId),
          reviewer: nameOf(state.people, task.reviewerId),
          reviews: state.reviews
            .filter((r) => r.assignmentId === id)
            .map((r) => ({ version: r.version, status: r.status })),
        });
      }
      if (collection === "people") {
        delete trimmed.personalDetails;
        Object.assign(related, {
          openAssignments: state.assignments
            .filter((t) => t.makerId === id && openWork(t))
            .map((t) => ({
              id: t.id,
              title: t.title,
              dueDate: t.dueDate,
              remainingHours: t.remainingHours,
            }))
            .slice(0, 30),
        });
      }
      if (collection === "events") {
        const event = record as StudioEvent;
        Object.assign(related, {
          localStart: localTime(
            event.start,
            state.studio.timezone,
            event.allDay,
          ),
          localEnd: localTime(event.end, state.studio.timezone, event.allDay),
          timezone: state.studio.timezone,
        });
      }
      if (collection === "clients")
        Object.assign(related, {
          projects: state.projects
            .filter((p) => p.clientId === id)
            .map((p) => ({ id: p.id, name: p.name, status: p.status })),
        });
      return { record: trimmed, related };
    },
  }),
  tool({
    name: "summarize_time",
    description:
      "Total recorded hours over a date range, grouped by project, person, client, day, week, phase or billable. Defaults to the last 30 days.",
    input: z
      .object({
        from: dateText.optional(),
        to: dateText.optional(),
        groupBy: z.enum([
          "project",
          "person",
          "client",
          "day",
          "week",
          "billable",
          "phase",
        ]),
        projectId: z.string().max(200).optional(),
        personId: z.string().max(200).optional(),
      })
      .strict(),
    run(context, input) {
      const { state } = context,
        to = input.to ?? state.studio.today;
      const validDate = (value: string) => {
        const date = new Date(value + "T12:00:00Z");
        return (
          Number.isFinite(date.getTime()) &&
          date.toISOString().slice(0, 10) === value
        );
      };
      if (!validDate(to)) return { error: "Choose a valid end date." };
      const from = input.from ?? addDays(to, -29);
      if (!validDate(from)) return { error: "Choose a valid start date." };
      if (from > to)
        return { error: "Choose a start date on or before the end date." };
      const entries = state.timeEntries.filter(
        (t) =>
          t.date >= from &&
          t.date <= to &&
          (!input.projectId || t.projectId === input.projectId) &&
          (!input.personId || t.personId === input.personId),
      );
      const groups = groupTime(state, entries, input.groupBy),
        total = entries.reduce((sum, t) => sum + t.hours, 0),
        billable = entries
          .filter((t) => t.billable)
          .reduce((sum, t) => sum + t.hours, 0);
      const period = new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: from.slice(0, 4) !== to.slice(0, 4) ? "numeric" : undefined,
        timeZone: "UTC",
      }).formatRange(
        new Date(from + "T12:00:00Z"),
        new Date(to + "T12:00:00Z"),
      );
      const people = new Set(entries.map((entry) => entry.personId)).size;
      const rows = groups.map(([key, group]) => ({
        key,
        link: group.link,
        cells: {
          label: group.label,
          hours: round(group.hours),
          billableHours: round(group.billable),
        },
      }));
      const result = tableResult(
        context,
        `Hours by ${input.groupBy}`,
        [
          {
            key: "label",
            label: input.groupBy[0]!.toUpperCase() + input.groupBy.slice(1),
          },
          { key: "hours", label: "Hours", numeric: true },
          { key: "billableHours", label: "Billable h", numeric: true },
        ],
        rows,
        {
          chart: {
            valueKey: "hours",
            unit: "h",
            valueLabel: "Total hours",
            categoryLabel: input.groupBy,
            period,
          },
          metrics: [
            {
              label: "Hours recorded",
              value: round(total, 1),
              decimals: 1,
              suffix: "h",
              context: period,
            },
            {
              label: "Billable",
              value: total ? Math.round((billable / total) * 100) : 0,
              suffix: "%",
              context: `${round(billable, 1)}h billable`,
            },
            {
              label: "Entries",
              value: entries.length,
              context: `${people} ${people === 1 ? "person" : "people"}`,
            },
          ],
        },
      );
      return {
        ...result,
        period,
        totalHours: round(total),
        billableHours: round(billable),
        entries: entries.length,
      };
    },
  }),
  tool({
    name: "summarize_work",
    description:
      "Summarize assignments: counts and remaining effort grouped by status, maker or project. Includes overdue, blocked and in-review counts.",
    input: z
      .object({
        groupBy: z.enum(["status", "maker", "project"]),
        projectId: z.string().max(200).optional(),
        personId: z.string().max(200).optional(),
        includeDone: z.boolean().optional(),
      })
      .strict(),
    run(context, input) {
      const { state } = context,
        today = state.studio.today;
      const tasks = state.assignments.filter(
        (t) =>
          !t.abandoned &&
          (input.includeDone || t.status !== "Done") &&
          (!input.projectId || t.projectId === input.projectId) &&
          (!input.personId || t.makerId === input.personId),
      );
      const groups = new Map<
        string,
        {
          label: string;
          count: number;
          remaining: number;
          unknown: number;
          overdue: number;
          link?: AssistantRecordLink;
        }
      >();
      for (const task of tasks) {
        const [key, label, link]: [
          string,
          string,
          AssistantRecordLink | undefined,
        ] =
          input.groupBy === "status"
            ? [task.status, task.status, undefined]
            : input.groupBy === "maker"
              ? [
                  task.makerId,
                  nameOf(state.people, task.makerId, "Unassigned"),
                  { kind: "person", id: task.makerId },
                ]
              : [
                  task.projectId,
                  nameOf(state.projects, task.projectId),
                  projectLink(task.projectId),
                ];
        const group = groups.get(key) ?? {
          label,
          count: 0,
          remaining: 0,
          unknown: 0,
          overdue: 0,
          link,
        };
        group.count++;
        if (task.remainingHours == null) group.unknown++;
        else group.remaining += task.remainingHours;
        if (task.dueDate && task.dueDate < today && task.status !== "Done")
          group.overdue++;
        groups.set(key, group);
      }
      const rows = [...groups.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .map(([key, g]) => ({
          key,
          link: g.link,
          cells: {
            label: g.label,
            assignments: g.count,
            remainingHours: round(g.remaining),
            unknownEffort: g.unknown,
            overdue: g.overdue,
          },
        }));
      const open = tasks.filter(openWork),
        overdue = open.filter((t) => t.dueDate && t.dueDate < today).length;
      const result = tableResult(
        context,
        `Assignments by ${input.groupBy}`,
        [
          {
            key: "label",
            label: input.groupBy[0]!.toUpperCase() + input.groupBy.slice(1),
          },
          { key: "assignments", label: "Assignments", numeric: true },
          { key: "remainingHours", label: "Remaining h", numeric: true },
          { key: "overdue", label: "Overdue", numeric: true },
        ],
        rows,
        {
          chart: {
            valueKey: "assignments",
            unit: "",
            valueLabel: "Assignments",
            categoryLabel: input.groupBy,
            period: "Current",
          },
          metrics: [
            {
              label: "Open",
              value: open.length,
              context: "Assignments not yet done",
            },
            { label: "Overdue", value: overdue, context: `As of ${today}` },
            {
              label: "Blocked",
              value: open.filter((t) => t.blocker).length,
              context: "With a recorded blocker",
            },
            {
              label: "In review",
              value: open.filter((t) => t.status === "In review").length,
              context: "Awaiting a review decision",
            },
          ],
        },
      );
      return {
        ...result,
        open: open.length,
        overdue,
        unknownEffort: open.filter((t) => t.remainingHours == null).length,
      };
    },
  }),
  tool({
    name: "person_capacity",
    description:
      "Compare one person's remaining assigned effort with their weekly capacity, with their open assignments. For the whole team, use team_capacity.",
    input: z.object({ personId: z.string().min(1).max(200) }).strict(),
    run(context, { personId }) {
      const { state } = context,
        person = state.people.find((p) => p.id === personId);
      if (!person) return { error: "That person is not visible to you." };
      const open = state.assignments.filter(
        (t) => openWork(t) && t.makerId === personId,
      );
      const remaining = open.reduce(
          (sum, t) => sum + (t.remainingHours ?? 0),
          0,
        ),
        unknown = open.filter((t) => t.remainingHours == null).length;
      if (person.weeklyCapacity)
        register(context, {
          title: `${person.name} · remaining effort`,
          columns: [],
          rows: [],
          truncated: false,
          gauge: {
            value: round(remaining, 1),
            max: Math.max(person.weeklyCapacity, round(remaining, 1)),
            label: `${round(remaining, 1)}h of ${person.weeklyCapacity}h weekly capacity`,
            detail: unknown
              ? `${unknown} assignment${unknown === 1 ? "" : "s"} without an estimate`
              : "All open work is estimated",
          },
        });
      const { columns, rows } = listRows(state, "assignments", { personId });
      const result = tableResult(
        context,
        `${person.name} · open assignments`,
        columns,
        rows.filter((r) => r.cells.status !== "Done"),
        { records: true },
      );
      return {
        ...result,
        person: person.name,
        weeklyCapacity: person.weeklyCapacity,
        remainingHours: round(remaining),
        assignmentsWithoutEstimate: unknown,
        note:
          person.weeklyCapacity == null
            ? "Weekly capacity is unknown."
            : undefined,
      };
    },
  }),
  tool({
    name: "team_capacity",
    description:
      'Everyone\'s remaining assigned effort against weekly capacity in one call, with load percentage, overdue and unestimated counts. Use for "who is overloaded" or "who has room". Optionally limit to one project\'s members and work.',
    input: z.object({ projectId: z.string().max(200).optional() }).strict(),
    run(context, { projectId }) {
      const { state } = context,
        today = state.studio.today,
        members = projectId
          ? state.projects.find((p) => p.id === projectId)?.memberIds
          : undefined;
      if (projectId && !members)
        return { error: "That project is not visible to you." };
      const team = state.people
        .filter(
          (p) => p.active !== false && (!members || members.includes(p.id)),
        )
        .map((person) => {
          const open = state.assignments.filter(
            (t) =>
              openWork(t) &&
              t.makerId === person.id &&
              (!projectId || t.projectId === projectId),
          );
          const remaining = round(
              open.reduce((sum, t) => sum + (t.remainingHours ?? 0), 0),
            ),
            capacity = person.weeklyCapacity ?? null;
          return {
            person,
            remaining,
            capacity,
            load: capacity ? Math.round((remaining / capacity) * 100) : null,
            open: open.length,
            overdue: open.filter((t) => t.dueDate && t.dueDate < today).length,
            unestimated: open.filter((t) => t.remainingHours == null).length,
          };
        })
        .sort(
          (a, b) =>
            (b.load ?? -1) - (a.load ?? -1) || b.remaining - a.remaining,
        );
      const rows = team.map((row) => ({
        key: row.person.id,
        link: { kind: "person", id: row.person.id } as AssistantRecordLink,
        cells: {
          person: row.person.name,
          remainingHours: row.remaining,
          weeklyCapacity: row.capacity,
          loadPercent: row.load,
          openAssignments: row.open,
          overdue: row.overdue,
          unestimated: row.unestimated,
        },
      }));
      const result = tableResult(
        context,
        "Team capacity",
        [
          { key: "person", label: "Person" },
          { key: "remainingHours", label: "Remaining h", numeric: true },
          { key: "weeklyCapacity", label: "Weekly h", numeric: true },
          { key: "loadPercent", label: "Load %", numeric: true },
          { key: "unestimated", label: "Unestimated", numeric: true },
        ],
        rows,
        {
          chart: {
            valueKey: "remainingHours",
            unit: "h",
            valueLabel: "Remaining hours",
            categoryLabel: "person",
            period: "Open work",
          },
        },
      );
      return {
        ...result,
        note: "loadPercent is remaining open effort divided by one week of capacity: over 100 means more open work than a week holds, exactly 100 is full but not over. remainingHours excludes unestimated assignments, so a person with unestimated work may carry more. This is open work, not a weekly schedule.",
      };
    },
  }),
  tool({
    name: "summarize_finance",
    description:
      "Invoice totals in one currency grouped by status, project, client or month. Only available with financial access.",
    input: z
      .object({
        groupBy: z.enum(["status", "project", "client", "month"]),
        from: dateText.optional(),
        to: dateText.optional(),
        currency: z.string().length(3).optional(),
      })
      .strict(),
    run(context, input) {
      const { state, actor } = context;
      if (!canAccessFinance(actor))
        return {
          error:
            "Financial records require an active Partner with financial access. Do not estimate or guess amounts.",
        };
      const currency = (input.currency ?? state.studio.currency).toUpperCase();
      const invoices = state.invoices.filter(
        (i) =>
          (i.currency ?? state.studio.currency) === currency &&
          i.status !== "Void" &&
          i.status !== "Draft" &&
          (!input.from || i.issueDate >= input.from) &&
          (!input.to || i.issueDate <= input.to),
      );
      const groups = new Map<
        string,
        {
          label: string;
          amount: number;
          outstanding: number;
          count: number;
          link?: AssistantRecordLink;
        }
      >();
      for (const invoice of invoices) {
        const project = state.projects.find((p) => p.id === invoice.projectId);
        const [key, label, link]: [
          string,
          string,
          AssistantRecordLink | undefined,
        ] =
          input.groupBy === "status"
            ? [invoice.status, invoice.status, undefined]
            : input.groupBy === "project"
              ? [
                  invoice.projectId,
                  project?.name ?? "Unknown project",
                  projectLink(invoice.projectId),
                ]
              : input.groupBy === "client"
                ? [
                    project?.clientId ?? "unknown",
                    nameOf(
                      state.organizations,
                      project?.clientId,
                      "Unknown client",
                    ),
                    project
                      ? { kind: "client", id: project.clientId }
                      : undefined,
                  ]
                : [
                    invoice.issueDate.slice(0, 7),
                    invoice.issueDate.slice(0, 7),
                    undefined,
                  ];
        const group = groups.get(key) ?? {
          label,
          amount: 0,
          outstanding: 0,
          count: 0,
          link,
        };
        group.count++;
        group.amount += invoice.amountCents;
        if (invoice.status !== "Draft")
          group.outstanding += Math.max(
            0,
            invoice.amountCents - invoice.paidCents,
          );
        groups.set(key, group);
      }
      const ordered = [...groups.entries()].sort(
        input.groupBy === "month"
          ? (a, b) => a[0].localeCompare(b[0])
          : (a, b) => b[1].amount - a[1].amount,
      );
      const rows = ordered.map(([key, g]) => ({
        key,
        link: g.link,
        cells: {
          label: g.label,
          invoiced: currencyUnits(g.amount),
          outstanding: currencyUnits(g.outstanding),
          invoices: g.count,
        },
      }));
      const issued = invoices.filter((i) => i.status !== "Draft"),
        invoiced = issued.reduce((s, i) => s + i.amountCents, 0),
        outstanding = issued.reduce(
          (s, i) => s + Math.max(0, i.amountCents - i.paidCents),
          0,
        );
      const overdue = issued.filter(
        (i) =>
          i.status === "Issued" &&
          i.dueDate < state.studio.today &&
          i.amountCents > i.paidCents,
      );
      const result = tableResult(
        context,
        `Outstanding by ${input.groupBy} (${currency})`,
        [
          {
            key: "label",
            label: input.groupBy[0]!.toUpperCase() + input.groupBy.slice(1),
          },
          { key: "invoiced", label: `Invoiced ${currency}`, numeric: true },
          {
            key: "outstanding",
            label: `Outstanding ${currency}`,
            numeric: true,
          },
          { key: "invoices", label: "Invoices", numeric: true },
        ],
        rows,
        {
          chart: {
            valueKey: "outstanding",
            unit: ` ${currency}`,
            valueLabel: `Outstanding ${currency}`,
            categoryLabel: input.groupBy,
            period:
              input.from || input.to
                ? `${input.from ?? "start"} to ${input.to ?? "today"}`
                : "Issued invoices with an unpaid balance",
          },
          metrics: [
            {
              label: "Invoiced",
              value: currencyUnits(invoiced),
              suffix: ` ${currency}`,
              context: `${issued.length} issued invoices, drafts and voids excluded`,
            },
            {
              label: "Outstanding",
              value: currencyUnits(outstanding),
              suffix: ` ${currency}`,
              context: "Issued, not yet fully paid",
            },
            {
              label: "Overdue",
              value: overdue.length,
              context: "Issued invoices past due",
            },
          ],
        },
      );
      return {
        ...result,
        currency,
        invoiced: currencyUnits(invoiced),
        outstanding: currencyUnits(outstanding),
        overdueInvoices: overdue.length,
        note: "Amounts are recorded invoice evidence in currency units, not bank cash. Other currencies are excluded.",
      };
    },
  }),
];

export type AssistantTool = (typeof assistantTools)[number];
export const assistantToolSchemas = () =>
  assistantTools.map((definition) => ({
    type: "function" as const,
    function: {
      name: definition.name,
      description: definition.description,
      parameters: z.toJSONSchema(definition.input),
    },
  }));

/** Short labels under bars: dates as M/D, names as their first word. */
const axisLabel = (label: string) => {
  const date = label.match(/(\d{4})-(\d{2})-(\d{2})$/);
  if (date) return `${Number(date[2])}/${Number(date[3])}`;
  const word = label.split(/\s+/)[0] ?? label;
  return word.length > 9 ? word.slice(0, 8) + "…" : word;
};

/** Server-built candidate views. The model never writes view markup. */
export function candidateViews(
  datasets: Dataset[],
): { view: AssistantView; describe: string }[] {
  const views: { view: AssistantView; describe: string }[] = [];
  for (const dataset of datasets) {
    if (dataset.metrics?.length)
      views.push({
        view: {
          id: `${dataset.id}-metrics`,
          kind: "metrics",
          title: dataset.title,
          metrics: dataset.metrics,
        },
        describe: `Headline number cards: ${dataset.metrics.map((m) => m.label).join(", ")}. Best when the answer is a few totals.`,
      });
    if (dataset.gauge)
      views.push({
        view: {
          id: `${dataset.id}-gauge`,
          kind: "gauge",
          title: dataset.title,
          ...dataset.gauge,
        },
        describe: `A capacity gauge: ${dataset.gauge.label}. Best for how loaded or full someone is.`,
      });
    if (!dataset.rows.length) continue;
    const chart = dataset.chart;
    if (
      chart &&
      dataset.rows.length >= 2 &&
      dataset.rows.length <= 24 &&
      dataset.rows.some((row) => Number(row.cells[chart.valueKey]) > 0)
    )
      views.push({
        view: {
          id: `${dataset.id}-chart`,
          kind: "bar-chart",
          title: dataset.title,
          period: chart.period,
          unit: chart.unit,
          valueLabel: chart.valueLabel,
          categoryLabel: chart.categoryLabel,
          data: dataset.rows.map((row) => {
            const label = String(
              row.cells.label ??
                row.cells[dataset.columns[0]?.key ?? ""] ??
                row.key,
            );
            return {
              key: row.key,
              label,
              axisLabel:
                dataset.rows.length > 10 ? undefined : axisLabel(label),
              value: Number(row.cells[chart.valueKey]) || 0,
            };
          }),
        },
        describe: `Bar chart comparing ${chart.valueLabel.toLowerCase()} across ${dataset.rows.length} ${chart.categoryLabel} groups. Best for comparisons, trends and "which is most" questions.`,
      });
    if (dataset.records && dataset.rows.every((row) => row.link))
      views.push({
        view: {
          id: `${dataset.id}-records`,
          kind: "records",
          title: dataset.title,
          records: dataset.rows.slice(0, 12).map((row) => {
            const cells = Object.values(row.cells).filter(
              (v) => typeof v === "string" && v,
            ) as string[];
            return {
              key: row.key,
              title: cells[0] ?? row.key,
              subtitle: cells.slice(1, 3).join(" · "),
              badge:
                typeof row.cells.status === "string"
                  ? row.cells.status
                  : undefined,
              link: row.link!,
            };
          }),
        },
        describe: `A short clickable list of ${dataset.rows.length} records (${dataset.title}). Best when the person wants to open or act on specific items.`,
      });
    views.push({
      view: {
        id: `${dataset.id}-table`,
        kind: "table",
        title: dataset.title,
        columns: dataset.columns,
        rows: dataset.rows,
        truncated: dataset.truncated,
      },
      describe: `A sortable table of ${dataset.rows.length}${dataset.truncated ? "+" : ""} rows (${dataset.title}) with columns ${dataset.columns.map((c) => c.label).join(", ")}. Best for detailed lists to scan or sort.`,
    });
  }
  return views.map((row) => ({
    ...row,
    view: { ...row.view, datasetId: row.view.id.split("-")[0] },
  }));
}
