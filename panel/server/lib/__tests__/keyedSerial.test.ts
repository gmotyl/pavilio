import { describe, expect, it } from "vitest";
import { createKeyedSerial } from "../keyedSerial";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("createKeyedSerial", () => {
  it("runs work of one key in arrival order, never overlapping", async () => {
    const serial = createKeyedSerial();
    const gate = deferred();
    const log: string[] = [];
    const first = serial.run("k", async () => {
      log.push("first:start");
      await gate.promise;
      log.push("first:end");
      return 1;
    });
    const second = serial.run("k", async () => {
      log.push("second");
      return 2;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(log).toEqual(["first:start"]);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(log).toEqual(["first:start", "first:end", "second"]);
  });

  it("does not hold back other keys", async () => {
    const serial = createKeyedSerial();
    const gate = deferred();
    const held = serial.run("a", () => gate.promise);
    expect(await serial.run("b", async () => "b")).toBe("b");
    gate.resolve();
    await held;
  });

  it("passes a rejection to its caller, keeps going, and forgets an idle key", async () => {
    const serial = createKeyedSerial();
    const failed = serial.run("k", async () => {
      throw new Error("boom");
    });
    const next = serial.run("k", async () => "ok");
    await expect(failed).rejects.toThrow("boom");
    expect(await next).toBe("ok");
    await new Promise((r) => setTimeout(r, 0));
    expect(serial.size()).toBe(0);
  });
});
