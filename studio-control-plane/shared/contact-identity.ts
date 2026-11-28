import type { Contact } from "./crm.js";
import type { StudioState } from "./types.js";
import { canonicalCrmId, crmAliasIds } from "./crm-records.js";

export interface ContactIdentity {
  name?: string;
  emails?: readonly string[];
  phoneNumber?: string;
  affiliations?: readonly { emails: readonly string[] }[];
}

export const contactIdentityName = (value = "") =>
  value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
export const contactIdentityEmails = (contact: ContactIdentity): string[] => [
  ...new Set(
    [
      ...(contact.emails ?? []),
      ...(contact.affiliations ?? []).flatMap((link) => [...link.emails]),
    ]
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  ),
];
export function contactIdentityPhone(value = ""): string {
  const digits = value.replace(/\D/g, "");
  // Only normalize the unambiguous North American country prefix. Do not
  // collapse extensions, international prefixes or short local numbers.
  return digits.length < 10
    ? ""
    : digits.length === 11 && digits.startsWith("1")
      ? digits.slice(1)
      : digits;
}
export function contactIdentitiesMatch(
  left: ContactIdentity,
  right: ContactIdentity,
): boolean {
  const emails = new Set(contactIdentityEmails(left));
  if (contactIdentityEmails(right).some((email) => emails.has(email)))
    return true;
  const name = contactIdentityName(left.name),
    phone = contactIdentityPhone(left.phoneNumber);
  return (
    !!name &&
    name === contactIdentityName(right.name) &&
    !!phone &&
    phone === contactIdentityPhone(right.phoneNumber)
  );
}
/** A shared mailbox alone is a conflict to review, never proof of one person. */
export function sameContactIdentity(
  left: ContactIdentity,
  right: ContactIdentity,
): boolean {
  const name = contactIdentityName(left.name);
  if (
    !name ||
    name.includes("@") ||
    /^(?:unknown|unnamed(?: contact)?|contact)$/.test(name) ||
    name !== contactIdentityName(right.name)
  )
    return false;
  const leftPhone = contactIdentityPhone(left.phoneNumber),
    rightPhone = contactIdentityPhone(right.phoneNumber);
  if (leftPhone && rightPhone && leftPhone !== rightPhone) return false;
  return contactIdentitiesMatch(left, right);
}
/** Include retained identities when matching, but return each canonical person once. */
export function findContactIdentityMatches(
  state: StudioState,
  identity: ContactIdentity,
  exceptId?: string,
): Contact[] {
  const excluded = exceptId
    ? canonicalCrmId(state, "contact", exceptId)
    : undefined;
  const ids = new Set(
    (state.contacts ?? [])
      .filter((row) => contactIdentitiesMatch(identity, row))
      .map((row) => canonicalCrmId(state, "contact", row.id)),
  );
  return (state.contacts ?? []).filter(
    (row) => ids.has(row.id) && row.id !== excluded,
  );
}
export function reusableContactIdentity(
  state: StudioState,
  identity: ContactIdentity,
): Contact | undefined {
  const matches = findContactIdentityMatches(state, identity);
  if (matches.length !== 1) return undefined;
  const ids = new Set(crmAliasIds(state, "contact", matches[0].id));
  return (state.contacts ?? []).some(
    (row) => ids.has(row.id) && sameContactIdentity(identity, row),
  )
    ? matches[0]
    : undefined;
}
