import type { Assignment, AssignmentStatus } from "./types.js";

export type KanbanStatus = AssignmentStatus | "Stuck" | "Abandoned";
export const kanbanStatuses: KanbanStatus[] = [
  "To do",
  "In progress",
  "Stuck",
  "In review",
  "Done",
  "Abandoned",
];
export const assignmentStatusLabel = (status: string) =>
  status === "In review" ? "For review" : status;
/** A blocker pauses work at its current lifecycle stage, including a pending review. */
export function kanbanColumn(
  task: Pick<Assignment, "status" | "blocker" | "abandoned">,
): KanbanStatus {
  if (task.abandoned) return "Abandoned";
  return task.status !== "Done" && task.blocker.trim() ? "Stuck" : task.status;
}
export function assignmentMoveStatus(
  task: Pick<Assignment, "status">,
  column: KanbanStatus,
): AssignmentStatus {
  if (column === "Abandoned") return task.status;
  return column === "Stuck"
    ? task.status === "Done"
      ? "In progress"
      : task.status
    : column;
}

type OrderedAssignment = Pick<Assignment, "id" | "boardOrder">;
const alphabet =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const BOARD_ORDER_MAX_LENGTH = 4096;
export const validBoardOrder = (value: string) =>
  value.length > 0 &&
  value.length <= BOARD_ORDER_MAX_LENGTH &&
  /^[0-9A-Za-z]+$/.test(value) &&
  !value.endsWith("0");
const identitySuffix = (id: string) =>
  `V${Array.from(id)
    .map((char) => char.codePointAt(0)!.toString(16).padStart(6, "0"))
    .join("")}V`;

/** Legacy records keep a stable ID-based order without an eager data rewrite.
 * Explicit keys sort with ordinary ASCII comparison, never locale collation. */
export function assignmentOrderKey(assignment: OrderedAssignment): string {
  return assignment.boardOrder ?? identitySuffix(assignment.id);
}
export function compareKanbanAssignments(
  a: OrderedAssignment,
  b: OrderedAssignment,
): number {
  const left = assignmentOrderKey(a),
    right = assignmentOrderKey(b);
  return left < right
    ? -1
    : left > right
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;
}
/** Sort a full board or any filtered column without mutating the supplied array. */
export function sortKanbanAssignments<T extends OrderedAssignment>(
  assignments: readonly T[],
): T[] {
  return [...assignments].sort(compareKanbanAssignments);
}

/** A fractional lexical key between two bounds. The identity suffix makes keys
 * distinct even when actors with different project visibility use the same gap.
 * No neighboring card needs to be renumbered, including inaccessible cards. */
export function boardOrderBetween(
  after: OrderedAssignment | null,
  before: OrderedAssignment | null,
  id: string,
): string {
  const lower = after ? assignmentOrderKey(after) : "",
    upper = before ? assignmentOrderKey(before) : null;
  if (
    (lower && !validBoardOrder(lower)) ||
    (upper !== null && !validBoardOrder(upper)) ||
    (upper !== null && lower >= upper)
  )
    throw new Error(
      "The board order is inconsistent. Refresh the board before moving this card.",
    );
  let prefix = "",
    index = 0,
    unbounded = upper === null;
  for (; ; index++) {
    const low = index < lower.length ? alphabet.indexOf(lower[index]!) : 0;
    const high = unbounded
      ? alphabet.length - 1
      : alphabet.indexOf(upper![index]!);
    if (high < 0)
      throw new Error(
        "The board order has no usable gap. Refresh before moving this card.",
      );
    if (high - low > 1) {
      const key =
        prefix + alphabet[Math.floor((low + high) / 2)]! + identitySuffix(id);
      if (
        !validBoardOrder(key) ||
        key <= lower ||
        (upper !== null && key >= upper)
      )
        throw new Error(
          "This board position is too dense. Choose a nearby position.",
        );
      return key;
    }
    prefix += alphabet[low];
    if (low < high) unbounded = true;
    if (prefix.length >= BOARD_ORDER_MAX_LENGTH)
      throw new Error(
        "This board position is too dense. Choose a nearby position.",
      );
  }
}
