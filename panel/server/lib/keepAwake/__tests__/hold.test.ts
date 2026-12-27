import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { createSleepHold } from "../hold";
import { CHECK_MS } from "../index";
import { helperStarter } from "./fakeHelper";

const HOUR = 60 * 60_000;

function setup() {
  const helpers = helperStarter();
  const log = vi.fn<(msg: string) => void>();
  const clock = { now: 1_000 };
  const startHelper = vi.fn(helpers.start);
  const hold = createSleepHold({ startHelper, now: () => clock.now, log });
  return { ...helpers, startHelper, log, clock, hold };
}

describe("sleep hold", () => {
  it("runs one helper however often it is asked for", () => {
    const h = setup();
    h.hold.acquire();
    h.hold.acquire(); // still starting
    h.started[0].held();
    h.hold.acquire();
    expect(h.started).toHaveLength(1);
  });

  it("stop closes the helper's standard input", () => {
    const h = setup();
    h.hold.acquire();
    h.started[0].held();
    h.hold.release();
    expect(h.started[0].closed).toBe(true);
    h.hold.release();
  });

  it("releases a helper that is still starting, and that is no failure", () => {
    const h = setup();
    h.hold.acquire();
    h.hold.release();
    expect(h.started[0].closed).toBe(true);
    h.started[0].die(1);
    expect(h.log).not.toHaveBeenCalled();
  });

  it("a released helper that ends late does not disturb the next one", () => {
    const h = setup();
    h.hold.acquire();
    h.hold.release();
    h.hold.acquire();
    h.started[0].die();
    h.hold.acquire();
    expect(h.started).toHaveLength(2);
    expect(h.running()).toEqual([h.started[1]]);
  });

  it("restarts a helper that died", () => {
    const h = setup();
    h.hold.acquire();
    h.started[0].held();
    h.started[0].die();
    h.hold.acquire();
    expect(h.started).toHaveLength(2);
    expect(h.log).not.toHaveBeenCalled();
  });

  it("a failed start logs once an hour and is tried again", () => {
    const h = setup();
    const fail = () => {
      h.hold.acquire();
      h.started.at(-1)!.die(1);
    };
    fail();
    h.clock.now += HOUR - 1;
    fail();
    expect(h.started).toHaveLength(2);
    expect(h.log).toHaveBeenCalledTimes(1);
    h.clock.now += 1;
    fail();
    expect(h.log).toHaveBeenCalledTimes(2);
  });

  it("replaces a helper that is stuck before it holds", () => {
    const h = setup();
    h.hold.acquire();
    h.clock.now += 5_000;
    h.hold.acquire(); // a slow start is not a stuck one
    expect(h.started).toHaveLength(1);
    h.clock.now += CHECK_MS - 5_000;
    h.hold.acquire();
    expect(h.started).toHaveLength(2);
    expect(h.started[0].killed).toBe(true);
    expect(h.running()).toEqual([h.started[1]]);
    expect(h.log).toHaveBeenCalledTimes(1);

    h.started[0].die(null);
    h.hold.acquire();
    expect(h.started).toHaveLength(2);

    h.clock.now += CHECK_MS;
    h.hold.acquire();
    expect(h.running()).toEqual([h.started[2]]);
    expect(h.log).toHaveBeenCalledTimes(1);
  });

  it("keeps a helper that holds, however long", () => {
    const h = setup();
    h.hold.acquire();
    h.started[0].held();
    h.clock.now += HOUR;
    h.hold.acquire();
    expect(h.started).toHaveLength(1);
    h.hold.release();
    expect(h.started[0].killed).toBe(false);
  });

  it("a stuck helper does not survive a release", () => {
    const h = setup();
    h.hold.acquire();
    h.clock.now += CHECK_MS;
    h.hold.release();
    expect(h.started[0].killed).toBe(true);
  });

  it("survives a starter that throws", () => {
    const h = setup();
    h.startHelper.mockImplementationOnce(() => {
      throw new Error("no process");
    });
    h.hold.acquire();
    expect(h.log).toHaveBeenCalledTimes(1);
    h.hold.acquire();
    expect(h.started).toHaveLength(1);
  });

  it("survives a program that does not exist", async () => {
    const log = vi.fn<(msg: string) => void>();
    const startHelper = vi.fn(() => spawn("/nonexistent/helper", [], { stdio: ["pipe", "pipe", "ignore"] }));
    const hold = createSleepHold({ startHelper, now: () => 0, log });
    hold.acquire();
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
    hold.acquire();
    expect(startHelper).toHaveBeenCalledTimes(2);
    hold.release();
    // The second child's errors arrive after the release; an unhandled one fails the run.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("survives a broken pipe", () => {
    const h = setup();
    h.hold.acquire();
    h.hold.release();
    expect(() => h.started[0].stdin.emit("error", new Error("EPIPE"))).not.toThrow();
  });
});
