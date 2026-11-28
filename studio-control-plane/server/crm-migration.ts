import { createHash } from "node:crypto";
import type { Contact } from "../shared/crm.js";
import type { Organization, StudioState } from "../shared/types.js";
import {
  operationalReview,
  publishOperationalFields,
} from "./operational-review.js";
import {
  contactIdentityEmails,
  contactIdentityName,
  contactIdentityPhone,
  reusableContactIdentity,
  type ContactIdentity,
} from "../shared/contact-identity.js";
import { canonicalCrmId } from "../shared/crm-records.js";

const identity = (companyId: string, part: string) =>
  createHash("sha256")
    .update(JSON.stringify([companyId, part]))
    .digest("hex")
    .slice(0, 32);

/** Legacy company forms often repeated the primary person in their contact
 * list, with the address populated in only one copy. Name-only reuse is limited
 * to one unambiguous migrated identity at this same company. */
function legacyCompanyIdentity(
  state: StudioState,
  companyId: string,
  candidate: ContactIdentity,
): Contact | undefined {
  const name = contactIdentityName(candidate.name);
  if (
    !name ||
    name.includes("@") ||
    /^(?:unknown|unnamed(?: contact)?|contact|n\/a)$/.test(name)
  )
    return;
  const organizationId = canonicalCrmId(state, "organization", companyId);
  const matches = (state.contacts ?? []).filter(
    (row) =>
      row.id.startsWith("contact-") &&
      contactIdentityName(row.name) === name &&
      row.affiliations.some(
        (link) =>
          canonicalCrmId(state, "organization", link.organizationId) ===
          organizationId,
      ),
  );
  const ids = new Set(
    matches.map((row) => canonicalCrmId(state, "contact", row.id)),
  );
  if (ids.size !== 1) return;
  const emails = contactIdentityEmails(candidate),
    phone =
      contactIdentityPhone(candidate.phoneNumber) ||
      candidate.phoneNumber?.trim() ||
      "";
  if (
    matches.some((row) => {
      const otherEmails = contactIdentityEmails(row),
        otherPhone =
          contactIdentityPhone(row.phoneNumber) || row.phoneNumber.trim();
      return (
        (emails.length &&
          otherEmails.length &&
          !emails.some((email) => otherEmails.includes(email))) ||
        (phone && otherPhone && phone !== otherPhone)
      );
    })
  )
    return;
  return state.contacts?.find((row) => ids.has(row.id));
}

/** Company IDs and private source records survive; ambiguous names are never merged. */
export function migrateCompanyContacts(
  state: StudioState,
  company: Organization,
): void {
  state.contacts ??= [];
  if (company.primaryContactId !== undefined) return;
  const review = operationalReview(state, "organizations", company);
  company.primaryContactId = null;
  const candidates = [
    {
      key: "primary",
      name: company.contactName,
      emails: company.email ? [company.email] : [],
      phoneNumber: company.phoneNumber ?? "",
      title: "",
      notes: "",
      primary: true,
    },
    ...(company.contacts ?? []).map((contact, index) => ({
      key: String(index),
      name: contact.name,
      emails: contact.emails.filter(Boolean),
      phoneNumber: "",
      title: contact.role,
      notes: contact.notes,
      primary: false,
    })),
  ];
  for (const candidate of candidates) {
    if (
      !candidate.name.trim() &&
      !candidate.emails.length &&
      !candidate.phoneNumber &&
      !candidate.notes &&
      !candidate.title
    )
      continue;
    const suffix = identity(company.id, candidate.key);
    const addresses = [
      ...new Set(candidate.emails.map((email) => email.trim().toLowerCase())),
    ];
    const candidateIdentity = {
      name: candidate.name,
      emails: addresses,
      phoneNumber: candidate.phoneNumber,
    };
    let existing =
      reusableContactIdentity(state, candidateIdentity) ??
      legacyCompanyIdentity(state, company.id, candidateIdentity);
    let existingLink = existing?.affiliations.find(
      (link) => link.organizationId === company.id && link.status === "Current",
    );
    const combinedNotes =
      existing && candidate.notes && candidate.notes !== existing.notes
        ? [existing.notes, candidate.notes].filter(Boolean).join("\n\n")
        : (existing?.notes ?? candidate.notes);
    // Keep a separate retained record if combining would exceed storage limits
    // or collapse two distinct current-role descriptions. Original company
    // source rows are always retained verbatim.
    if (
      existing &&
      (combinedNotes.length > 12000 ||
        (existingLink &&
          new Set([...existingLink.emails, ...addresses]).size > 20) ||
        (!existingLink && existing.affiliations.length >= 200) ||
        (existingLink?.title &&
          candidate.title &&
          existingLink.title !== candidate.title))
    ) {
      existing = undefined;
      existingLink = undefined;
    }
    const priorReview = existing
      ? operationalReview(state, "contacts", existing)
      : undefined;
    const prior = existing ? structuredClone(existing) : undefined;
    const linkId = existingLink?.id ?? `affiliation-${suffix}`;
    const contact: Contact = existing ?? {
      id: `contact-${suffix}`,
      name: candidate.name,
      emails: [],
      phoneNumber: candidate.phoneNumber,
      notes: candidate.notes,
      revision: 1,
      affiliations: [],
    };
    if (existing) {
      contact.notes = combinedNotes;
      if (!contact.phoneNumber) contact.phoneNumber = candidate.phoneNumber;
      contact.revision++;
    } else {
      if (state.contacts.some((item) => item.id === contact.id))
        throw new Error("Duplicate migrated contact identity");
      state.contacts.push(contact);
    }
    if (existingLink) {
      existingLink.emails = [
        ...new Set([...existingLink.emails, ...addresses]),
      ];
      if (!existingLink.title) existingLink.title = candidate.title;
    } else
      contact.affiliations.push({
        id: linkId,
        organizationId: company.id,
        title: candidate.title,
        emails: addresses,
        status: "Current",
        startedOn: null,
        endedOn: null,
      });
    const link = contact.affiliations.find((item) => item.id === linkId)!;
    if (candidate.primary) company.primaryContactId = contact.id;
    if (review || priorReview) {
      const fields: Record<string, string> = { ...priorReview?.fields };
      if (prior && prior.phoneNumber !== contact.phoneNumber)
        delete fields.phoneNumber;
      if (
        existingLink &&
        prior?.affiliations.find((item) => item.id === linkId)?.title !==
          link.title
      )
        delete fields[`affiliations.${linkId}.title`];
      const source = candidate.primary
        ? "contactName"
        : `contacts.${candidate.key}.name`;
      if (
        review?.fields[source] !== undefined &&
        candidate.name === contact.name
      )
        fields.name = review.fields[source];
      if (
        candidate.primary &&
        review?.fields.phoneNumber !== undefined &&
        candidate.phoneNumber === contact.phoneNumber
      )
        fields.phoneNumber = review.fields.phoneNumber;
      candidate.emails.forEach((_email, index) => {
        const value =
          review?.fields[
            candidate.primary
              ? "email"
              : `contacts.${candidate.key}.emails.${index}`
          ];
        if (value !== undefined)
          fields[
            `affiliations.${linkId}.emails.${link.emails.indexOf(candidate.emails[index].trim().toLowerCase())}`
          ] = value;
      });
      const title = review?.fields[`contacts.${candidate.key}.role`];
      if (
        !candidate.primary &&
        title !== undefined &&
        candidate.title === link.title
      )
        fields[`affiliations.${linkId}.title`] = title;
      const evidence = review ?? priorReview!;
      if (Object.keys(fields).length) {
        publishOperationalFields(
          state,
          "contacts",
          contact,
          fields,
          evidence.reviewedBy,
          evidence.reviewedAt,
        );
        const publication = operationalReview(state, "contacts", contact)!;
        // Unchanged fields keep their original review provenance.
        for (const [key, value] of Object.entries(priorReview?.fields ?? {}))
          if (fields[key] === value && priorReview?.fieldReviews?.[key])
            (publication.fieldReviews ??= {})[key] =
              priorReview.fieldReviews[key];
        const workflowFields = priorReview?.workflowFields?.filter(
          (key) => fields[key] === priorReview.fields[key],
        );
        if (workflowFields?.length) publication.workflowFields = workflowFields;
      }
    }
  }
}

export function migrateCrmContacts(state: StudioState): void {
  state.contacts ??= [];
  for (const company of state.organizations)
    migrateCompanyContacts(state, company);
}

/** Compatibility fields are a projection of the selected current contact. */
export function refreshCompanyContacts(state: StudioState): void {
  for (const company of state.organizations) {
    if (company.primaryContactId === undefined) continue;
    const contact = state.contacts?.find(
      (item) => item.id === company.primaryContactId,
    );
    const link = contact?.affiliations.find(
      (item) => item.organizationId === company.id && item.status === "Current",
    );
    const review = operationalReview(state, "organizations", company);
    const next = {
      contactName: link ? contact!.name : "",
      email: link ? link.emails[0] || contact!.emails[0] || "" : "",
      phoneNumber: link ? contact!.phoneNumber : "",
    };
    const changed =
      company.contactName !== next.contactName ||
      company.email !== next.email ||
      (company.phoneNumber ?? "") !== next.phoneNumber ||
      Boolean(company.primaryContactId && !link);
    if (changed)
      Object.assign(company, next, {
        primaryContactId: link ? contact!.id : null,
        revision: (company.revision ?? 1) + 1,
      });
    const contactReview =
      contact && link
        ? operationalReview(state, "contacts", contact)
        : undefined;
    const evidence = review ?? contactReview;
    if (evidence) {
      const fields = { ...review?.fields };
      delete fields.contactName;
      delete fields.email;
      delete fields.phoneNumber;
      if (contact && link) {
        const shared = contactReview?.fields ?? {};
        if (shared.name !== undefined) fields.contactName = shared.name;
        if (shared.phoneNumber !== undefined)
          fields.phoneNumber = shared.phoneNumber;
        const email =
          shared[`affiliations.${link.id}.emails.0`] ?? shared["emails.0"];
        if (email !== undefined) fields.email = email;
      }
      if (
        Object.keys(fields).length &&
        (changed ||
          !review ||
          JSON.stringify(fields) !== JSON.stringify(review.fields))
      )
        publishOperationalFields(
          state,
          "organizations",
          company,
          fields,
          evidence.reviewedBy,
          evidence.reviewedAt,
        );
    }
  }
}
