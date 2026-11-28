import type { Express, Request } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { DomainError } from "./domain.js";
import type { AuthorizedStudioSnapshot } from "./studio-change.js";
import {
  canUseStickyNotes,
  NOTE_COLORS,
  NOTE_DAILY_LIMIT,
  NOTE_POINT_LIMIT,
  NOTE_STROKE_LIMIT,
  NOTE_TEXT_LIMIT,
  type StickyNote,
} from "../shared/sticky-notes.js";

type StoredStickyNote = StickyNote & { authorId: string; authorName?: string };

const coordinate = z.number().finite().min(0).max(1);
const draftSchema = z
  .object({
    id: z.uuid(),
    text: z.string().max(NOTE_TEXT_LIMIT),
    strokes: z
      .array(
        z
          .array(z.tuple([coordinate, coordinate]))
          .min(1)
          .max(600),
      )
      .max(NOTE_STROKE_LIMIT),
    color: z.enum(NOTE_COLORS),
    x: coordinate,
    y: coordinate,
    rotation: z.number().finite().min(-8).max(8),
  })
  .strict()
  .refine(
    (value) => value.text.trim().length > 0 || value.strokes.length > 0,
    "Write or draw something first.",
  )
  .refine(
    (value) =>
      value.strokes.reduce((count, stroke) => count + stroke.length, 0) <=
      NOTE_POINT_LIMIT,
    "This drawing is full.",
  );

// Independent deliveries: clearing one person's desk never changes another's.
export function mountStickyNotes(
  app: Express,
  {
    db,
    readAuthorizedSnapshot,
    now,
  }: {
    db: DatabaseSync;
    readAuthorizedSnapshot: (req: Request) => Promise<AuthorizedStudioSnapshot>;
    now: () => Date;
  },
) {
  db.exec(`CREATE TABLE IF NOT EXISTS sticky_notes (
    id TEXT PRIMARY KEY, author_id TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sticky_note_deliveries (
    note_id TEXT NOT NULL REFERENCES sticky_notes(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL, cleared_at TEXT, PRIMARY KEY(note_id, person_id)
  );
  CREATE INDEX IF NOT EXISTS sticky_notes_author ON sticky_notes(author_id, created_at);
  CREATE INDEX IF NOT EXISTS sticky_notes_inbox ON sticky_note_deliveries(person_id, cleared_at);`);

  async function authorize(req: Request) {
    const snapshot = await readAuthorizedSnapshot(req);
    if (!snapshot.actor)
      throw new DomainError(401, "Sign in to use team notes.");
    if (snapshot.agent || !canUseStickyNotes(snapshot.actor))
      throw new DomainError(403, "Team notes are for internal teammates.");
    return { ...snapshot, actor: snapshot.actor };
  }
  function postedToday(personId: string, timezone: string) {
    const instant = now();
    const calendar = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const today = calendar.format(instant);
    // Comparing local calendar dates handles midnight and daylight-saving changes
    // without treating "per day" as a rolling 24-hour lockout.
    const recent = db
      .prepare(
        "SELECT created_at FROM sticky_notes WHERE author_id=? AND created_at>=?",
      )
      .all(
        personId,
        new Date(instant.getTime() - 48 * 3_600_000).toISOString(),
      ) as { created_at: string }[];
    return recent.filter(
      (row) => calendar.format(new Date(row.created_at)) === today,
    ).length;
  }
  app.get("/api/sticky-notes", async (req, res) => {
    const { actor, state } = await authorize(req);
    const rows = db
      .prepare(`SELECT n.content FROM sticky_notes n JOIN sticky_note_deliveries d ON n.id=d.note_id
      WHERE d.person_id=? AND d.cleared_at IS NULL ORDER BY n.created_at, n.id`)
      .all(actor.id) as { content: string }[];
    res.json({
      notes: rows.map((row) => {
        const {
          authorId: _author,
          authorName: _name,
          ...note
        } = JSON.parse(row.content) as StoredStickyNote;
        return note;
      }),
      remainingToday: Math.max(
        0,
        NOTE_DAILY_LIMIT - postedToday(actor.id, state.studio.timezone),
      ),
    });
  });
  app.post("/api/sticky-notes", async (req, res) => {
    const { actor, state } = await authorize(req);
    const parsed = draftSchema.safeParse(req.body);
    if (!parsed.success)
      throw new DomainError(
        422,
        "Use a short note or drawing, a paper color, and a position on the screen.",
      );
    const draft = parsed.data;
    const existing = db
      .prepare("SELECT author_id, content FROM sticky_notes WHERE id=?")
      .get(draft.id) as { author_id: string; content: string } | undefined;
    if (existing) {
      const {
        authorId: _author,
        authorName: _name,
        createdAt: _time,
        ...original
      } = JSON.parse(existing.content) as StoredStickyNote;
      if (
        existing.author_id !== actor.id ||
        JSON.stringify(original) !== JSON.stringify(draft)
      )
        throw new DomainError(
          409,
          "This note has already been posted with different content.",
        );
      res.json({
        posted: true,
        remainingToday: Math.max(
          0,
          NOTE_DAILY_LIMIT - postedToday(actor.id, state.studio.timezone),
        ),
      });
      return;
    }
    const recipients = state.people.filter(
      (person) => canUseStickyNotes(person) && person.id !== actor.id,
    );
    if (!recipients.length)
      throw new DomainError(
        409,
        "There are no other active teammates to leave a note for yet.",
      );
    const used = postedToday(actor.id, state.studio.timezone);
    if (used >= NOTE_DAILY_LIMIT)
      throw new DomainError(429, "10 notes posted today. More tomorrow.");
    const createdAt = now().toISOString();
    const note: StoredStickyNote = { ...draft, authorId: actor.id, createdAt };
    db.exec("SAVEPOINT post_sticky_note");
    try {
      db.prepare(
        "INSERT INTO sticky_notes(id, author_id, content, created_at) VALUES (?, ?, ?, ?)",
      ).run(note.id, actor.id, JSON.stringify(note), createdAt);
      const deliver = db.prepare(
        "INSERT INTO sticky_note_deliveries(note_id, person_id) VALUES (?, ?)",
      );
      for (const person of recipients) deliver.run(note.id, person.id);
      db.exec("RELEASE post_sticky_note");
    } catch (error) {
      db.exec("ROLLBACK TO post_sticky_note; RELEASE post_sticky_note");
      throw error;
    }
    res
      .status(201)
      .json({
        posted: true,
        recipients: recipients.length,
        remainingToday: NOTE_DAILY_LIMIT - used - 1,
      });
  });
  app.post("/api/sticky-notes/:id/clear", async (req, res) => {
    const { actor } = await authorize(req);
    const id = String(req.params.id);
    const delivery = db
      .prepare(
        "SELECT cleared_at FROM sticky_note_deliveries WHERE note_id=? AND person_id=?",
      )
      .get(id, actor.id);
    if (!delivery) throw new DomainError(404, "This note is not on your desk.");
    db.prepare(
      "UPDATE sticky_note_deliveries SET cleared_at=COALESCE(cleared_at, ?) WHERE note_id=? AND person_id=?",
    ).run(now().toISOString(), id, actor.id);
    res.json({ cleared: true });
  });
}
