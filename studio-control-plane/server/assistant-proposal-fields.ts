import type { StudioState } from "../shared/types.js";

const clip = (text: string, length: number) =>
  text.length > length ? text.slice(0, length - 1) + "…" : text;
const validCurrency = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Z]{3}$/.test(value) ? value : null;
/** Only declared command/field pairs carry money. Unmapped future fields stay explicitly unknown. */
export function proposalCurrency(
  state: StudioState,
  action: string,
  payload: Record<string, unknown>,
  field: string,
): string | null {
  const project = (id: unknown) => state.projects.find((row) => row.id === id);
  let currency: unknown;
  switch (action) {
    case "offer.revise":
      if (field === "feeCents")
        currency = state.offers.find((row) => row.id === payload.id)?.currency;
      break;
    case "offer.create":
      if (field === "feeCents") currency = payload.currency;
      break;
    case "opportunity.create":
      if (field === "valueCents") currency = payload.currency;
      break;
    case "finance.plan.save":
      if (field === "goalCents") currency = payload.currency;
      break;
    case "project.create":
      if (field === "feeCents")
        currency = payload.currency === undefined ? "USD" : payload.currency;
      break;
    case "opportunity.update":
      if (field === "valueCents") {
        const target = state.opportunities.find((row) => row.id === payload.id);
        if (target)
          currency =
            payload.currency === undefined ? target.currency : payload.currency;
      }
      break;
    case "finance.project.save":
      if (field === "feeCents") currency = project(payload.id)?.currency;
      break;
    case "change.create":
      if (field === "feeCents") currency = project(payload.projectId)?.currency;
      break;
    case "invoice.create":
      if (field === "amountCents")
        currency = project(payload.projectId)?.currency;
      break;
    case "invoice.update":
    case "invoice.payment":
      if (field === "amountCents") {
        const invoice = state.invoices.find((row) => row.id === payload.id);
        if (invoice)
          currency = invoice.currency ?? project(invoice.projectId)?.currency;
      }
      break;
    case "government-bid.create":
      if (field === "valueCents") currency = state.studio.currency;
      break;
    case "government-bid.update":
      if (field === "valueCents")
        currency = state.governmentBids?.find(
          (row) => row.id === payload.id,
        )?.currency;
      break;
    case "proposal.update":
      if (field === "budgetCents")
        currency = state.proposals?.find(
          (row) => row.id === payload.id,
        )?.currency;
      break;
    case "person.create":
      if (field === "costRateCents") currency = state.studio.currency;
      break;
    case "person.update":
      if (
        field === "costRateCents" &&
        state.people.some((row) => row.id === payload.id)
      )
        currency = state.studio.currency;
      break;
  }
  return validCurrency(currency);
}
function formatMoney(value: number, currency: string | null): string {
  if (currency) {
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        currencyDisplay: "code",
      }).format(value / 100);
    } catch {
      /* Unknown stays unknown. */
    }
  }
  return `${value} cents (currency unavailable)`;
}
/** Display-only formatting never changes the validated command payload. */
export function proposalFields(
  state: StudioState,
  action: string,
  payload: Record<string, unknown>,
) {
  const named = [
    ...state.projects,
    ...state.people,
    ...state.organizations,
    ...state.opportunities,
  ]
    .map((row) => [row.id, row.name] as const)
    .concat(
      [...state.assignments, ...state.deliverables].map(
        (row) => [row.id, row.title] as const,
      ),
      state.events.map((row) => [row.id, row.title] as const),
    );
  const names = new Map(named);
  const label = (key: string) =>
    key === "id"
      ? "Record"
      : key
          .replace(/Ids?$/, "")
          .replace(/Cents$/, "")
          .replace(/([A-Z])/g, " $1")
          .replace(/^./, (c) => c.toUpperCase())
          .trim();
  const show = (key: string, value: unknown): string => {
    if (value == null || value === "") return "Not set";
    if (Array.isArray(value))
      return value.map((item) => show(key, item)).join(", ") || "None";
    if (typeof value === "string") return names.get(value) ?? clip(value, 240);
    if (typeof value === "number")
      return key.endsWith("Cents")
        ? formatMoney(value, proposalCurrency(state, action, payload, key))
        : String(value);
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return clip(JSON.stringify(value), 240);
  };
  return Object.entries(payload)
    .slice(0, 20)
    .map(([key, value]) => ({ label: label(key), value: show(key, value) }));
}
