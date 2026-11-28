import type { StudioState } from "./types.js";
export type WorkKind = "project" | "deliverable" | "task" | "agreement";
export const referencePrefixes: Record<WorkKind, string> = {
  project: "P",
  deliverable: "D",
  task: "T",
  agreement: "A",
};
export const canonicalReference = (kind: WorkKind, value: number) =>
  `${referencePrefixes[kind]}-${String(value).padStart(4, "0")}`;
export function parseReferences(input: string): string[] {
  const found = new Set<string>();
  for (const match of input.matchAll(
    /(?:^|[^a-z0-9])([ptda])-?0*([1-9][0-9]*)(?=$|[^a-z0-9])/gi,
  )) {
    const value = Number(match[2]);
    if (Number.isSafeInteger(value))
      found.add(`${match[1]!.toUpperCase()}-${String(value).padStart(4, "0")}`);
  }
  return [...found];
}
export function latinLetters(name: string) {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/Æ/gi, "AE")
    .replace(/Œ/gi, "OE")
    .replace(/ß/g, "SS")
    .replace(/Ø/gi, "O")
    .replace(/Ł/gi, "L")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
}
export const normalizeClientCode = (value: string) =>
  value.trim().toUpperCase();
export const validClientCode = (value: string) =>
  /^[A-Z]{3,4}$/.test(value) && !["INT", "SYS"].includes(value);
export function clientCodeSuggestions(
  name: string,
  unavailable: Iterable<string> = [],
): string[] {
  const letters = latinLetters(name),
    consonants = letters.slice(1).replace(/[AEIOUY]/g, "");
  const preferred =
    name.trim().toLowerCase() === "alkify"
      ? ["ALK", "AKY"]
      : name.trim().toLowerCase() === "forma"
        ? ["FRM"]
        : [];
  const used = new Set([...unavailable, "INT", "SYS"]);
  return [
    ...new Set([
      ...preferred,
      letters[0] + consonants.slice(0, 2),
      letters.slice(0, 3),
      letters[0] + consonants.slice(0, 3),
      letters.slice(0, 4),
    ]),
  ].filter((code) => validClientCode(code) && !used.has(code));
}
export interface WorkCandidate {
  id: string;
  kind: WorkKind;
  reference: string;
  title: string;
  projectId: string | null;
  clientId: string | null;
  clientCode: string;
  context: string;
}
export function workCandidates(state: StudioState): WorkCandidate[] {
  const rows: WorkCandidate[] = [],
    projects = new Map(state.projects.map((p) => [p.id, p])),
    clients = new Map(state.organizations.map((c) => [c.id, c])),
    tasks = new Map(state.assignments.map((t) => [t.id, t])),
    deliverables = new Map(state.deliverables.map((d) => [d.id, d]));
  const add = (
    kind: WorkKind,
    id: string,
    reference: string | undefined,
    title: string,
    projectId: string | null,
    clientId?: string,
  ) => {
    const project = projects.get(projectId ?? ""),
      client = clients.get(clientId ?? project?.clientId ?? "");
    const task = kind === "task" ? tasks.get(id) : undefined;
    const deliverable = deliverables.get(task?.deliverableId ?? "");
    rows.push({
      id,
      kind,
      reference: reference ?? "",
      title,
      projectId,
      clientId: client?.id ?? null,
      clientCode: client?.code ?? "",
      context: [
        client?.name,
        kind !== "project" ? project?.name : undefined,
        deliverable?.title,
      ]
        .filter(Boolean)
        .join(" / "),
    });
  };
  for (const p of state.projects)
    add("project", p.id, p.reference, p.name, p.id);
  for (const d of state.deliverables)
    add("deliverable", d.id, d.reference, d.title, d.projectId);
  for (const t of state.assignments)
    add("task", t.id, t.reference, t.title, t.projectId);
  for (const a of state.agreements ?? [])
    add("agreement", a.id, a.reference, a.title, null, a.clientId);
  return rows;
}
export type WorkResolution = {
  status: "resolved" | "ambiguous" | "not_found" | "context_mismatch";
  candidates: WorkCandidate[];
};
export function resolveWork(
  state: StudioState,
  input: string,
  options: {
    kind?: WorkKind;
    projectId?: string;
    clientId?: string;
    aliases?: Record<string, string>;
    directory?: WorkCandidate[];
  } = {},
): WorkResolution {
  const query = input.trim(),
    all = (options.directory ?? workCandidates(state)).filter(
      (row) => !options.kind || row.kind === options.kind,
    );
  const refs = parseReferences(query),
    direct = all.find((row) => row.id === query);
  let matches = direct
    ? [direct]
    : refs.length
      ? all.filter((row) => refs.includes(row.reference))
      : [];
  const qualified = query.match(
    /(?:^|[^A-Z0-9])([A-Z]{3,4})(?:\s*[·_ -]\s*)(?=[PTDA]-?0*\d)/i,
  )?.[1];
  const qualifier =
    qualified &&
    (qualified === qualified.toUpperCase() ||
      state.organizations.some((c) => c.code === qualified.toUpperCase()) ||
      options.aliases?.[qualified.toUpperCase()])
      ? qualified.toUpperCase()
      : undefined;
  if (matches.length) {
    const mismatch = matches.some(
      (row) =>
        (options.projectId && row.projectId !== options.projectId) ||
        (options.clientId && row.clientId !== options.clientId) ||
        (qualifier &&
          row.clientCode !== qualifier &&
          options.aliases?.[qualifier] !== row.clientId),
    );
    return {
      status: mismatch
        ? "context_mismatch"
        : matches.length === 1 && refs.length <= 1
          ? "resolved"
          : "ambiguous",
      candidates: matches.slice(0, 50),
    };
  }
  if (refs.length || !query) return { status: "not_found", candidates: [] };
  const tokens = query.toLocaleLowerCase().split(/\s+/),
    scope = all.filter(
      (row) =>
        (!options.projectId || row.projectId === options.projectId) &&
        (!options.clientId || row.clientId === options.clientId),
    );
  const exact = scope.filter(
    (row) =>
      row.title.toLocaleLowerCase() === query.toLocaleLowerCase() ||
      `${row.context} / ${row.title}`.toLocaleLowerCase() ===
        query.toLocaleLowerCase(),
  );
  matches = exact.length
    ? exact
    : scope.filter((row) =>
        tokens.every((token) =>
          `${row.title} ${row.context} ${row.clientCode} ${Object.keys(
            options.aliases ?? {},
          )
            .filter((code) => options.aliases![code] === row.clientId)
            .join(" ")}`
            .toLocaleLowerCase()
            .includes(token),
        ),
      );
  // Partial search never authorizes a write. The person chooses a concrete target.
  return {
    status:
      exact.length === 1
        ? "resolved"
        : matches.length
          ? "ambiguous"
          : "not_found",
    candidates: matches.slice(0, 50),
  };
}
export const shortWorkLabel = (row: WorkCandidate) =>
  [row.clientCode, row.reference].filter(Boolean).join(" · ");
export const fullWorkLabel = (row: WorkCandidate) =>
  `${shortWorkLabel(row)} — ${[row.context, row.title].filter(Boolean).join(" / ")}`;
