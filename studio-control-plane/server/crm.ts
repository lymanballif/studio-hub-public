import { validateRelationshipPatch } from "./relationship-context.js";
import { randomUUID } from "node:crypto";
import type { Contact, ContactAffiliation } from "../shared/crm.js";
import type { Organization, Person, StudioState } from "../shared/types.js";
import {
  migrateCompanyContacts,
  migrateCrmContacts,
  refreshCompanyContacts,
} from "./crm-migration.js";
import {
  operationalReview,
  publishOperationalFields,
} from "./operational-review.js";
import {
  findContactIdentityMatches,
  reusableContactIdentity,
} from "../shared/contact-identity.js";
import { canonicalCrmId } from "../shared/crm-records.js";

type Fail = (message: string, status?: number) => never;
const managesContacts = (actor: Person) =>
  actor.active !== false &&
  actor.type !== "Contractor" &&
  ["Partner", "Operations"].includes(actor.role);
function assertNewContactIdentity(
  state: StudioState,
  next: Contact,
  fail: Fail,
  before?: Contact,
): void {
  const previous = new Set(
    before
      ? findContactIdentityMatches(state, before, before.id).map(
          (row) => row.id,
        )
      : [],
  );
  if (
    findContactIdentityMatches(state, next, before?.id).some(
      (row) => !previous.has(row.id),
    )
  )
    fail(
      "A contact already uses this email address or this name and phone number. Open the existing contact and add a company connection instead.",
      409,
    );
}
const fieldValue = (contact: Contact, key: string): unknown => {
  if (
    key === "name" ||
    key === "phoneNumber" ||
    key === "relationshipNotes" ||
    key === "nextFollowUp"
  )
    return contact[key];
  if (/^emails\.\d+$/.test(key))
    return contact.emails[Number(key.split(".")[1])];
  const match = /^affiliations\.([^.]+)\.(title|emails)(?:\.(\d+))?$/.exec(key);
  const link =
    match && contact.affiliations.find((item) => item.id === match[1]);
  return (
    link &&
    (match![2] === "title" ? link.title : link.emails[Number(match![3])])
  );
};
function carryReview(
  state: StudioState,
  before: Contact,
  after: Contact,
): void {
  const review = operationalReview(state, "contacts", before);
  if (!review) return;
  const fields = Object.fromEntries(
    Object.entries(review.fields).filter(
      ([key]) => fieldValue(before, key) === fieldValue(after, key),
    ),
  );
  if (Object.keys(fields).length)
    publishOperationalFields(
      state,
      "contacts",
      after,
      fields,
      review.reviewedBy,
      review.reviewedAt,
    );
}
function validateLink(
  contact: Contact,
  link: ContactAffiliation,
  fail: Fail,
): void {
  if (link.status === "Current" && link.endedOn)
    fail("A current connection cannot have an end date. Mark it Past first.");
  if (link.startedOn && link.endedOn && link.endedOn < link.startedOn)
    fail("The end date must be on or after the start date.");
  if (
    link.status === "Current" &&
    contact.affiliations.some(
      (item) =>
        item.id !== link.id &&
        item.organizationId === link.organizationId &&
        item.status === "Current",
    )
  )
    fail("This contact already has a current connection to that company.");
}
function setPrimary(
  state: StudioState,
  contact: Contact,
  link: ContactAffiliation,
  primary: boolean | undefined,
  fail: Fail,
): void {
  const company =
    state.organizations.find((item) => item.id === link.organizationId) ??
    fail("Company not found", 404);
  if (primary === true && link.status !== "Current")
    fail("Only a current company connection can be the primary contact.");
  if (primary === true) {
    company.primaryContactId = contact.id;
    company.revision = (company.revision ?? 1) + 1;
  } else if (
    company.primaryContactId === contact.id &&
    ((primary === false && link.status === "Current") ||
      (link.status === "Past" &&
        !contact.affiliations.some(
          (item) =>
            item.id !== link.id &&
            item.organizationId === link.organizationId &&
            item.status === "Current",
        )))
  ) {
    company.primaryContactId = null;
    company.revision = (company.revision ?? 1) + 1;
  }
}
export function authorizeContactAction(
  state: StudioState,
  actor: Person,
  action: string,
  input: Record<string, unknown>,
  fail: Fail,
): void {
  if (!managesContacts(actor))
    fail("Only internal Partners and Operations can manage contacts.", 403);
  if (
    (input.notes ||
      (action !== "contact.create" && "notes" in input) ||
      input.shareWithStudio) &&
    !(actor.role === "Partner" && actor.financeAccess)
  )
    fail("Contact notes require financial access.", 403);
  if (
    action === "contact.update" &&
    !(actor.role === "Partner" && actor.financeAccess)
  ) {
    const contact = state.contacts?.find((c) => c.id === input.id);
    for (const key of ["relationshipNotes", "nextFollowUp"] as const)
      if (
        key in input &&
        contact?.[key] &&
        operationalReview(state, "contacts", contact)?.fields[key] !==
          contact[key]
      )
        fail(
          "This relationship context needs Partner review before it can be replaced.",
          409,
        );
  }
  if (
    action !== "contact.create" &&
    !state.contacts?.some((item) => item.id === input.id)
  )
    fail("Contact not found", 404);
}
export function applyContactAction(
  state: StudioState,
  actor: Person,
  action: string,
  input: Record<string, unknown>,
  fail: Fail,
  at: string,
) {
  migrateCrmContacts(state);
  authorizeContactAction(state, actor, action, input, fail);
  if (action === "contact.create" || action === "contact.update")
    validateRelationshipPatch(
      state,
      actor,
      input,
      fail,
      "contacts",
      state.contacts?.find((c) => c.id === input.id),
    );
  let contact: Contact;
  let changedLinkId: string | undefined;
  if (action === "contact.create") {
    contact = {
      id: randomUUID(),
      name: input.name as string,
      emails: input.emails as string[],
      phoneNumber: input.phoneNumber as string,
      ...(input.relationshipNotes !== undefined
        ? { relationshipNotes: input.relationshipNotes as string }
        : {}),
      notes: input.notes as string,
      affiliations: [],
      revision: 1,
    };
    for (const key of [
      "relationshipTypes",
      "relationshipStatus",
      "priority",
      "relationshipOwnerId",
      "nextFollowUpOn",
      "nextFollowUp",
    ] as const)
      if (key in input) Object.assign(contact, { [key]: input[key] });
    if (input.primary && !input.affiliation)
      fail("Choose a company before making this its primary contact.");
    if (input.affiliation) {
      const link = {
        ...(input.affiliation as Omit<ContactAffiliation, "id">),
        id: randomUUID(),
      };
      validateLink(contact, link, fail);
      contact.affiliations.push(link);
      changedLinkId = link.id;
    }
    assertNewContactIdentity(state, contact, fail);
    if (changedLinkId)
      setPrimary(
        state,
        contact,
        contact.affiliations[0],
        input.primary as boolean,
        fail,
      );
    state.contacts!.push(contact);
  } else {
    contact = state.contacts!.find((item) => item.id === input.id)!;
    if (contact.revision !== input.expectedContactRevision)
      fail(
        "This contact changed. Reopen the current record before saving.",
        409,
      );
    const before = structuredClone(contact);
    if (action === "contact.update") {
      const next = structuredClone(contact);
      for (const key of [
        "name",
        "emails",
        "phoneNumber",
        "notes",
        "relationshipNotes",
        "relationshipTypes",
        "relationshipStatus",
        "priority",
        "relationshipOwnerId",
        "nextFollowUpOn",
        "nextFollowUp",
      ] as const)
        if (key in input) Object.assign(next, { [key]: input[key] });
      assertNewContactIdentity(state, next, fail, before);
      for (const key of [
        "name",
        "emails",
        "phoneNumber",
        "notes",
        "relationshipNotes",
        "relationshipTypes",
        "relationshipStatus",
        "priority",
        "relationshipOwnerId",
        "nextFollowUpOn",
        "nextFollowUp",
      ] as const)
        if (key in input) Object.assign(contact, { [key]: next[key] });
    } else if (action === "contact.affiliation.add") {
      const link: ContactAffiliation = {
        id: randomUUID(),
        organizationId: input.organizationId as string,
        title: input.title as string,
        emails: input.emails as string[],
        status: input.status as ContactAffiliation["status"],
        startedOn: input.startedOn as string | null,
        endedOn: input.endedOn as string | null,
      };
      assertNewContactIdentity(
        state,
        { ...contact, affiliations: [...contact.affiliations, link] },
        fail,
        before,
      );
      validateLink(contact, link, fail);
      setPrimary(state, contact, link, input.primary as boolean, fail);
      contact.affiliations.push(link);
      changedLinkId = link.id;
    } else {
      const link =
        contact.affiliations.find((item) => item.id === input.affiliationId) ??
        fail("Company connection not found", 404);
      const next = structuredClone(link);
      for (const key of [
        "title",
        "emails",
        "status",
        "startedOn",
        "endedOn",
      ] as const)
        if (key in input) Object.assign(next, { [key]: input[key] });
      assertNewContactIdentity(
        state,
        {
          ...contact,
          affiliations: contact.affiliations.map((item) =>
            item.id === link.id ? next : item,
          ),
        },
        fail,
        before,
      );
      validateLink(contact, next, fail);
      setPrimary(
        state,
        contact,
        next,
        input.primary as boolean | undefined,
        fail,
      );
      Object.assign(link, next);
      changedLinkId = link.id;
    }
    contact.revision++;
    carryReview(state, before, contact);
  }
  if (input.shareWithStudio) {
    const fields: Record<string, string> = {
      ...operationalReview(state, "contacts", contact)?.fields,
    };
    if (action === "contact.create" || action === "contact.update") {
      fields.name = contact.name;
      fields.phoneNumber = contact.phoneNumber;
      contact.emails.forEach((email, index) => {
        fields[`emails.${index}`] = email;
      });
    }
    if (changedLinkId) {
      const link = contact.affiliations.find(
        (item) => item.id === changedLinkId,
      )!;
      fields[`affiliations.${link.id}.title`] = link.title;
      link.emails.forEach((email, index) => {
        fields[`affiliations.${link.id}.emails.${index}`] = email;
      });
    }
    publishOperationalFields(state, "contacts", contact, fields, actor.id, at);
  }
  refreshCompanyContacts(state);
  return {
    id: contact.id,
    ...(changedLinkId ? { affiliationId: changedLinkId } : {}),
  };
}

/** Old quick-add and integration callers continue to edit the primary person. */
export function applyCompanyContactPatch(
  state: StudioState,
  company: Organization,
  patch: Record<string, unknown>,
  fail: Fail,
): void {
  if ("contacts" in patch)
    fail(
      "Manage company contacts through contact records and company connections.",
    );
  migrateCompanyContacts(state, company);
  if ("primaryContactId" in patch) {
    if (["contactName", "email", "phoneNumber"].some((key) => key in patch))
      fail("Choose a contact or edit their details; do not supply both.");
    if (patch.primaryContactId) {
      const selectedId = canonicalCrmId(
        state,
        "contact",
        patch.primaryContactId as string,
      );
      const contact =
        state.contacts?.find((item) => item.id === selectedId) ??
        fail("Contact not found", 404);
      const before = structuredClone(contact);
      if (
        !contact.affiliations.some(
          (link) =>
            link.organizationId === company.id && link.status === "Current",
        )
      )
        contact.affiliations.push({
          id: randomUUID(),
          organizationId: company.id,
          title: "",
          emails: [],
          status: "Current",
          startedOn: null,
          endedOn: null,
        });
      contact.revision++;
      carryReview(state, before, contact);
      patch = { ...patch, primaryContactId: selectedId };
    }
    company.primaryContactId = patch.primaryContactId as string | null;
  } else if (
    ["contactName", "email", "phoneNumber"].some((key) => key in patch)
  ) {
    let contact = state.contacts?.find(
      (item) => item.id === company.primaryContactId,
    );
    let reused = false;
    if (
      !contact &&
      ["contactName", "email", "phoneNumber"].some(
        (key) =>
          typeof patch[key] === "string" && (patch[key] as string).trim(),
      )
    ) {
      const identity = {
        name: patch.contactName as string | undefined,
        emails: patch.email ? [patch.email as string] : [],
        phoneNumber: patch.phoneNumber as string | undefined,
      };
      contact = reusableContactIdentity(state, identity);
      if (contact) {
        const before = structuredClone(contact);
        if (
          !contact.affiliations.some(
            (link) =>
              link.organizationId === company.id && link.status === "Current",
          )
        )
          contact.affiliations.push({
            id: randomUUID(),
            organizationId: company.id,
            title: "",
            emails: identity.emails,
            status: "Current",
            startedOn: null,
            endedOn: null,
          });
        contact.revision++;
        carryReview(state, before, contact);
        reused = true;
      } else {
        if (findContactIdentityMatches(state, identity).length)
          fail(
            "This contact information matches an existing person. Choose the existing contact before adding the company connection.",
            409,
          );
        contact = {
          id: randomUUID(),
          name: "",
          emails: [],
          phoneNumber: "",
          notes: "",
          affiliations: [
            {
              id: randomUUID(),
              organizationId: company.id,
              title: "",
              emails: [],
              status: "Current",
              startedOn: null,
              endedOn: null,
            },
          ],
          revision: 1,
        };
        state.contacts!.push(contact);
      }
      company.primaryContactId = contact.id;
    }
    if (contact) {
      const before = structuredClone(contact);
      const next = structuredClone(contact);
      if ("contactName" in patch && (!reused || !next.name))
        next.name = patch.contactName as string;
      if ("phoneNumber" in patch && (!reused || !next.phoneNumber))
        next.phoneNumber = patch.phoneNumber as string;
      if ("email" in patch) {
        const link = next.affiliations.find(
          (item) =>
            item.organizationId === company.id && item.status === "Current",
        )!;
        link.emails = reused
          ? [
              ...new Set([
                ...link.emails,
                ...(patch.email ? [patch.email as string] : []),
              ]),
            ]
          : patch.email
            ? [patch.email as string]
            : [];
      }
      assertNewContactIdentity(state, next, fail, before);
      contact.name = next.name;
      contact.phoneNumber = next.phoneNumber;
      const currentLink = contact.affiliations.find(
        (item) =>
          item.organizationId === company.id && item.status === "Current",
      )!;
      currentLink.emails = next.affiliations.find(
        (item) => item.id === currentLink.id,
      )!.emails;
      contact.revision++;
      carryReview(state, before, contact);
    }
  }
  refreshCompanyContacts(state);
}
