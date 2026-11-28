import type { Person } from "./types.js";

export const contactMethods = [
  "Personal email",
  "New Apology email",
  "Phone",
  "Telegram",
  "Discord",
] as const;
export const tshirtSizes = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "2XL",
  "3XL",
  "4XL",
  "5XL",
  "Other",
] as const;
export interface PersonalDetails {
  personalEmail?: string;
  newApologyEmail?: string;
  phoneNumber?: string;
  preferredContactMethod?: "" | (typeof contactMethods)[number];
  telegramUsername?: string;
  discordUsername?: string;
  githubUsername?: string;
  website?: string;
  homeAddress?: string;
  timezone?: string;
  tshirtSize?: "" | (typeof tshirtSizes)[number];
  notes?: string;
}
export const personalDetailFields = [
  "personalEmail",
  "newApologyEmail",
  "phoneNumber",
  "preferredContactMethod",
  "telegramUsername",
  "discordUsername",
  "githubUsername",
  "website",
  "homeAddress",
  "timezone",
  "tshirtSize",
  "notes",
] as const;
export async function personalDetailsSourceHash(
  details: PersonalDetails,
): Promise<string> {
  const body = Object.fromEntries(
    personalDetailFields.map((key) => [key, details[key] ?? null]),
  );
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(body)),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export const canAccessPersonalDetails = (actor: Person, personId: string) =>
  actor.active !== false &&
  (actor.id === personId ||
    (actor.type !== "Contractor" && actor.role === "Partner"));

export const isInternalPerson = (
  person: Pick<Person, "type"> & { relationship?: string },
) =>
  person.relationship
    ? ["Internal contractor", "Employee"].includes(person.relationship)
    : person.type !== "Contractor";

export const validPersonalTimezone = (value: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
};

export function personalDetailsValues(
  details: PersonalDetails = {},
): Required<PersonalDetails> {
  return {
    personalEmail: "",
    newApologyEmail: "",
    phoneNumber: "",
    preferredContactMethod: "",
    telegramUsername: "",
    discordUsername: "",
    githubUsername: "",
    website: "",
    homeAddress: "",
    timezone: "",
    tshirtSize: "",
    notes: "",
    ...details,
  };
}
