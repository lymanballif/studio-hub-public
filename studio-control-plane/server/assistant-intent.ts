import { canAccessFinance } from "../shared/permissions.js";
import {
  ASSISTANT_LOOKUP_META,
  type AssistantLookup,
  type AssistantRecordLink,
} from "../shared/assistant.js";
import type { Person, StudioState } from "../shared/types.js";

export type Lookup = {
  describe: string;
  tool: string;
  input: Record<string, unknown>;
  prefer?: string;
}; // prefer: the dataset title to show first
export type LookupDecision = {
  choice: AssistantLookup | null;
  confidence: number;
  probabilities: Partial<Record<AssistantLookup | "none", number>>;
};

const page = (route: string | undefined) =>
  (route ?? "").split("?")[0]!.split("/") as [string, string | undefined];

/** Fixed lookups an answer may start from. Only a key is ever chosen; the server builds every argument and runs the ordinary permission-filtered tool. */
export function lookups(
  state: StudioState,
  actor: Person,
  route: string | undefined,
): Partial<Record<AssistantLookup, Lookup>> {
  const day = new Date(state.studio.today + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const monday = day.toISOString().slice(0, 10);
  day.setUTCDate(day.getUTCDate() + 6);
  const [base, id] = page(route);
  const options: Partial<Record<AssistantLookup, Lookup>> = {
    my_day: {
      describe:
        "Their own day: what to focus on, priorities, what is on their plate, reviews waiting on them, their due-today work.",
      tool: "my_day",
      input: {},
    },
    overdue: {
      describe: "What is overdue or late across the studio, and who owns it.",
      tool: "my_day",
      input: {},
      prefer: "Overdue assignments",
    },
    team_capacity: {
      describe:
        "Team workload: who is overloaded, busy, at capacity or has room for more work.",
      tool: "team_capacity",
      input: {},
    },
    hours_by_project: {
      describe: "Hours or time logged recently, broken down by project.",
      tool: "summarize_time",
      input: { groupBy: "project" },
    },
    hours_by_person: {
      describe:
        "Hours or time logged recently by each person, or one person's logged hours.",
      tool: "summarize_time",
      input: { groupBy: "person" },
    },
    calendar_week: {
      describe: "The calendar: meetings or events this week.",
      tool: "list_records",
      input: {
        collection: "events",
        from: monday,
        to: day.toISOString().slice(0, 10),
      },
    },
    pipeline: {
      describe:
        "The sales pipeline: opportunities, prospects, deals and their next steps.",
      tool: "list_records",
      input: { collection: "opportunities" },
    },
    work_by_project: {
      describe:
        "How open work is spread across projects: which projects carry the most assignments or remaining hours.",
      tool: "summarize_work",
      input: { groupBy: "project" },
    },
  };
  if (canAccessFinance(actor))
    options.finance_status = {
      describe:
        "Invoices and billing: invoiced, outstanding or overdue amounts.",
      tool: "summarize_finance",
      input: { groupBy: "status" },
    };
  if (
    (base === "clients" || base === "companies") &&
    id &&
    state.organizations.some((client) => client.id === id)
  )
    options.this_client = {
      describe:
        "The client open on their current page: what we are doing for them, their projects and open work.",
      tool: "list_records",
      input: { collection: "assignments", clientId: id },
    };
  if (
    base === "projects" &&
    id &&
    state.projects.some((project) => project.id === id)
  )
    options.this_project = {
      describe:
        "The project open on their current page: its status, progress, open work or risks.",
      tool: "project_context",
      input: { projectId: id },
    };
  return options;
}

// Keyword weights for the offline classifier. 2 is a strong signal on its own; 1 needs company.
const signals: Record<AssistantLookup, [RegExp, number][]> = {
  my_day: [
    [
      /\b(focus|my day|on my plate|prioriti[sz]e|priorities|what should i (do|work)|my (open )?(work|tasks|assignments)|start (my|the) day)\b/,
      2,
    ],
    [/\b(today|my|mine|reviews? (for|waiting on) me|my review)\b/, 1],
  ],
  overdue: [
    [
      /\b(overdue|past due|late|behind schedule|missed (a |the )?deadline)\b/,
      2,
    ],
    [/\b(behind|slipp(ing|ed))\b/, 1],
  ],
  team_capacity: [
    [
      /\b(capacity|overload(ed)?|bandwidth|workload|stretched|over ?booked|has room|have room|room for more|who (is|'s) free|who can take)\b/,
      2,
    ],
    [/\b(busy|team|load|available|availability)\b/, 1],
  ],
  hours_by_project: [
    [/\b(hours?|time)\b.*\b(by|per|across|each|on) (project|projects)\b/, 2],
    [/\b(hours?|logged|tracked|timesheets?|time spent|recorded time)\b/, 1],
  ],
  hours_by_person: [
    [
      /\b(hours?|time)\b.*\b(by|per|each|every) (person|people|team member|member)\b|\bwho (logged|tracked)\b/,
      2,
    ],
    [/\b(hours?|logged|tracked|timesheets?)\b/, 1],
    [/\b(person|people|each of us|team member)\b|'s (hours|time)\b/, 1],
  ],
  calendar_week: [
    [/\b(calendar|meetings?|events?|schedule[ds]?|agenda)\b/, 2],
    [/\b(this week|next few days|stand-?up|check-?in)\b/, 1],
  ],
  pipeline: [
    [/\b(pipeline|opportunit(y|ies)|deals?|prospects?|leads?|sales)\b/, 2],
    [/\b(next steps?|follow[- ]?ups?|win|close)\b/, 1],
  ],
  work_by_project: [
    [
      /\b(open work|assignments?|tasks?|work)\b.*\b(by|per|across|spread|split)\b.*\bprojects?\b/,
      2,
    ],
    [/\bwhich projects?\b|\bspread\b/, 1],
  ],
  finance_status: [
    [
      /\b(invoices?|invoiced|billing|billed|outstanding|receivables?|unpaid|owed|owes|paid)\b/,
      2,
    ],
    [/\b(money|revenue|cash|finance|financial)\b/, 1],
  ],
  this_project: [
    [/\bthis project\b|\bthe project\b/, 2],
    [
      /\b(how is (it|this)|going|status|risks?|at risk|on track|progress|blocked|here)\b/,
      1,
    ],
  ],
  this_client: [
    [/\bthis (client|company|account)\b|\bfor (them|this client)\b/, 2],
    [/\b(client|them|their|relationship)\b/, 1],
  ],
};
// Requests to change records, and small talk, are for the chat model.
const notALookup =
  /^\s*(please\s+)?(create|add|make|schedule|log|assign|move|mark|draft|update|change|delete|remove|rename|set|book|invite|send|write)\b|^\s*(hi|hey|hello|thanks|thank you|who are you|what can you)\b/;

/**
 * Deterministic stand-in for Jev while typing, in the same shape. Instant and free, so every pause gets a preview;
 * Jev refines it when it answers in time.
 */
export function classifyOffline(
  text: string,
  options: Partial<Record<AssistantLookup, Lookup>>,
  people: string[] = [],
): LookupDecision {
  const question = text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (question.length < 3 || notALookup.test(question))
    return { choice: null, confidence: 1, probabilities: { none: 1 } };
  const scores = new Map<AssistantLookup, number>();
  for (const key of Object.keys(options) as AssistantLookup[]) {
    const score = signals[key].reduce(
      (sum, [pattern, weight]) => sum + (pattern.test(question) ? weight : 0),
      0,
    );
    if (score) scores.set(key, score);
  }
  // A teammate's name points hour questions at people rather than projects.
  const named = people.some(
    (name) =>
      name.length >= 3 &&
      new RegExp(
        `\\b${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
      ).test(question),
  );
  if (named && scores.has("hours_by_person"))
    scores.set("hours_by_person", scores.get("hours_by_person")! + 1);
  // A page-specific lookup outranks the general one it overlaps with only on its own page; elsewhere it is not an option at all.
  const none = 0.7,
    total = [...scores.values()].reduce((sum, score) => sum + score, 0) + none;
  const probabilities: LookupDecision["probabilities"] = {
    none: round(none / total),
  };
  for (const [key, score] of scores) probabilities[key] = round(score / total);
  const [best] = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  return best
    ? { choice: best[0], confidence: probabilities[best[0]]!, probabilities }
    : { choice: null, confidence: 1, probabilities: { none: 1 } };
}
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Record names in a reply, resolved to records the person can open. Longest names win, so "Sora digital flagship" beats "Sora". */
export function findMentions(
  reply: string,
  state: StudioState,
): { text: string; link: AssistantRecordLink }[] {
  const candidates: {
    name: string;
    link: AssistantRecordLink;
    exact?: boolean;
  }[] = [
    ...state.projects
      .filter((row) => row.reference)
      .map((row) => ({
        name: row.reference!,
        link: { kind: "project" as const, id: row.id },
      })),
    ...state.assignments
      .filter((row) => row.reference)
      .map((row) => ({
        name: row.reference!,
        link: { kind: "assignment" as const, id: row.id },
      })),
    ...state.projects.map((row) => ({
      name: row.name,
      link: { kind: "project" as const, id: row.id },
    })),
    ...state.organizations.map((row) => ({
      name: row.name,
      link: { kind: "client" as const, id: row.id },
    })),
    ...state.people
      .filter((row) => row.active !== false)
      .map((row) => ({
        name: row.name,
        link: { kind: "person" as const, id: row.id },
      })),
    ...state.assignments
      .filter((row) => !row.abandoned)
      .map((row) => ({
        name: row.title,
        link: { kind: "assignment" as const, id: row.id },
      })),
    // Replies often say "Robin" for Robin Lee. A first name links only when no other visible person shares it.
    ...state.people
      .filter((row) => row.active !== false)
      .flatMap((row) => {
        const first = row.name.split(/\s+/)[0] ?? "";
        return first.length >= 3 &&
          first !== row.name &&
          state.people.filter(
            (other) =>
              other.active !== false && other.name.split(/\s+/)[0] === first,
          ).length === 1
          ? [
              {
                name: first,
                link: { kind: "person" as const, id: row.id },
                exact: true,
              },
            ]
          : [];
      }),
  ]
    .filter((row) => row.name.trim().length >= 3)
    .sort((a, b) => b.name.length - a.name.length);
  const lower = reply.toLowerCase(),
    taken: [number, number][] = [],
    found = new Map<string, { text: string; link: AssistantRecordLink }>();
  for (const candidate of candidates) {
    // First names match case-sensitively, so "will" in a sentence never links to a person named Will.
    const haystack = candidate.exact ? reply : lower,
      needle = candidate.exact ? candidate.name : candidate.name.toLowerCase();
    let at = haystack.indexOf(needle);
    while (at !== -1) {
      const end = at + needle.length,
        bounded =
          !/[\p{L}\p{N}]/u.test(lower[at - 1] ?? " ") &&
          !/[\p{L}\p{N}]/u.test(lower[end] ?? " ");
      if (bounded && !taken.some(([start, stop]) => at < stop && end > start)) {
        taken.push([at, end]);
        const text = reply.slice(at, end);
        if (!found.has(text.toLowerCase()))
          found.set(text.toLowerCase(), { text, link: candidate.link });
      }
      at = haystack.indexOf(needle, end);
    }
    if (found.size >= 40) break;
  }
  return [...found.values()];
}

/** The reply ends with a line of follow-up questions after this marker; it is removed before the person sees the reply. */
export const FOLLOW_UP_MARKER = ">>";
export function splitFollowUps(content: string): {
  reply: string;
  suggestions: string[];
} {
  const at = content.search(/(^|\n)\s*>>/);
  if (at === -1) return { reply: content.trim(), suggestions: [] };
  const tail = content.slice(at).replace(/^\s*>>\s*/, "");
  const suggestions = tail
    .split(/\s*\|\s*|\n/)
    .map((row) => row.replace(/^[\s>*•-]+/, "").trim())
    .filter((row) => row.length >= 4 && row.length <= 120)
    .slice(0, 3);
  return { reply: content.slice(0, at).trim(), suggestions };
}
/**
 * Visible text while streaming: everything before the follow-up marker, holding back a trailing fragment that may become it.
 * Trailing whitespace waits too, so each result is a prefix of the next and the draft only ever grows.
 */
export function visibleDraft(content: string) {
  const at = content.search(/(^|\n)\s*>>/);
  return (
    at !== -1 ? content.slice(0, at) : content.replace(/(^|\n)\s*>$/, "$1")
  ).trimEnd();
}

/** Follow-ups when the model offers none, from the lookup the answer used. Never includes the question just asked. */
export function fallbackSuggestions(
  lookup: AssistantLookup | undefined,
  options: Partial<Record<AssistantLookup, Lookup>>,
  asked: string,
): string[] {
  const next: Record<AssistantLookup, AssistantLookup[]> = {
    my_day: ["overdue", "calendar_week", "team_capacity"],
    overdue: ["team_capacity", "my_day", "work_by_project"],
    team_capacity: ["overdue", "work_by_project", "hours_by_person"],
    hours_by_project: ["hours_by_person", "work_by_project", "finance_status"],
    hours_by_person: ["hours_by_project", "team_capacity", "my_day"],
    calendar_week: ["my_day", "overdue", "pipeline"],
    pipeline: ["finance_status", "calendar_week", "work_by_project"],
    work_by_project: ["team_capacity", "overdue", "hours_by_project"],
    finance_status: ["pipeline", "hours_by_project", "overdue"],
    this_project: ["team_capacity", "overdue", "hours_by_project"],
    this_client: ["pipeline", "finance_status", "overdue"],
  };
  const keys = (
    lookup
      ? next[lookup]
      : (["my_day", "overdue", "team_capacity"] as AssistantLookup[])
  ).filter((key) => options[key]);
  return keys
    .map((key) => ASSISTANT_LOOKUP_META[key].example)
    .filter((question) => question.toLowerCase() !== asked.trim().toLowerCase())
    .slice(0, 3);
}
