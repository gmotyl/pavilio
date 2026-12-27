import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetForTests,
  BUSY_THRESHOLD_MS,
  dismiss,
  getSnapshot,
  getState,
  recordOutput,
  subscribe,
  type ActivityEvent,
  type ActivityState,
} from "../../terminalActivity";
import { PUSH_GRACE_MS, startPushScheduler, type PushSchedulerDeps } from "../pushScheduler";

type Options = Partial<Pick<PushSchedulerDeps, "isMobileAccessOn" | "send">>;

function start(opts: Options & { waiting?: string[] } = {}) {
  const listeners = new Set<(ev: ActivityEvent) => void>();
  // Mirrors terminalActivity: emit updates the record first; exit drops it silently.
  const records = new Map<string, ActivityEvent>();
  const createdAt = new Map<string, string>();
  const sent: string[] = [];
  const log = vi.fn<(msg: string) => void>();
  const record = (sessionId: string, state: ActivityState): ActivityEvent => {
    const at = Date.now();
    const ev = { sessionId, state, at, ...(state === "attention" ? { attentionSinceAt: at } : {}) };
    records.set(sessionId, ev);
    if (!createdAt.has(sessionId)) createdAt.set(sessionId, new Date(at).toISOString());
    return ev;
  };
  for (const id of opts.waiting ?? []) record(id, "attention");
  const scheduler = startPushScheduler({
    getSnapshot: () => [...records.values()].map((ev) => ({ ...ev, at: Date.now() })),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSession: (id) =>
      records.has(id)
        ? { id, name: `name-${id}`, project: "demo", createdAt: createdAt.get(id)! }
        : undefined,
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
    emit: (sessionId: string, state: ActivityState) => {
      const ev = record(sessionId, state);
      listeners.forEach((fn) => fn(ev));
    },
    exit: (sessionId: string) => {
      records.delete(sessionId);
      createdAt.delete(sessionId);
    },
    /** The id is live again, with no activity event yet. */
    reuse: (sessionId: string) => record(sessionId, "idle"),
  };
}

/** Session "a" on the real terminal activity, at the moment it starts to want you. */
async function startWaitingTerminal(opts: Options = {}) {
  const sentAt: number[] = [];
  const scheduler = startPushScheduler({
    getSnapshot,
    subscribe,
    getSession: (id) => ({ id, name: "shell", project: "demo", createdAt: "2026-01-02T03:04:05.000Z" }),
    isMobileAccessOn: opts.isMobileAccessOn ?? (async () => true),
    send: async () => {
      sentAt.push(Date.now() - began);
    },
    log: () => {},
  });
  for (let ms = 0; ms <= BUSY_THRESHOLD_MS; ms += 500) {
    recordOutput("a");
    await pass(500);
  }
  await pass(500);
  expect(getState("a")).toBe("attention");
  const began = Date.now();
  return { scheduler, sentAt };
}

/** A Mobile access check the test answers by hand, one call at a time. */
function manualCheck() {
  const answers: ((on: boolean) => void)[] = [];
  return { answers, check: () => new Promise<boolean>((resolve) => answers.push(resolve)) };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("push scheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    _resetForTests();
    vi.useRealTimers();
  });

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

    h.emit("a", "idle");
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

  it.each([
    ["you arrive", "idle", 29_999],
    ["the agent resumes", "busy", 27_999], // it has to hold for 2 s
  ] as const)("sends nothing when %s in time", async (_name, state, at) => {
    const h = start();
    h.emit("a", "attention");
    await pass(at);
    h.emit("a", state);
    await pass(29_999 - at);
    expect(vi.getTimerCount()).toBe(0);
    await pass(120_000);
    expect(h.sent).toEqual([]);
  });

  it("restarts the full grace on a new entry", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(20_000);
    h.emit("a", "busy");
    await pass(2_000);
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual([]);
    await pass(1);
    expect(h.sent).toEqual(["a"]);
  });

  it("restarts the grace on output before the wait has settled", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(4_000);
    h.emit("a", "busy");
    await pass(1_000);
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual([]);
    await pass(1);
    expect(h.sent).toEqual(["a"]);
  });

  it("a terminal that repaints every minute gets one push in ten minutes", async () => {
    const { sentAt } = await startWaitingTerminal();
    for (let i = 0; i < 10; i++) {
      await pass(60_300);
      recordOutput("a");
    }
    await pass(60_000);
    expect(sentAt).toEqual([30_000]);
  });

  it("a repaint before the grace ends does not move the push", async () => {
    const { sentAt } = await startWaitingTerminal();
    await pass(20_000);
    recordOutput("a");
    await pass(60_000);
    expect(sentAt).toEqual([30_000]);
  });

  it("a repaint at the moment of sending does not lose the push", async () => {
    const { answers, check } = manualCheck();
    const { sentAt } = await startWaitingTerminal({ isMobileAccessOn: check });
    await pass(29_500);
    recordOutput("a");
    await pass(500);
    expect(getState("a")).toBe("busy");
    expect(answers).toHaveLength(1);

    // Nor does one as the Mobile access answer arrives.
    await pass(3_000);
    recordOutput("a");
    answers[0](true);
    await pass(0);
    expect(getState("a")).toBe("busy");
    expect(sentAt).toEqual([33_000]);
  });

  it("sends nothing when you arrive after a repaint", async () => {
    const { sentAt } = await startWaitingTerminal();
    await pass(20_000);
    recordOutput("a");
    await pass(5_000);
    dismiss("a");
    await pass(120_000);
    expect(sentAt).toEqual([]);
  });

  it("real work after a push gives the next wait its own push", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(30_000);
    expect(h.sent).toEqual(["a"]);
    h.emit("a", "busy");
    await pass(2_000);
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual(["a"]);
    await pass(1);
    expect(h.sent).toEqual(["a", "a"]);
  });

  it("sends nothing for a session already waiting at start", async () => {
    const h = start({ waiting: ["a"] });
    await pass(60_000);
    h.emit("a", "busy");
    await pass(1_000);
    h.emit("a", "attention");
    await pass(60_000);
    expect(h.sent).toEqual([]);

    // Its next wait is a new one.
    h.emit("a", "idle");
    h.emit("a", "attention");
    await pass(30_000);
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
    await pass(60_000);
    h.emit("a", "busy");
    await pass(1_000);
    h.emit("a", "attention");
    await pass(60_000);
    expect(h.sent).toEqual([]);

    h.emit("a", "idle");
    h.emit("a", "attention");
    await pass(30_000);
    expect(h.sent).toEqual(["a"]);
  });

  it("sends nothing for a session that is gone", async () => {
    const check = vi.fn(async () => true);
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(10_000);
    h.exit("a");
    await pass(20_000);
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

  it.each([
    ["has printed nothing", "idle"],
    ["has just begun to print", "busy"],
  ] as const)("keeps an exited session's wait apart from a new one with its id that %s", async (_name, state) => {
    const h = start();
    h.emit("a", "attention");
    await pass(29_000);
    h.exit("a");
    h.reuse("a");
    if (state === "busy") h.emit("a", "busy");
    await pass(1_000);
    expect(h.sent).toEqual([]);

    h.emit("a", "busy");
    await pass(11_000);
    h.emit("a", "attention");
    await pass(29_999);
    expect(h.sent).toEqual([]);
    await pass(1);
    expect(h.sent).toEqual(["a"]);
  });

  it("sends nothing when an exited session's id is used again during the Mobile access check", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    h.exit("a");
    h.reuse("a");
    h.emit("a", "busy");
    answers[0](true);
    await pass(0);
    expect(h.sent).toEqual([]);
  });

  it("drops an exited session's timer when another session changes", async () => {
    const h = start();
    h.emit("a", "attention");
    await pass(5_000);
    h.exit("a");
    h.emit("b", "busy");
    await pass(2_000);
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
    h.emit("a", "idle");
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

  it("ignores a late Mobile access answer once the next wait has settled", async () => {
    const { answers, check } = manualCheck();
    const h = start({ isMobileAccessOn: check });
    h.emit("a", "attention");
    await pass(30_000);
    h.emit("a", "idle");
    h.emit("a", "attention");
    await pass(10_000);
    answers[0](true);
    await pass(19_999);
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
    await pass(5_000);
    h.emit("settling", "attention");
    expect(vi.getTimerCount()).toBe(2);
    h.scheduler.stop();
    expect(h.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    answers[0](true);
    await pass(120_000);
    expect(answers).toHaveLength(1);
    expect(h.sent).toEqual([]);
  });
});
