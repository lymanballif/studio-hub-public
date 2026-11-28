import type { Person, StudioState } from "../shared/types.js";

// Studio portrait identities belong in the private deployment, not source.
export const suppliedTeamProfiles: ReadonlyArray<{
  email: string;
  name: string;
  asset: string;
}> = [];

export function suppliedProfile(person: Pick<Person, "email">) {
  const email = person.email?.trim().toLowerCase();
  return suppliedTeamProfiles.find((profile) => profile.email === email);
}

export function personAvatarUrl(person: Pick<Person, "id" | "email">) {
  return suppliedProfile(person)
    ? `/api/people/${encodeURIComponent(person.id)}/avatar`
    : undefined;
}

/** Resolve imported identity placeholders from the same verified roster as portraits. */
export function personDisplayName(
  person: Pick<Person, "id" | "email" | "name">,
  candidate = person.name,
) {
  const name = candidate.trim();
  const identifier =
    !name || name === person.id || name === person.id.slice(0, 8);
  return identifier || /^Team member(?: \d+)?$/.test(name)
    ? (suppliedProfile(person)?.name ??
        (identifier ? "Team member" : candidate))
    : candidate;
}

// Presentation metadata never modifies persisted people, permissions or exports.
export function withPortraits(state: StudioState): StudioState {
  return {
    ...state,
    people: state.people.map((person) => {
      const avatarUrl = personAvatarUrl(person);
      const name = personDisplayName(person);
      if (name === person.name)
        return avatarUrl ? { ...person, avatarUrl } : person;
      const initials = name
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => Array.from(word)[0])
        .join("")
        .toUpperCase();
      return { ...person, name, initials, ...(avatarUrl ? { avatarUrl } : {}) };
    }),
  };
}
