import type { Opportunity, StudioState } from "./types.js";

const outcomes = [
  { id: "sales", label: "Authorized handoffs" },
  { id: "historical-confirmed", label: "Confirmed historical" },
  { id: "active", label: "In pipeline" },
  { id: "paused", label: "Paused" },
  { id: "closed", label: "Closed without sale" },
  { id: "unverified", label: "Won · unverified" },
  { id: "historical", label: "Historical · outcome unknown" },
] as const;
type Outcome = (typeof outcomes)[number]["id"];

/** Direct source-to-outcome counts preserve each lead's attribution without a mixing node. */
export function leadFlow(
  state: Pick<StudioState, "opportunities" | "projects" | "offers">,
  query = "",
  organizations: StudioState["organizations"] = [],
) {
  const search = query.trim().toLocaleLowerCase();
  const leads = state.opportunities.filter(
    (lead) =>
      !search ||
      `${lead.name} ${organizations.find((org) => org.id === lead.organizationId)?.name ?? ""}`
        .toLocaleLowerCase()
        .includes(search),
  );
  function outcome(lead: Opportunity): Outcome {
    if (lead.lifecycle === "Historical" && lead.confirmedContracted)
      return "historical-confirmed";
    if (lead.lifecycle === "Won") {
      const project = state.projects.find(
        (item) =>
          item.id === lead.convertedProjectId && item.opportunityId === lead.id,
      );
      const authorized =
        project &&
        state.offers.some(
          (offer) =>
            offer.id === project.offerId &&
            offer.opportunityId === lead.id &&
            offer.status === "Authorized",
        );
      return authorized ? "sales" : "unverified";
    }
    if (lead.lifecycle === "Active") return "active";
    if (lead.lifecycle === "Paused") return "paused";
    if (
      lead.lifecycle === "Abandoned" ||
      lead.lifecycle === "Lost" ||
      lead.lifecycle === "Declined"
    )
      return "closed";
    return "historical";
  }
  const sourceMap = new Map<
    string,
    {
      source: string;
      leads: number;
      sales: number;
      confirmedHistorical: number;
      outcomes: Map<Outcome, number>;
    }
  >();
  for (const lead of leads) {
    const source =
      lead.source?.trim().replace(/\s+/g, " ") || "Source not recorded";
    const row = sourceMap.get(source) ?? {
      source,
      leads: 0,
      sales: 0,
      confirmedHistorical: 0,
      outcomes: new Map<Outcome, number>(),
    };
    const result = outcome(lead);
    row.leads++;
    row.sales += result === "sales" ? 1 : 0;
    row.confirmedHistorical += result === "historical-confirmed" ? 1 : 0;
    row.outcomes.set(result, (row.outcomes.get(result) ?? 0) + 1);
    sourceMap.set(source, row);
  }
  const sources = [...sourceMap.values()].sort(
    (a, b) => b.leads - a.leads || a.source.localeCompare(b.source),
  );
  const chartSources = sources
    .slice(0, 8)
    .map((row) => ({ ...row, id: `source:${row.source}` }));
  const grouped = sources.slice(8);
  if (grouped.length) {
    const combined = new Map<Outcome, number>();
    for (const row of grouped)
      for (const [key, count] of row.outcomes)
        combined.set(key, (combined.get(key) ?? 0) + count);
    chartSources.push({
      id: "group:other-sources",
      source: "Other sources",
      leads: grouped.reduce((sum, row) => sum + row.leads, 0),
      sales: grouped.reduce((sum, row) => sum + row.sales, 0),
      confirmedHistorical: grouped.reduce(
        (sum, row) => sum + row.confirmedHistorical,
        0,
      ),
      outcomes: combined,
    });
  }
  const nodes = [
    ...chartSources.map((row) => ({
      id: row.id,
      label: row.source,
      column: 0,
    })),
    ...outcomes
      .filter((result) =>
        chartSources.some((row) => row.outcomes.has(result.id)),
      )
      .map((result) => ({
        id: `outcome:${result.id}`,
        label: result.label,
        column: 1,
      })),
  ];
  const links = chartSources.flatMap((row) =>
    [...row.outcomes].map(([key, value]) => ({
      source: row.id,
      target: `outcome:${key}`,
      value,
    })),
  );
  const sales = sources.reduce((sum, row) => sum + row.sales, 0);
  const confirmedHistorical = sources.reduce(
    (sum, row) => sum + row.confirmedHistorical,
    0,
  );
  const confirmedEngagements = sales + confirmedHistorical;
  const lossReasons = [
    ...new Set(
      leads
        .filter((l) => ["Abandoned", "Lost", "Declined"].includes(l.lifecycle))
        .map((l) => l.closeReason ?? "Reason not recorded"),
    ),
  ].map((reason) => ({
    reason,
    count: leads.filter(
      (l) =>
        ["Abandoned", "Lost", "Declined"].includes(l.lifecycle) &&
        (l.closeReason ?? "Reason not recorded") === reason,
    ).length,
  }));
  return {
    lossReasons,
    nodes,
    links,
    sources,
    total: leads.length,
    sales,
    confirmedHistorical,
    confirmedEngagements,
    confirmedShare: leads.length ? confirmedEngagements / leads.length : null,
    conversion: leads.length ? sales / leads.length : null,
    groupedSourceCount: grouped.length,
  };
}
