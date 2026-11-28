export interface TogglRow {
  id?: string;
  version?: string;
  user: string;
  email: string;
  client: string;
  project: string;
  task: string;
  description: string;
  billable: boolean;
  start: string;
  end: string;
  durationSeconds: number;
  tags: string[];
  amount: string;
  currency: string;
  rate?: string;
}
export interface TogglMappings {
  people: Record<string, string>;
  projects: Record<string, string | null>;
  tasks: Record<string, string | null>;
}
/** RFC 4180, including BOM, CRLF, quotes and embedded newlines. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [],
    row: string[] = [];
  let value = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (!quoted && value) throw new Error("Invalid quote in CSV cell");
      else quoted = !quoted;
    } else if (c === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(value);
      rows.push([...row]);
      row.length = 0;
      value = "";
    } else value += c;
  }
  if (quoted) throw new Error("CSV contains an unfinished quoted cell");
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}
export function parseTogglCSV(text: string): TogglRow[] {
  const [header, ...data] = csvRows(
    text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
  );
  if (!header) throw new Error("Choose a Toggl Detailed report CSV.");
  for (const key of [
    "Email",
    "Description",
    "Start date",
    "Start time",
    "End date",
    "End time",
    "Duration",
    "Billable",
  ])
    if (!header.includes(key)) throw new Error("Missing Toggl column: " + key);
  const amount = header.find((h) => /^Amount \([A-Z]{3}\)$/.test(h));
  return data
    .filter((r) => r.some(Boolean))
    .map((row) => {
      if (row.length !== header.length)
        throw new Error("CSV row has the wrong number of columns");
      const get = (key: string) => row[header.indexOf(key)] ?? "";
      const duration = get("Duration"),
        d = duration.split(":").map(Number),
        seconds =
          /^\d+:\d{2}:\d{2}(?:\.\d+)?$/.test(duration) &&
          d.every(Number.isFinite) &&
          d[1] < 60 &&
          d[2] < 60
            ? d[0] * 3600 + d[1] * 60 + d[2]
            : NaN;
      return {
        user: get("User"),
        email: get("Email").trim().toLowerCase(),
        client: get("Client"),
        project: get("Project"),
        task: get("Task"),
        description: get("Description"),
        billable: /^(yes|true|1)$/i.test(get("Billable")),
        start: get("Start date") + "T" + get("Start time"),
        end: get("End date") + "T" + get("End time"),
        durationSeconds: seconds,
        tags: get("Tags")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        amount: amount ? get(amount) : "",
        currency: amount?.match(/\(([A-Z]{3})\)/)?.[1] ?? "",
        rate: get("Rate"),
      };
    });
}
export const togglProjectKey = (row: Pick<TogglRow, "client" | "project">) =>
  JSON.stringify([row.client, row.project]);
