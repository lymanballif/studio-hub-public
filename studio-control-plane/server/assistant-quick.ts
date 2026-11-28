import { canAccessFinance } from "../shared/permissions.js";
import type { AssistantQuickAction } from "../shared/assistant.js";
import { assistantTools, type ToolContext } from "./assistant-tools.js";
import { DomainError } from "./domain.js";

export function availableQuickActions(
  context: Pick<ToolContext, "actor">,
): AssistantQuickAction[] {
  return [
    "my-work",
    "week-time",
    "project-status",
    "team-capacity",
    ...(canAccessFinance(context.actor) ? ["finance-summary" as const] : []),
  ];
}
function run(
  context: ToolContext,
  name: string,
  input: unknown,
): Record<string, unknown> {
  const tool = assistantTools.find((row) => row.name === name)!;
  return tool.run(context, tool.input.parse(input)) as Record<string, unknown>;
}
/** Explicit, read-only commands. Never infer a quick action from arbitrary user text. */
export function quickAnswer(
  context: ToolContext,
  action: AssistantQuickAction,
): string {
  const { state, actor } = context;
  if (!availableQuickActions(context).includes(action))
    throw new DomainError(
      403,
      "This summary is not available with your current access.",
    );
  if (action === "my-work") {
    const assignments = state.assignments.filter(
      (row) =>
        row.makerId === actor.id && !row.abandoned && row.status !== "Done",
    );
    run({ ...context, state: { ...state, assignments } }, "list_records", {
      collection: "assignments",
    });
    return assignments.length
      ? `You have ${assignments.length} open assignment${assignments.length === 1 ? "" : "s"}. Open a record for its details.`
      : "You have no open assignments.";
  }
  if (action === "week-time") {
    const start = new Date(state.studio.today + "T12:00:00Z");
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    const from = start.toISOString().slice(0, 10);
    start.setUTCDate(start.getUTCDate() + 6);
    const to = start.toISOString().slice(0, 10);
    const result = run(context, "summarize_time", {
      groupBy: "project",
      from,
      to,
    });
    return `${result.totalHours} hours logged this week in the records you can see.`;
  }
  if (action === "project-status") {
    run(context, "list_records", { collection: "projects" });
    const active = state.projects.filter((row) => row.status === "Active");
    return `${active.length} active project${active.length === 1 ? "" : "s"}; ${active.filter((row) => row.health !== "On track").length} need attention. The list includes all visible project statuses.`;
  }
  if (action === "team-capacity") {
    const rows = state.people
      .filter((person) => person.active !== false)
      .map((person) => {
        const tasks = state.assignments.filter(
          (row) =>
            row.makerId === person.id &&
            !row.abandoned &&
            row.status !== "Done",
        );
        return {
          key: person.id,
          link: { kind: "person" as const, id: person.id },
          cells: {
            person: person.name,
            remaining:
              Math.round(
                tasks.reduce((sum, row) => sum + (row.remainingHours ?? 0), 0) *
                  100,
              ) / 100,
            capacity: person.weeklyCapacity ?? null,
            unknown: tasks.filter((row) => row.remainingHours == null).length,
          },
        };
      });
    context.datasets.push({
      id: `d${context.datasets.length}`,
      title: "Team capacity",
      columns: [
        { key: "person", label: "Person" },
        { key: "remaining", label: "Remaining h", numeric: true },
        { key: "capacity", label: "Weekly h", numeric: true },
        { key: "unknown", label: "Unestimated", numeric: true },
      ],
      rows: rows.slice(0, 50),
      truncated: rows.length > 50,
    });
    return "Remaining assigned effort alongside weekly capacity, using the records you can see. Unestimated assignments are counted separately; remaining effort is not a weekly schedule.";
  }
  const result = run(context, "summarize_finance", { groupBy: "client" });
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: String(result.currency),
  }).format(Number(result.outstanding));
  return `${amount} outstanding across issued invoices in ${result.currency}. Drafts, voids and other currencies are excluded. These are invoice records, not bank cash.`;
}
