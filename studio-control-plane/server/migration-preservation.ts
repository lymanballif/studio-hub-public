/** Reject an upgrade that would silently remove or alter a previously recorded
 * value. Additive fields and monotonically increasing schema versions are safe.
 * The caller works on a clone, so a rejection never changes the input. */
export type MigrationEvidence = {
  kind: "linked-opportunity-category" | "legacy-company-email";
  ownerId: string;
  path: string;
  value: string;
};
export function assertMigrationPreservesInput(
  original: unknown,
  migrated: unknown,
): MigrationEvidence[] {
  const evidence: MigrationEvidence[] = [];
  const visit = (before: unknown, after: unknown, path: string): void => {
    if (before === undefined) return;
    if (
      path === "$.schemaVersion" &&
      typeof before === "number" &&
      typeof after === "number" &&
      after >= before
    )
      return;
    if (Array.isArray(before)) {
      // Stranded contractor timers move to quarantined pending captures. The
      // original timer must be preserved in full, including a corrupt raw clock.
      if (
        path === "$.timers" &&
        Array.isArray(after) &&
        after.length < before.length
      ) {
        const pending =
          (
            migrated as {
              pendingTimeIntervals?: Array<{ timer?: { id?: unknown } }>;
            }
          ).pendingTimeIntervals ?? [];
        for (let i = 0; i < before.length; i++) {
          const timer = before[i] as { id?: unknown };
          const retained =
            after.find((row: { id?: unknown }) => row.id === timer?.id) ??
            pending.find((row) => row.timer?.id === timer?.id)?.timer;
          if (!retained)
            throw new Error(
              `Migration would remove recorded data at ${path}[${i}]`,
            );
          visit(timer, retained, `${path}[${i}]`);
        }
        return;
      }
      if (!Array.isArray(after) || after.length < before.length)
        throw new Error(`Migration would remove recorded data at ${path}`);
      for (let i = 0; i < before.length; i++)
        visit(before[i], after[i], `${path}[${i}]`);
      return;
    }
    if (before && typeof before === "object") {
      if (!after || typeof after !== "object" || Array.isArray(after))
        throw new Error(`Migration would remove recorded data at ${path}`);
      const source = before as Record<string, unknown>,
        target = after as Record<string, unknown>;
      // The old proposal is retained in full when an obsolete proposal structure
      // is converted. The new representation is separately schema-validated.
      if (
        /^\$\.proposals\[\d+\]$/.test(path) &&
        !Array.isArray(source.options) &&
        target.legacyMigrationOriginal !== undefined
      ) {
        const archive = target.legacyMigrationOriginal as {
          version?: unknown;
          original?: unknown;
        };
        if (archive.version !== 1)
          throw new Error("Invalid legacy proposal migration archive");
        visit(
          before,
          archive.original,
          path + ".legacyMigrationOriginal.original",
        );
        return;
      }
      for (const key of Object.keys(source)) {
        if (!Object.hasOwn(target, key)) {
          if (
            /^\$\.timeEntries\[\d+\]$/.test(path) &&
            target.durationBasis === "corrected" &&
            target.originalInterval &&
            typeof target.originalInterval === "object"
          ) {
            const originalInterval = target.originalInterval as Record<
                string,
                unknown
              >,
              oldKey = (
                {
                  intervalStart: "start",
                  intervalEnd: "end",
                  intervalTimezone: "timezone",
                } as Record<string, string>
              )[key];
            if (oldKey && Object.is(source[key], originalInterval[oldKey]))
              continue;
          }
          const opportunity = /^\$\.opportunities\[(\d+)\]$/.exec(path);
          if (
            opportunity &&
            key === "category" &&
            typeof source.category === "string" &&
            typeof source.organizationId === "string" &&
            source.organizationId &&
            typeof source.id === "string"
          ) {
            evidence.push({
              kind: "linked-opportunity-category",
              ownerId: source.id,
              path: path + ".category",
              value: source.category,
            });
            continue;
          }
          if (source[key] === undefined) continue;
          throw new Error(
            `Migration would remove recorded data at ${path}.${key}`,
          );
        }
        visit(source[key], target[key], `${path}.${key}`);
      }
      return;
    }
    if (!Object.is(before, after)) {
      const company =
        /^\$\.organizations\[(\d+)\]\.contacts\[\d+\]\.emails\[\d+\]$/.exec(
          path,
        );
      const owner =
        company &&
        (original as { organizations?: Array<{ id?: unknown }> })
          .organizations?.[Number(company[1])]?.id;
      if (
        company &&
        typeof owner === "string" &&
        typeof before === "string" &&
        typeof after === "string" &&
        before.toLowerCase() === after
      ) {
        evidence.push({
          kind: "legacy-company-email",
          ownerId: owner,
          path,
          value: before,
        });
        return;
      }
      throw new Error(`Migration would change recorded data at ${path}`);
    }
  };
  visit(original, migrated, "$");
  return evidence;
}
