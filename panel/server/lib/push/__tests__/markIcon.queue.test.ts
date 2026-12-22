import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Every draw that has started, for the test to finish when it chooses. */
const { draws } = vi.hoisted(() => ({
  draws: [] as { resolve: (icon: Buffer) => void; reject: (error: Error) => void }[],
}));
vi.mock("sharp", () => {
  const image = {
    resize: () => image,
    flatten: () => image,
    png: () => image,
    toBuffer: () => new Promise<Buffer>((resolve, reject) => draws.push({ resolve, reject })),
  };
  return { default: () => image };
});

import { renderMarkIcon } from "../markIcon";

const ICON = Buffer.from("icon");
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pavilio-mark-queue-test-"));
  writeFileSync(join(dir, "mark.png"), "not decoded here");
  draws.length = 0;
  // The time limit alone: the mark file is still read for real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Ask for an icon; resolves once it is in the queue, which is when its time limit starts. */
async function enqueue(limitMs: number): Promise<{ icon: Promise<Buffer | null> }> {
  const waiting = vi.getTimerCount();
  const icon = renderMarkIcon({ mark: "image:mark.png", color: "#0000ff" }, dir, limitMs);
  for (let i = 0; i < 10_000 && vi.getTimerCount() === waiting; i++) await turn();
  expect(vi.getTimerCount()).toBe(waiting + 1);
  // Whatever the queue lets start by now has started.
  await turn();
  return { icon };
}

describe("the draw queue", () => {
  it("starts a draw only when the one before it has ended", async () => {
    const first = await enqueue(1000);
    const second = await enqueue(1000);
    expect(draws).toHaveLength(1);

    draws[0].resolve(ICON);
    expect(await first.icon).toBe(ICON);
    await turn();
    expect(draws).toHaveLength(2);
    draws[1].resolve(ICON);
    expect(await second.icon).toBe(ICON);
  });

  it("keeps the queue waiting for a draw that outlived its limit", async () => {
    const slow = await enqueue(30);
    vi.advanceTimersByTime(30);
    expect(await slow.icon).toBeNull();

    const next = await enqueue(1000);
    expect(draws).toHaveLength(1);
    draws[0].resolve(ICON);
    await turn();
    expect(draws).toHaveLength(2);
    draws[1].resolve(ICON);
    expect(await next.icon).toBe(ICON);
  });

  it("never starts a draw whose limit passed while it waited", async () => {
    const slow = await enqueue(1000);
    const late = await enqueue(30);
    vi.advanceTimersByTime(30);
    expect(await late.icon).toBeNull();

    draws[0].resolve(ICON);
    expect(await slow.icon).toBe(ICON);
    await turn();
    expect(draws).toHaveLength(1);
  });

  it("goes on after a draw that failed", async () => {
    const broken = await enqueue(1000);
    draws[0].reject(new Error("bad image"));
    expect(await broken.icon).toBeNull();

    const next = await enqueue(1000);
    draws[1].resolve(ICON);
    expect(await next.icon).toBe(ICON);
  });
});
