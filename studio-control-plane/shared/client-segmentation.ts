import type { Opportunity, Organization } from "./types.js";
import type { Contact } from "./crm.js";

export const CLIENT_PRIORITIES = ["High", "Medium", "Low / Cold"] as const;
export const CLIENT_CATEGORIES = ["Brand", "Agency"] as const;
export type ClientPriority = (typeof CLIENT_PRIORITIES)[number];
export type ClientCategory = (typeof CLIENT_CATEGORIES)[number];
export interface ClientTags {
  priority?: ClientPriority | null;
  category?: ClientCategory | null;
}
export interface ClientFilters {
  priority: "" | "unset" | ClientPriority;
  category: "" | "unset" | ClientCategory;
  industry: string;
  missing: "" | "client" | "contact";
}
export const EMPTY_CLIENT_FILTERS: ClientFilters = {
  priority: "",
  category: "",
  industry: "",
  missing: "",
};

/** Priority can vary by prospect; a linked prospect's category always belongs to its client. */
export function opportunityTags(
  opportunity: ClientTags,
  organization?: Organization,
): ClientTags {
  return {
    priority: opportunity.priority ?? organization?.priority,
    category: organization ? organization.category : opportunity.category,
  };
}

export function matchesClientFilters(
  tags: ClientTags,
  organization: Organization | undefined,
  filters: ClientFilters,
): boolean {
  return (
    (!filters.priority ||
      (filters.priority === "unset"
        ? !tags.priority
        : tags.priority === filters.priority)) &&
    (!filters.category ||
      (filters.category === "unset"
        ? !tags.category
        : tags.category === filters.category)) &&
    (!filters.industry ||
      (filters.industry === "unset"
        ? !organization?.industry.trim()
        : organization?.industry.trim() === filters.industry)) &&
    (!filters.missing ||
      (filters.missing === "client"
        ? !organization
        : !organization?.contactName.trim()))
  );
}

export function priorityOrder(
  priority: ClientPriority | null | undefined,
): number {
  return priority === "High"
    ? 0
    : priority === "Medium"
      ? 1
      : priority === "Low / Cold"
        ? 3
        : 2;
}

function contactSearch(companyId: string, contacts: Contact[]): string {
  return contacts
    .filter((contact) =>
      contact.affiliations.some((link) => link.organizationId === companyId),
    )
    .map(
      (contact) =>
        `${contact.name} ${contact.emails.join(" ")} ${contact.phoneNumber} ${contact.affiliations
          .filter((link) => link.organizationId === companyId)
          .map((link) => `${link.title} ${link.emails.join(" ")}`)
          .join(" ")}`,
    )
    .join(" ");
}
export function filterClients(
  clients: Organization[],
  filters: ClientFilters,
  query = "",
  contacts: Contact[] = [],
): Organization[] {
  const search = query.trim().toLocaleLowerCase();
  return clients
    .filter(
      (client) =>
        matchesClientFilters(client, client, filters) &&
        `${client.code ?? ""} ${client.name} ${client.industry} ${client.contactName} ${client.email} ${client.phoneNumber ?? ""} ${(client.contacts ?? []).map((contact) => `${contact.name} ${contact.emails.join(" ")}`).join(" ")} ${contactSearch(client.id, contacts)}`
          .toLocaleLowerCase()
          .includes(search),
    )
    .sort((a, b) => priorityOrder(a.priority) - priorityOrder(b.priority));
}

export function filterProspects(
  opportunities: Opportunity[],
  organizations: Organization[],
  filters: ClientFilters,
  query = "",
  contacts: Contact[] = [],
): Opportunity[] {
  const clients = new Map(organizations.map((client) => [client.id, client]));
  const search = query.trim().toLocaleLowerCase();
  return opportunities
    .filter((opportunity) => {
      const client = clients.get(opportunity.organizationId);
      return (
        matchesClientFilters(
          opportunityTags(opportunity, client),
          client,
          filters,
        ) &&
        `${opportunity.name} ${client?.code ?? ""} ${client?.name ?? ""} ${client?.contactName ?? ""} ${client?.email ?? ""} ${client ? contactSearch(client.id, contacts) : ""}`
          .toLocaleLowerCase()
          .includes(search)
      );
    })
    .sort(
      (a, b) =>
        priorityOrder(
          opportunityTags(a, clients.get(a.organizationId)).priority,
        ) -
        priorityOrder(
          opportunityTags(b, clients.get(b.organizationId)).priority,
        ),
    );
}
