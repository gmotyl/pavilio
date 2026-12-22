import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUSH_GRACE_MS, startPushScheduler, type PushSchedulerDeps } from "../pushScheduler";

type State = "idle" | "busy" | "attention";

function start(opts: Partial<Pick<PushSchedulerDeps, "isMobileAccessOn" | "send">> = {}) {
  const listeners = new Set<(ev: { sessionId: string; state: string }) => void>();
  // Mirrors terminalActivity: emit updates the record first; exit drops it silently.
  const states = new Map<string, State>();
  const sent: string[] = [];
  const log = vi.fn<(msg: string) => void>();
  const scheduler = startPushScheduler({
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getState: (id) => states.get(id) ?? "idle",
    getSession: (id) => (states.has(id) ? { id, name: `name-${id}`, project: "demo" } : undefined),
    isMobileAccessOn: opts.isMobileAccessOn ?? (async () => true),
    send:
      opts.send ??
      (async (session) => {
        sent.push(session.id);
      }),
    log,
  });
  return {
    scheduler,
    sent,
    log,
    listeners,
    emit: (sessionId: string, state: State) => {
      states.set(sessionId, state);
      listeners.forEach((fn) => fn({ sessionId, state }));
    },
    exit: (sessionId: string) => states.delete(sessionId),
    /** The id is live again, with no activity event yet. */
    reuse: (sessionId: string) => states.set(sessionId, "idle"),
  };
}

/** A Mobile access check the test answers by hand, one call at a time. */
function manualCheck() {
  const answers: ((on: boolean) => void)[] = [];
  return { answers, check: () => new Promise<boolean>((resolve) => answers.push(resolve)) };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("push scheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends once after 30 s of attention", async () => {
    expect(PUSH_GRACE_MS).toBe(30_000);
    const h = start();
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual([]);
    await pass(1);
    expect(h.sent).toEqual(["a"]);

    // Still the same entry, even if attention is published again.
    h.emit("a", "attention");
    await pass(120_000);
    expect(h.sent).toEqual(["a"]);

    h.emit("a", "busy");
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual(["a"]);
    await pass(1);
    expect(h.sent).toEqual(["a", "a"]);
  });

  it("times each session on its own", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(10_000);
    h.emit("b", "attention");
    await pass(20_000);
    expect(h.sent).toEqual(["a"]);
    await pass(10_000);
    expect(h.sent).toEqual(["a", "b"]);
  });

  it.each(["idle", "busy"] as const)("sends nothing when you arrive in time (%s)", async (state) => {
    const h = start();
    h.emit("a", "attention");
    await pass(29_999);
    h.emit("a", state);
    expect(vi.getTimerCount()).toBe(0);
    await pass(120_000);
    expect(h.sent).toEqual([]);
  });

  it("restarts the full grace on a new entry", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(20_000);
    h.emit("a", "busy");
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual([]);
    await pass(1);
    expect(h.sent).toEqual(["a"]);
  });

  it("does not restart the grace on a repeated attention event", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(20_000);
    h.emit("a", "attention");
    await pass(10_000);
    expect(h.sent).toEqual(["a"]);
    await pass(120_000);
    expect(h.sent).toEqual(["a"]);
  });

  it.each([
    ["off", async () => false],
    ["unknown", () => Promise.reject(new Error("no answer"))],
    [
      "unknown, thrown synchronously",
      () => {
        throw new Error("no answer");
      },
    ],
  ])("sends nothing while Mobile access is off or unknown (%s)", async (_name, firstAnswer) => {
    const check = vi.fn<() => Promise<boolean>>(async () => true).mockImplementationOnce(firstAnswer);
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    expect(check).toHaveBeenCalledTimes(1);

    // Not later for the same entry either, although it is on by now.
    h.emit("a", "attention");
    await pass(120_000);
    expect(h.sent).toEqual([]);

    h.emit("a", "busy");
    h.emit("a", "attention");
    await pass(30_000);
    expect(h.sent).toEqual(["a"]);
  });

  it("sends nothing for a session that is gone", async () => {
    const check = vi.fn(async () => true);
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    h.exit("a");
    await pass(30_000);
    expect(check).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends nothing for a session that exits during the Mobile access check", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    h.exit("a");
    answers[0](true);
    await pass(0);
    expect(h.sent).toEqual([]);
  });

  it("does not hold an exited session's grace against a new session with its id", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(20_000);
    h.exit("a");
    h.reuse("a");
    await pass(10_000);
    expect(h.sent).toEqual([]);
    h.emit("a", "attention");
    await pass(30_000);
    expect(h.sent).toEqual(["a"]);
  });

  it("drops an exited session's timer on the next event of another", () => {
    const h = start();
    h.emit("a", "attention");
    h.exit("a");
    h.emit("b", "busy");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends nothing when attention ends during the Mobile access check", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    h.emit("a", "idle");
    answers[0](true);
    await pass(120_000);
    expect(h.sent).toEqual([]);
  });

  it("gives an entry made during the check its own full grace", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    h.emit("a", "busy");
    h.emit("a", "attention");
    answers[0](true);
    await pass(29_999);
    expect(h.sent).toEqual([]);
    expect(answers).toHaveLength(1);
    await pass(1);
    answers[1](true);
    await pass(0);
    expect(h.sent).toEqual(["a"]);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("odd session"))],
    [
      "throws",
      () => {
        throw new Error("odd session");
      },
    ],
  ])("logs a send that %s and keeps going", async (_name, failing) => {
    const send = vi.fn<PushSchedulerDeps["send"]>(async () => {}).mockImplementationOnce(failing);
    const h = start({ send });
    h.emit("a", "attention");
    await pass(30_000);
    expect(h.log).toHaveBeenCalledWith("push failed: odd session");
    h.emit("b", "attention");
    await pass(30_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends nothing after stop", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("checking", "attention");
    await pass(30_000);
    h.emit("waiting", "attention");
    h.scheduler.stop();
    expect(h.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    answers[0](true);
    await pass(120_000);
    expect(answers).toHaveLength(1);
    expect(h.sent).toEqual([]);
  });
});
