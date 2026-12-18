/**
 * Per-key serialisation inside one process: work queued under the same key runs
 * in arrival order, one at a time; other keys are not held back. A rejection
 * reaches its own caller only — the next queued work still runs. A key's entry
 * is dropped as soon as its chain is idle, so nothing accumulates.
 */
export interface KeyedSerial {
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** Keys with work queued or running (for tests). */
  size(): number;
}

export function createKeyedSerial(): KeyedSerial {
  const tails = new Map<string, Promise<void>>();
  return {
    run(key, work) {
      const run = (tails.get(key) ?? Promise.resolve()).then(work);
      const tail = run.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return run;
    },
    size: () => tails.size,
  };
}
