import type { Person, StudioState } from "./types.js";

export const officeHoursStages = [
  "Potential",
  "To invite",
  "Invited",
  "Confirmed",
  "Appeared",
  "Passed",
] as const;
export type OfficeHoursStage = (typeof officeHoursStages)[number];
export const officeHoursEpisodeStatuses = [
  "Planning",
  "Scheduled",
  "Aired",
  "Cancelled",
] as const;
export interface OfficeHoursGuest {
  id: string;
  name: string;
  organization: string;
  email: string;
  profileUrl: string;
  topic: string;
  stage: OfficeHoursStage;
  ownerId: string | null;
  invitedOn: string | null;
  confirmedOn: string | null;
  followUpOn: string | null;
  notes: string;
  boardOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface OfficeHoursEpisode {
  id: string;
  title: string;
  topic: string;
  guestIds: string[];
  hostId: string | null;
  startsAt: string | null;
  durationMinutes: number;
  status: (typeof officeHoursEpisodeStatuses)[number];
  streamUrl: string;
  recordingUrl: string;
  notes: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface OfficeHours {
  guests: OfficeHoursGuest[];
  episodes: OfficeHoursEpisode[];
}
export const emptyOfficeHours = (): OfficeHours => ({
  guests: [],
  episodes: [],
});
export const canUseOfficeHours = (
  person: Pick<Person, "type" | "active"> | null | undefined,
) => !!person && person.type === "Employee" && person.active !== false;
export const sortOfficeHoursGuests = (guests: OfficeHoursGuest[]) =>
  [...guests].sort(
    (a, b) =>
      a.boardOrder - b.boardOrder ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
export const officeHoursFollowUpDue = (
  guest: OfficeHoursGuest,
  today: string,
) =>
  !!guest.followUpOn &&
  guest.followUpOn <= today &&
  !["Appeared", "Passed"].includes(guest.stage);
export function officeHoursWallTime(instant: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const get = (key: string) => parts.find((part) => part.type === key)!.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}
/** Resolve studio wall time without depending on the browser's time zone. Repeated DST times use the earlier occurrence. */
export function officeHoursInstant(
  date: string,
  time: string,
  timeZone: string,
): string {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("Choose a valid date and time.");
  const wall = Date.parse(`${date}T${time}:00Z`);
  let guess = wall;
  for (let i = 0; i < 4; i++) {
    const actual = officeHoursWallTime(new Date(guess).toISOString(), timeZone);
    guess += wall - Date.parse(`${actual.date}T${actual.time}:00Z`);
  }
  // Include non-hour DST changes and choose the first matching instant during a repeated hour.
  const candidates = [
    guess - 7200000,
    guess - 3600000,
    guess - 1800000,
    guess,
    guess + 1800000,
    guess + 3600000,
    guess + 7200000,
  ];
  for (const candidate of candidates) {
    const actual = officeHoursWallTime(
      new Date(candidate).toISOString(),
      timeZone,
    );
    if (actual.date === date && actual.time === time)
      return new Date(candidate).toISOString();
  }
  throw new Error(
    "This time does not exist because the clocks change. Choose another time.",
  );
}
const guestKeys: (keyof OfficeHoursGuest)[] = [
  "id",
  "name",
  "organization",
  "email",
  "profileUrl",
  "topic",
  "stage",
  "ownerId",
  "invitedOn",
  "confirmedOn",
  "followUpOn",
  "notes",
  "boardOrder",
  "revision",
  "createdAt",
  "updatedAt",
];
const episodeKeys: (keyof OfficeHoursEpisode)[] = [
  "id",
  "title",
  "topic",
  "guestIds",
  "hostId",
  "startsAt",
  "durationMinutes",
  "status",
  "streamUrl",
  "recordingUrl",
  "notes",
  "revision",
  "createdAt",
  "updatedAt",
];
/** Keep the internal editorial surface available without allowing unknown record extensions through the public DTO. */
export function projectOfficeHours(
  value: StudioState["officeHours"],
): OfficeHours {
  return {
    guests: (value?.guests ?? []).map(
      (row) =>
        Object.fromEntries(
          guestKeys.map((key) => [key, row[key]]),
        ) as unknown as OfficeHoursGuest,
    ),
    episodes: (value?.episodes ?? []).map(
      (row) =>
        Object.fromEntries(
          episodeKeys.map((key) => [key, row[key]]),
        ) as unknown as OfficeHoursEpisode,
    ),
  };
}
