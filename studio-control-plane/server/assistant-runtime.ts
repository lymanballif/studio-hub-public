import type { Response } from "express";
import {
  ASSISTANT_EVENT_BYTES,
  ASSISTANT_STREAM_BYTES,
  ASSISTANT_STREAM_TYPE,
  type AssistantStreamEvent,
} from "../shared/assistant-stream.js";
import { DomainError } from "./domain.js";

/** A misbehaving adapter that ignores AbortSignal cannot keep this request alive. */
export function abortable<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const stop = () => {
      signal.removeEventListener("abort", stop);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}
export function streamWriter(res: Response, requestId: string) {
  let sequence = 0,
    bytes = 0,
    terminal = false;
  return (
    event:
      | Omit<
          Extract<AssistantStreamEvent, { type: "accepted" }>,
          "requestId" | "sequence"
        >
      | Omit<
          Extract<AssistantStreamEvent, { type: "progress" }>,
          "requestId" | "sequence"
        >
      | Omit<
          Extract<AssistantStreamEvent, { type: "preview" }>,
          "requestId" | "sequence"
        >
      | Omit<
          Extract<AssistantStreamEvent, { type: "text" }>,
          "requestId" | "sequence"
        >
      | Omit<
          Extract<AssistantStreamEvent, { type: "error" }>,
          "requestId" | "sequence"
        >
      | Omit<
          Extract<AssistantStreamEvent, { type: "result" }>,
          "requestId" | "sequence"
        >,
  ) => {
    if (terminal || res.destroyed) return;
    const line = JSON.stringify({ ...event, requestId, sequence }) + "\n",
      size = Buffer.byteLength(line);
    const limit =
      event.type === "error"
        ? ASSISTANT_STREAM_BYTES
        : ASSISTANT_STREAM_BYTES - 2048;
    if (size > ASSISTANT_EVENT_BYTES || bytes + size > limit)
      throw new DomainError(
        502,
        "This answer is too large. Ask a narrower question.",
      );
    if (!res.headersSent) {
      res.setHeader("Content-Type", ASSISTANT_STREAM_TYPE + "; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();
    }
    sequence++;
    bytes += size;
    res.write(line);
    // Express compression already excludes this route; flush also supports compatible middleware.
    (res as Response & { flush?: () => void }).flush?.();
    if (event.type === "result" || event.type === "error") {
      terminal = true;
      res.end();
    }
  };
}
