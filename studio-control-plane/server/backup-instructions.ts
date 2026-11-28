import { resolve, basename, dirname, join } from "node:path";
const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\"'\"'") + "'";
export function backupInstructions(dbPath: string, stamp: string) {
  if (dbPath === ":memory:") return null;
  const path = resolve(dbPath),
    backup = join(
      dirname(path),
      "backups",
      `${basename(path)}-${stamp.replace(/[^0-9]/g, "")}.sqlite`,
    ),
    restored = join(dirname(path), `restored-${basename(path)}`);
  return {
    path,
    basename: basename(path),
    backupCommand: `node --import tsx scripts/data-backup.ts backup ${shellQuote(path)} ${shellQuote(backup)}`,
    restoreCommand: `node --import tsx scripts/data-backup.ts restore ${shellQuote(backup)} ${shellQuote(restored)}`,
  };
}
