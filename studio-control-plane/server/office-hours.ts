import type { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  canUseOfficeHours,
  emptyOfficeHours,
  sortOfficeHoursGuests,
} from "../shared/office-hours.js";
import {
  episodeTransition,
  guestTransition,
} from "../shared/editorial-state-machine.js";
import type { Person, StudioState } from "../shared/types.js";
import {
  officeHoursSchemas,
  validateOfficeHours,
} from "./office-hours-schemas.js";
import { friendlyMessage } from "./validation-messages.js";
type Fail = (message: string, status?: number) => never;
export function authorizeOfficeHoursReplay(
  state: StudioState,
  actor: Person,
  action: string,
  payload: Record<string, unknown>,
  fail: Fail,
) {
  if (!action.startsWith("office-hours.")) return false;
  if (!canUseOfficeHours(actor))
    fail("Office Hours is available to active internal teammates", 403);
  if (payload.id) {
    const rows = action.startsWith("office-hours.guest.")
      ? state.officeHours?.guests
      : state.officeHours?.episodes;
    if (!rows?.some((row) => row.id === payload.id))
      fail("Office Hours record not found", 404);
  }
  return true;
}
export function applyOfficeHoursAction(
  state: StudioState,
  actor: Person,
  action: string,
  raw: unknown,
  now: Date,
  fail: Fail,
) {
  if (
    !authorizeOfficeHoursReplay(
      state,
      actor,
      action,
      (raw ?? {}) as Record<string, unknown>,
      fail,
    )
  )
    return null;
  const at = now.toISOString(),
    hours = structuredClone(state.officeHours ?? emptyOfficeHours());
  const response = (id: string) => {
    validateOfficeHours(hours, state, fail);
    state.officeHours = hours;
    state.schemaVersion = Math.max(state.schemaVersion ?? 1, 11);
    return {
      result: { id },
      projectId: null,
      text: "Office Hours planning record saved",
      audience: "studio" as const,
    };
  };
  const assign = (id: string | null) => {
    if (
      id &&
      !state.people.some(
        (person) => person.id === id && canUseOfficeHours(person),
      )
    )
      fail("Choose an active internal teammate");
  };
  function parse<S extends z.ZodType>(schema: S): z.output<S> {
    const result = schema.safeParse(raw);
    if (!result.success) return fail(friendlyMessage(result.error.issues));
    return result.data;
  }
  const current = <T extends { id: string; revision: number }>(
    rows: T[],
    id?: string,
    expected?: number,
  ): T | undefined => {
    if (!id) {
      if (rows.length >= 5000) fail("Office Hours has reached 5,000 records");
      return;
    }
    const row =
      rows.find((row) => row.id === id) ??
      fail("Office Hours record not found", 404);
    if (row.revision !== expected)
      fail(
        "This record changed while you were editing. Your draft is retained; close and reopen to reconcile the latest version.",
        409,
      );
    return row;
  };
  if (action === "office-hours.guest.save") {
    const { id, expectedRecordRevision, ...fields } = parse(
      officeHoursSchemas[action],
    );
    const previous = current(hours.guests, id, expectedRecordRevision);
    if (previous?.ownerId !== fields.ownerId) assign(fields.ownerId);
    if (
      fields.email &&
      hours.guests.some(
        (guest) =>
          guest.id !== id && guest.email.toLowerCase() === fields.email,
      )
    )
      fail(
        "A guest with this email already exists. Open their card to update it.",
        409,
      );
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: state.studio.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    const transition = guestTransition(fields, today);
    if (!transition.ok) return fail(transition.message, transition.status);
    const guest = {
      ...fields,
      stage: transition.next,
      id: previous?.id ?? randomUUID(),
      boardOrder:
        previous?.boardOrder ??
        Math.max(0, ...hours.guests.map((guest) => guest.boardOrder)) + 1,
      revision: (previous?.revision ?? 0) + 1,
      createdAt: previous?.createdAt ?? at,
      updatedAt: at,
    };
    hours.guests = [...hours.guests.filter((row) => row.id !== id), guest];
    return response(guest.id);
  }
  if (action === "office-hours.episode.save") {
    const { id, expectedRecordRevision, ...fields } = parse(
      officeHoursSchemas[action],
    );
    const previous = current(hours.episodes, id, expectedRecordRevision);
    if (previous?.hostId !== fields.hostId) assign(fields.hostId);
    const transition = episodeTransition(fields, now);
    if (!transition.ok) return fail(transition.message, transition.status);
    const episode = {
      ...fields,
      status: transition.next,
      id: previous?.id ?? randomUUID(),
      revision: (previous?.revision ?? 0) + 1,
      createdAt: previous?.createdAt ?? at,
      updatedAt: at,
    };
    hours.episodes = [
      ...hours.episodes.filter((row) => row.id !== id),
      episode,
    ];
    return response(episode.id);
  }
  if (action === "office-hours.guest.reorder") {
    const p = parse(officeHoursSchemas[action]);
    const guest = current(hours.guests, p.id, p.expectedRecordRevision)!;
    const peers = sortOfficeHoursGuests(
      hours.guests.filter(
        (row) => row.id !== guest.id && row.stage === guest.stage,
      ),
    );
    const anchorId = p.beforeId ?? p.afterId;
    const anchorIndex = anchorId
      ? peers.findIndex((row) => row.id === anchorId)
      : peers.length;
    if (anchorIndex < 0)
      fail("The board anchor changed. Refresh before moving this card.", 409);
    const index = p.beforeId
      ? anchorIndex
      : p.afterId
        ? anchorIndex + 1
        : peers.length;
    peers.splice(index, 0, guest);
    peers.forEach((row, order) => {
      if (row.boardOrder !== order + 1 || row.id === guest.id) {
        row.boardOrder = order + 1;
        row.revision++;
        row.updatedAt = at;
      }
    });
    return response(guest.id);
  }
  return fail("Unknown Office Hours action", 400);
}
