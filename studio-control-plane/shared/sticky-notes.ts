import type { Person } from "./types.js";

export const NOTE_COLORS = ["butter", "rose", "lime", "blue"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];
export type InkPoint = [number, number];
export type InkStroke = InkPoint[];
export interface StickyDraft {
  id: string;
  text: string;
  strokes: InkStroke[];
  color: NoteColor;
  x: number;
  y: number;
  rotation: number;
}
export interface StickyNote extends StickyDraft {
  createdAt: string;
}
export const canUseStickyNotes = (
  person: Person | null | undefined,
): person is Person =>
  !!person && person.active !== false && person.type === "Employee";
export const NOTE_TEXT_LIMIT = 240;
export const NOTE_POINT_LIMIT = 4000;
export const NOTE_STROKE_LIMIT = 64;
export const NOTE_DAILY_LIMIT = 10;
export const clampNotePosition = (value: number) =>
  Math.max(0, Math.min(1, value));
