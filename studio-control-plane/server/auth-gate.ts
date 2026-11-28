import { AsyncLocalStorage } from "node:async_hooks";

export interface DatabaseGate {
  <T>(work: () => Promise<T> | T): Promise<T>;
  shared<T>(work: () => Promise<T> | T): Promise<T>;
}

/** Better Auth and domain writes share a SQLite connection. Never interleave an
 * async framework write transaction with another request's SQL. Writer-preferring
 * read/write gate allows concurrent shared reads while keeping writes strictly
 * exclusive. Nested calls within an exclusive context retain exclusivity. */
export function createDatabaseGate(): DatabaseGate {
  const context = new AsyncLocalStorage<"exclusive" | "shared">();
  let activeReaders = 0;
  let activeWriter = false;
  const writerQueue: (() => void)[] = [];
  const readerQueue: (() => void)[] = [];

  const drain = () => {
    if (activeWriter) return;
    if (writerQueue.length > 0) {
      if (activeReaders === 0) {
        activeWriter = true;
        writerQueue.shift()!();
      }
      return;
    }
    while (readerQueue.length > 0) {
      activeReaders++;
      readerQueue.shift()!();
    }
  };

  async function exclusive<T>(work: () => Promise<T> | T): Promise<T> {
    if (context.getStore() === "exclusive") return work();
    if (activeWriter || activeReaders > 0 || writerQueue.length > 0) {
      await new Promise<void>((resolve) => writerQueue.push(resolve));
    } else {
      activeWriter = true;
    }
    try {
      return await context.run("exclusive", work);
    } finally {
      activeWriter = false;
      drain();
    }
  }

  async function shared<T>(work: () => Promise<T> | T): Promise<T> {
    const mode = context.getStore();
    if (mode === "exclusive" || mode === "shared") return work();
    if (activeWriter || writerQueue.length > 0) {
      await new Promise<void>((resolve) => readerQueue.push(resolve));
    } else {
      activeReaders++;
    }
    try {
      return await context.run("shared", work);
    } finally {
      activeReaders--;
      drain();
    }
  }

  return Object.assign(exclusive, { shared });
}
