import { latinLetters, type WorkCandidate } from "./work-references.js";
export function readableSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[øØ]/g, "o")
    .replace(/[æÆ]/g, "ae")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}
export function workFilename(
  row: WorkCandidate,
  {
    title = row.title,
    variant = "",
    revision = 1,
    extension,
  }: { title?: string; variant?: string; revision?: number; extension: string },
): string {
  if (!/^[PTDA]-[0-9]{4,}$/.test(row.reference))
    throw new Error("A permanent reference is required.");
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw new Error("Choose a positive filename revision.");
  const ext = extension.replace(/^\./, "").toLowerCase();
  if (!/^[a-z0-9]{1,12}$/.test(ext))
    throw new Error("Supply the actual file extension.");
  if (row.clientId && !row.clientCode)
    throw new Error("Add a client code before suggesting a filename.");
  const prefix = `${row.clientCode || "INT"}_${row.reference}_`,
    suffix = `_v${String(revision).padStart(2, "0")}.${ext}`;
  const limit = 120 - prefix.length - suffix.length;
  if (limit < 1)
    throw new Error("Reference and revision exceed the filename limit.");
  let slug =
    readableSlug([title, variant].filter(Boolean).join("-")) ||
    latinLetters(title).toLowerCase() ||
    "work";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(slug))
    slug = `work-${slug}`;
  return prefix + slug.slice(0, limit).replace(/-+$/, "") + suffix;
}
export const filenamePreferenceKey = (
  studioId: string,
  personId: string,
  entityId: string,
  familyId: string,
) =>
  `helm.filename.v1.${JSON.stringify([studioId, personId, entityId, familyId])}`;
