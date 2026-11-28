import type { Change, Deliverable, Project, StudioEvent } from "./types.js";

type Failure = { ok: false; message: string; status?: number };
type ProjectEvent =
  | { type: "remove"; at: string }
  | { type: "restore" }
  | { type: "close" }
  | { type: "reopen" }
  | { type: "set-status"; status: Project["status"]; reason: string };
type ProjectNext = Pick<Project, "status"> & {
  removedAt?: string;
  statusBeforeRemoval?: Project["status"];
};

/** Cross-record readiness, ownership and authorization are checked by the caller. */
export function projectTransition(
  project: Pick<Project, "status" | "removedAt" | "statusBeforeRemoval">,
  event: ProjectEvent,
): { ok: true; next: ProjectNext } | Failure {
  if (event.type === "remove") {
    if (project.removedAt)
      return {
        ok: false,
        message: "This project is already removed",
        status: 409,
      };
    return {
      ok: true,
      next: {
        status: "Completed",
        removedAt: event.at,
        statusBeforeRemoval: project.status,
      },
    };
  }
  if (event.type === "restore") {
    if (!project.removedAt)
      return {
        ok: false,
        message: "This project has not been removed",
        status: 409,
      };
    return {
      ok: true,
      next: { status: project.statusBeforeRemoval ?? "On hold" },
    };
  }
  if (event.type === "close") {
    if (project.status === "Completed")
      return {
        ok: false,
        message: "This project is already completed.",
        status: 409,
      };
    return { ok: true, next: { status: "Completed" } };
  }
  if (event.type === "reopen") {
    if (project.removedAt)
      return {
        ok: false,
        message: "Restore this project before reopening it.",
        status: 409,
      };
    if (project.status !== "Completed")
      return {
        ok: false,
        message: "Only a completed project can be reopened.",
        status: 409,
      };
    return { ok: true, next: { status: "Active" } };
  }
  if (project.status === "Completed")
    return {
      ok: false,
      message:
        "Reopen a remaining obligation before restarting a closed project",
    };
  if (event.status !== project.status && !event.reason.trim())
    return { ok: false, message: "A pause or restart reason is required" };
  return { ok: true, next: { status: event.status } };
}

export function changeTransition(
  status: Change["status"],
  event: "approve",
): { ok: true; status: "Approved" } | Failure {
  if (event === "approve" && status === "Proposed")
    return { ok: true, status: "Approved" };
  return {
    ok: false,
    message: "This change has already been decided",
    status: 409,
  };
}

/** The caller enforces assignment and completion-evidence guards. */
export function deliverableTransition(
  _status: Deliverable["status"],
  event: "start" | "complete" | "reopen",
): Deliverable["status"] {
  return event === "complete" ? "Delivered" : "In progress";
}
export function eventTransition(
  _status: StudioEvent["status"],
  event: "cancel",
): StudioEvent["status"] {
  return event === "cancel" ? "Cancelled" : _status;
}
