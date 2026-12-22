import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, type ReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every draw that has started, for the test to finish when it chooses. */
const { draws } = vi.hoisted(() => ({
  draws: [] as { resolve: (icon: Buffer) => void; reject: (error: Error) => void }[],
}));
/** Every mark file opened for reading. */
const reads = vi.hoisted(() => [] as ReadStream[]);
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      const stream = actual.createReadStream(...args);
      reads.push(stream);
      return stream;
    },
  };
});
vi.mock("sharp", () => {
  const image = {
    resize: () => image,
    flatten: () => image,
    png: () => image,
    toBuffer: () => new Promise<Buffer>((resolve, reject) => draws.push({ resolve, reject })),
  };
  return { default: () => image };
});

import { MARK_MAX_BYTES } from "../../projects/markFile";
import { renderMarkIcon } from "../markIcon";

const ICON = Buffer.from("icon");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pavilio-mark-queue-test-"));
  writeFileSync(join(dir, "mark.png"), "not decoded here");
  draws.length = 0;
  reads.length = 0;
  // The time limit alone: the mark file is still read for real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Wait until `count` draws have started, then long enough for one too many to show up. */
async function drawsStarted(count: number) {
  for (let i = 0; i < 10_000 && draws.length < count; i++) await turn();
  for (let i = 0; i < 50; i++) await turn();
  expect(draws).toHaveLength(count);
}

const enqueue = (limitMs: number) => renderMarkIcon({ mark: "image:mark.png", color: "#0000ff" }, dir, limitMs);

describe("the draw queue", () => {
  it("starts a draw only when the one before it has ended", async () => {
    const first = enqueue(1000);
    const second = enqueue(1000);
    await drawsStarted(1);

    draws[0].resolve(ICON);
    expect(await first).toBe(ICON);
    await drawsStarted(2);
    draws[1].resolve(ICON);
    expect(await second).toBe(ICON);
  });

  it("keeps the queue waiting for a draw that outlived its limit", async () => {
    const slow = enqueue(30);
    await drawsStarted(1);
    vi.advanceTimersByTime(30);
    expect(await slow).toBeNull();

    const next = enqueue(1000);
    await drawsStarted(1);
    draws[0].resolve(ICON);
    await drawsStarted(2);
    draws[1].resolve(ICON);
    expect(await next).toBe(ICON);
  });

  it("reads a waiting file only at its turn, and never one whose limit has passed", async () => {
    const slow = enqueue(1000);
    const late = enqueue(30);
    const patient = enqueue(1000);
    await drawsStarted(1);
    expect(reads).toHaveLength(1);
    vi.advanceTimersByTime(30);
    expect(await late).toBeNull();

    draws[0].resolve(ICON);
    expect(await slow).toBe(ICON);
    await drawsStarted(2);
    draws[1].resolve(ICON);
    expect(await patient).toBe(ICON);
    await drawsStarted(2);
    expect(reads).toHaveLength(2);
  });

  it("goes on after a draw that failed", async () => {
    const broken = enqueue(1000);
    await drawsStarted(1);
    draws[0].reject(new Error("bad image"));
    expect(await broken).toBeNull();

    const next = enqueue(1000);
    await drawsStarted(2);
    draws[1].resolve(ICON);
    expect(await next).toBe(ICON);
  });

  it("stops reading an oversized file one byte past the limit", async () => {
    writeFileSync(join(dir, "mark.png"), Buffer.alloc(MARK_MAX_BYTES * 2));
    expect(await enqueue(1000)).toBeNull();
    expect(reads).toHaveLength(1);
    expect(reads[0].bytesRead).toBe(MARK_MAX_BYTES + 1);
  });

  it("never draws a file over the upload limit, and goes on", async () => {
    writeFileSync(join(dir, "mark.png"), Buffer.alloc(MARK_MAX_BYTES + 1));
    expect(await enqueue(1000)).toBeNull();
    expect(draws).toHaveLength(0);

    writeFileSync(join(dir, "mark.png"), Buffer.alloc(MARK_MAX_BYTES));
    const largest = enqueue(1000);
    await drawsStarted(1);
    draws[0].resolve(ICON);
    expect(await largest).toBe(ICON);
  });
});
