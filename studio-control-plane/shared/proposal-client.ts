import {
  optionPricing,
  optionSchedule,
  proposalBasis,
  proposalIssues,
  retainerPricing,
  type Proposal,
} from "./proposals.js";
import type { StudioState } from "./types.js";

/** An explicit presentation boundary. Never pass internal proposal/state to the preview renderer. */
export function proposalClientView(p: Proposal, state: StudioState) {
  return {
    name: p.name,
    client:
      state.organizations.find((item) => item.id === p.organizationId)?.name ??
      "",
    currency: p.currency,
    prepared:
      !!p.planningSnapshot &&
      p.planningSnapshot.basis === proposalBasis(p, state) &&
      proposalIssues(p, state).length === 0,
    brief: p.brief,
    outcome: p.outcome,
    exclusions: p.exclusions,
    responsibilities: p.responsibilities,
    assumptions: p.assumptions,
    startDate: p.startDate,
    packages: p.options.map((option) => ({
      name: option.name,
      summary: option.summary,
      recommended: option.recommended,
      priceCents: optionPricing(p, option.id, state.people).priceCents,
      phases: optionSchedule(p, option.id).phases.map(
        ({ phase, startWeek, endWeek }) => ({
          name: phase.name,
          deliverables: phase.deliverables,
          revisions: phase.revisions,
          startWeek: startWeek + 1,
          endWeek,
          weeks: phase.weeks,
        }),
      ),
    })),
    retainers: p.retainers.map((retainer) => ({
      name: retainer.name,
      summary: retainer.summary,
      months: retainer.months,
      priceCents: retainerPricing(p, retainer, state.people).priceCents,
    })),
  };
}
export type ProposalClientView = ReturnType<typeof proposalClientView>;
export function proposalClientBrief(view: ProposalClientView) {
  const money = (n: number | null) =>
    n == null
      ? "To be confirmed"
      : new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: view.currency,
        }).format(n / 100);
  return `# ${view.name}\n\n${view.client}\n${view.prepared ? "Prepared proposal preview — not an offer or acceptance." : "Indicative draft — scope, timing and prices subject to review."}\n\n## Brief\n${view.brief}\n\n## Intended outcome\n${view.outcome}\n\nProposed start: ${view.startDate ?? "To be confirmed"}\n\n${view.packages.map((p) => `## ${p.name}${p.recommended ? " (recommended)" : ""}\n${p.summary}\n\nPackage price: ${money(p.priceCents)}\n\n${p.phases.map((phase) => `### ${phase.name}\n${phase.deliverables}\n${phase.weeks == null ? "Timing to be confirmed" : `Weeks ${phase.startWeek}–${phase.endWeek}`} · ${phase.revisions ?? "Unconfirmed"} feedback rounds`).join("\n\n")}`).join("\n\n")}\n\n${view.retainers.map((r) => `## Optional ${r.name}\n${r.summary}\n${money(r.priceCents)}/month · ${r.months ?? "Unconfirmed"} months`).join("\n\n")}\n\n## Out of scope\n${view.exclusions}\n\n## Client responsibilities\n${view.responsibilities}\n\n## Assumptions\n${view.assumptions}\n`;
}
