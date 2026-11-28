import type { Contact } from "../shared/crm.js";
import type { StudioState } from "../shared/types.js";
import { canonicalCrmId, visibleCrmRecords } from "../shared/crm-records.js";
import {
  contactIdentityEmails,
  contactIdentityName,
  contactIdentityPhone,
} from "../shared/contact-identity.js";

export interface ContactDuplicatePair {
  canonicalId: string;
  duplicateId: string;
  reason: string;
}
const shared = (a: string[], b: string[]) =>
  a.some((value) => b.includes(value));
const personal = (email: string) =>
  !/^(info|hello|contact|support|sales|office|admin|team|hr|careers|billing|press|media|legal|no-?reply|webmaster|service|marketing|jobs|accounts|reception|mail)@/i.test(
    email,
  );
/** Conservative migration cleanup. Names alone and shared company inboxes are never sufficient. */
export function planContactDuplicates(state: StudioState): {
  pairs: ContactDuplicatePair[];
  reviewGroups: string[][];
} {
  const roots = visibleCrmRecords(state, "contact");
  const groups = new Map(roots.map((row) => [row.id, [] as Contact[]]));
  for (const row of state.contacts ?? [])
    groups.get(canonicalCrmId(state, "contact", row.id))?.push(row);
  const parent = new Map(roots.map((row) => [row.id, row.id]));
  const root = (id: string): string => {
    while (parent.get(id) !== id) id = parent.get(id)!;
    return id;
  };
  const namesMatch = (a: Contact, b: Contact) =>
    !!contactIdentityName(a.name) &&
    !a.name.includes("@") &&
    !/^(unknown|unnamed(?: contact)?|contact|n\/a)$/.test(
      contactIdentityName(a.name),
    ) &&
    contactIdentityName(a.name) === contactIdentityName(b.name);
  const strong = (a: Contact, b: Contact) =>
    namesMatch(a, b) &&
    (shared(
      contactIdentityEmails(a).filter(personal),
      contactIdentityEmails(b).filter(personal),
    ) ||
      (!!contactIdentityPhone(a.phoneNumber) &&
        contactIdentityPhone(a.phoneNumber) ===
          contactIdentityPhone(b.phoneNumber)));
  const compatible = (a: Contact, b: Contact) => {
    const ae = contactIdentityEmails(a),
      be = contactIdentityEmails(b),
      ap = contactIdentityPhone(a.phoneNumber),
      bp = contactIdentityPhone(b.phoneNumber);
    return (
      namesMatch(a, b) &&
      (!ae.length || !be.length || shared(ae, be)) &&
      (!ap || !bp || ap === bp)
    );
  };
  const weak = (a: Contact, b: Contact) =>
    a.id.startsWith("contact-") &&
    b.id.startsWith("contact-") &&
    compatible(a, b) &&
    a.affiliations.some((link) =>
      b.affiliations.some(
        (other) =>
          canonicalCrmId(state, "organization", link.organizationId) ===
          canonicalCrmId(state, "organization", other.organizationId),
      ),
    );
  const richness = (id: string) => {
    const c = state.contacts!.find((row) => row.id === id)!;
    return (
      (state.organizations.some((row) => row.primaryContactId === id)
        ? 100
        : 0) +
      (c.name.includes("@") ? 0 : 30) +
      contactIdentityEmails(c).length * 10 +
      (c.phoneNumber ? 5 : 0) +
      c.affiliations.length +
      (c.notes ? 2 : 0)
    );
  };
  const pairs: ContactDuplicatePair[] = [];
  for (const mode of ["strong", "legacy"] as const)
    for (let i = 0; i < roots.length; i++)
      for (let j = i + 1; j < roots.length; j++) {
        const a = root(roots[i].id),
          b = root(roots[j].id);
        if (a === b) continue;
        const ga = groups.get(a)!,
          gb = groups.get(b)!;
        if (
          !(mode === "strong"
            ? ga.every((x) =>
                gb.every(
                  (y) =>
                    !contactIdentityPhone(x.phoneNumber) ||
                    !contactIdentityPhone(y.phoneNumber) ||
                    contactIdentityPhone(x.phoneNumber) ===
                      contactIdentityPhone(y.phoneNumber),
                ),
              ) && ga.some((x) => gb.some((y) => strong(x, y)))
            : ga.every((x) => gb.every((y) => compatible(x, y))) &&
              ga.some((x) => gb.some((y) => weak(x, y))))
        )
          continue;
        const [canonicalId, duplicateId] =
          richness(a) >= richness(b) ? [a, b] : [b, a];
        parent.set(duplicateId, canonicalId);
        groups.set(canonicalId, [
          ...groups.get(canonicalId)!,
          ...groups.get(duplicateId)!,
        ]);
        pairs.push({
          canonicalId,
          duplicateId,
          reason:
            mode === "strong"
              ? "Same normalized full name and matching personal email or phone."
              : "Repeated legacy company contact: same full name and company, with no conflicting email or phone.",
        });
      }
  const byName = new Map<string, Set<string>>();
  for (const row of roots) {
    const name = contactIdentityName(row.name);
    if (!name) continue;
    const ids = byName.get(name) ?? new Set<string>();
    ids.add(root(row.id));
    byName.set(name, ids);
  }
  return {
    pairs,
    reviewGroups: [...byName.values()]
      .filter((ids) => ids.size > 1)
      .map((ids) => [...ids]),
  };
}
