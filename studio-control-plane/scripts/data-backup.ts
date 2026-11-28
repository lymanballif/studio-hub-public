import { writeFile, readFile } from "node:fs/promises";
import {
  exportReferenceEvidence,
  reconcileReferenceRecovery,
} from "../server/backup.js";
import { createBackup, restoreBackup } from "../server/backup.js";
import { restorePreUpgradeBackup } from "../server/pre-upgrade-backup.js";

const [command, source, destination, operator] = process.argv.slice(2);
if (
  ![
    "backup",
    "restore",
    "restore-pre-upgrade",
    "references-export",
    "references-reconcile",
  ].includes(command ?? "") ||
  !source ||
  !destination
) {
  console.error(
    "Usage: node --import tsx scripts/data-backup.ts backup|restore|restore-pre-upgrade <source.sqlite> <new-destination.sqlite>; references-export <latest.sqlite> <new-evidence.json>; references-reconcile <restored.sqlite> <evidence.json> <operator>",
  );
  process.exitCode = 1;
} else {
  try {
    const result =
      command === "references-export"
        ? await writeFile(
            destination,
            JSON.stringify(exportReferenceEvidence(source), null, 2),
            { flag: "wx", mode: 0o600 },
          ).then(() => ({ exported: true }))
        : command === "references-reconcile"
          ? reconcileReferenceRecovery(
              source,
              JSON.parse(await readFile(destination, "utf8")),
              operator ?? "",
            )
          : command === "backup"
            ? await createBackup(source, destination)
            : command === "restore-pre-upgrade"
              ? restorePreUpgradeBackup(source, destination)
              : await restoreBackup(
                  source,
                  destination,
                  operator
                    ? {
                        latestEvidence: JSON.parse(
                          await readFile(operator, "utf8"),
                        ),
                      }
                    : undefined,
                );
    console.log(
      JSON.stringify({ operation: command, destination, ...result }, null, 2),
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Backup operation failed.",
    );
    process.exitCode = 1;
  }
}
