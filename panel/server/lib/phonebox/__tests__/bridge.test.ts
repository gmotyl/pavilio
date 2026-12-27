import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent, ActivityState } from "../../terminalActivity";
import { startPhoneBoxBridge, type PhoneBoxBridge, type PhoneBoxBridgeDeps } from "../bridge";
import type { Feed, FeedSession } from "../feed";
import { PhoneBoxError } from "../phoneboxClient";

const FEED = "/api/push/pavilio";
const NOTIFY = "/api/notify";
const CREATED = "2026-01-02T03:04:05.000Z";

interface Sent {
  at: number;
  host: string;
  path: string;
  body: unknown;
}

let bridge: PhoneBoxBridge | undefined;

function harness(opts: { enabled?: boolean; sessions?: string[]; waiting?: string[] } = {}) {
  const records = new Map<string, ActivityEvent>();
  const activity = new Set<(ev: ActivityEvent) => void>();
  const lists = new Set<() => void>();
  let settings = { enabled: opts.enabled ?? true, host: "192.0.2.1" };
  const t0 = Date.now();
  const sent: Sent[] = [];
  const sessions = new Map<string, FeedSession>(
    (opts.sessions ?? ["s1"]).map((id) => [id, { id, name: id, project: "alpha", createdAt: CREATED }]),
  );
  const record = (sessionId: string, state: ActivityState): ActivityEvent => {
    const ev = { sessionId, state, at: Date.now(), ...(state === "attention" ? { attentionSinceAt: Date.now() } : {}) };
    records.set(sessionId, ev);
    return ev;
  };
  for (const id of opts.waiting ?? []) record(id, "attention");
  const answer = vi.fn<() => Promise<void>>(async () => {});
  const deps = {
    getSnapshot: () => [...records.values()].map((ev) => ({ ...ev, at: Date.now() })),
    subscribe: (fn: (ev: ActivityEvent) => void) => {
      activity.add(fn);
      return () => activity.delete(fn);
    },
    listSessions: vi.fn(() => [...sessions.values()]),
    onSessionsChanged: (fn: () => void) => {
      lists.add(fn);
      return () => lists.delete(fn);
    },
    orderProjects: (names: string[]) => names,
    latestAnswer: vi.fn<(id: string) => string | undefined>(() => undefined),
    getSettings: () => settings,
    send: vi.fn((host: string, path: string, body: unknown) => {
      sent.push({ at: Date.now() - t0, host, path, body: structuredClone(body) });
      return answer();
    }),
    log: vi.fn<(msg: string) => void>(),
  } satisfies PhoneBoxBridgeDeps;
  return {
    deps,
    sessions,
    sent,
    answer,
    listeners: () => activity.size + lists.size,
    feeds: () => sent.filter((s) => s.path === FEED),
    banners: () => sent.filter((s) => s.path === NOTIFY).map((s) => s.body),
    states: () => (sent.filter((s) => s.path === FEED).at(-1)?.body as Feed).projects.flatMap((p) => p.sessions.map((s) => s.state)),
    emit(id: string, state: ActivityState) {
      const ev = record(id, state);
      for (const fn of activity) fn(ev);
    },
    listChanged() {
      for (const fn of lists) fn();
    },
    set(change: Partial<typeof settings>) {
      settings = { ...settings, ...change };
      bridge!.settingsChanged();
    },
    start: () => (bridge = startPhoneBoxBridge(deps)),
  };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const unreachable = () => Promise.reject(new PhoneBoxError("unreachable", "PhoneBox cannot be reached (ECONNREFUSED)"));

/** A send that ends when told to. */
function held() {
  let end!: { resolve: () => void; reject: (err: Error) => void };
  const promise = new Promise<void>((resolve, reject) => (end = { resolve, reject }));
  return { promise, ...end };
}

beforeEach(() => vi.useFakeTimers({ now: 1_800_000_000_000 }));
afterEach(() => {
  bridge?.stop();
  bridge = undefined;
  // Whatever a test did, a stopped bridge leaves nothing behind.
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe("PhoneBox bridge: feed", () => {
  it("sends the feed at start and when a state settles", async () => {
    const h = harness();
    h.start();
    await pass(0);
    expect(h.sent).toEqual([
      {
        at: 0,
        host: "192.0.2.1",
        path: FEED,
        body: {
          v: 1,
          sentAt: 1_800_000_000_000,
          projects: [{ name: "alpha", sessions: [{ name: "s1", state: "idle", since: Date.parse(CREATED) }] }],
        },
      },
    ]);
    h.emit("s1", "busy");
    await pass(2_010);
    expect(h.feeds()).toHaveLength(2);
    expect(h.states()).toEqual(["busy"]);
  });

  it("sends at most once a second and ends on the last state", async () => {
    const h = harness({ sessions: ["s1", "s2", "s3"], waiting: ["s1", "s2", "s3"] });
    h.start();
    await pass(0);
    h.emit("s1", "idle");
    await pass(300);
    h.emit("s2", "idle");
    await pass(300);
    h.emit("s3", "idle");
    await pass(399);
    expect(h.feeds()).toHaveLength(1);
    await pass(1);
    expect(h.feeds().map((s) => s.at)).toEqual([0, 1_000]);
    expect(h.states()).toEqual(["idle", "idle", "idle"]);
    await pass(5_000);
    expect(h.feeds()).toHaveLength(2);
  });

  it("sends nothing when the change was taken back within the second", async () => {
    const h = harness();
    h.start();
    await pass(0);
    h.sessions.get("s1")!.title = "other";
    h.listChanged();
    delete h.sessions.get("s1")!.title;
    h.listChanged();
    await pass(10_000);
    expect(h.feeds()).toHaveLength(1);
  });

  it("notices new, retitled and exited sessions", async () => {
    const h = harness();
    h.start();
    await pass(1_000);
    h.sessions.set("s2", { id: "s2", name: "s2", project: "beta", createdAt: CREATED });
    h.listChanged();
    await pass(1_000);
    h.sessions.get("s2")!.title = "Titled";
    h.listChanged();
    await pass(1_000);
    h.sessions.delete("s1");
    h.listChanged();
    await pass(1_000);
    expect(h.feeds().map((s) => (s.body as Feed).projects.map((p) => p.sessions[0].name))).toEqual([
      ["s1"],
      ["s1", "s2"],
      ["s1", "Titled"],
      ["Titled"],
    ]);
  });

  it("sends a heartbeat every 60 s", async () => {
    const h = harness();
    h.start();
    await pass(59_999);
    expect(h.feeds()).toHaveLength(1);
    await pass(60_001);
    expect(h.feeds().map((s) => [s.at, (s.body as Feed).sentAt - 1_800_000_000_000])).toEqual([
      [0, 0],
      [60_000, 60_000],
      [120_000, 120_000],
    ]);
  });

  it("never has two feeds on the way, and sends the last state after a slow one", async () => {
    const h = harness({ waiting: ["s1"] });
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    h.start();
    await pass(3_000);
    h.emit("s1", "idle");
    h.emit("s1", "busy");
    await pass(4_000);
    expect(h.feeds()).toHaveLength(1);
    slow.reject(new PhoneBoxError("unreachable", "PhoneBox did not answer in 10 s"));
    await pass(0);
    expect(h.feeds().map((s) => s.at)).toEqual([0, 7_000]);
    expect(h.states()).toEqual(["busy"]);
  });
});

describe("PhoneBox bridge: a change within the second of a feed on its way", () => {
  it.each([
    ["waits for the second when the send was quicker", 300, 1_000],
    ["waits for the send when it was slower", 3_000, 3_000],
  ])("%s", async (_, sendMs, secondFeedAt) => {
    const h = harness({ waiting: ["s1"] });
    h.answer.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, sendMs)));
    h.start();
    await pass(0);
    h.emit("s1", "idle");
    await pass(10_000);
    expect(h.feeds().map((s) => s.at)).toEqual([0, secondFeedAt]);
  });
});

describe("PhoneBox bridge: banner", () => {
  it("one banner per attention episode", async () => {
    const h = harness();
    h.sessions.get("s1")!.title = "Fix the parser";
    h.deps.latestAnswer.mockReturnValue("**Done.** All tests pass.");
    h.start();
    h.emit("s1", "attention");
    await pass(4_999);
    expect(h.banners()).toEqual([]);
    await pass(1);
    const banner = { title: "alpha", text: "Fix the parser\nDone. All tests pass.", level: "ok" };
    expect(h.banners()).toEqual([banner]);
    expect(h.deps.latestAnswer).toHaveBeenCalledWith("s1");
    await pass(600_000);
    expect(h.banners()).toHaveLength(1);

    h.emit("s1", "idle");
    h.emit("s1", "attention");
    await pass(5_000);
    expect(h.banners()).toEqual([banner, banner]);
  });

  it("a session that repaints every minute raises one banner and keeps its waiting time", async () => {
    const h = harness();
    h.start();
    const since = Date.now();
    h.emit("s1", "attention");
    await pass(5_000);
    for (let minute = 0; minute < 10; minute++) {
      await pass(59_000);
      h.emit("s1", "busy");
      await pass(1_000);
      h.emit("s1", "attention");
    }
    await pass(60_000);
    expect(h.banners()).toHaveLength(1);
    const tiles = h.feeds().filter((s) => s.at >= 5_000).map((s) => (s.body as Feed).projects[0].sessions);
    expect(tiles.length).toBeGreaterThan(10);
    for (const tile of tiles) expect(tile).toEqual([{ name: "s1", state: "attention", since }]);

    // Real work ends the wait: the tile is no longer green, and the next wait raises its own banner.
    h.emit("s1", "busy");
    await pass(3_000);
    expect(h.states()).toEqual(["busy"]);
    h.emit("s1", "attention");
    await pass(5_000);
    expect(h.banners()).toHaveLength(2);
  });

  it("names an untitled session in full, like every other notification", async () => {
    const h = harness();
    h.sessions.get("s1")!.name = "n".repeat(100);
    h.start();
    h.emit("s1", "attention");
    await pass(5_000);
    expect(h.banners()).toEqual([{ title: "alpha", text: "n".repeat(100), level: "ok" }]);
  });

  it("arriving within 5 s sends no banner", async () => {
    const h = harness();
    h.start();
    h.emit("s1", "attention");
    await pass(4_000);
    h.emit("s1", "idle");
    await pass(60_000);
    expect(h.banners()).toEqual([]);
    expect(h.feeds().every((s) => !JSON.stringify(s.body).includes("attention"))).toBe(true);
  });

  it("no banner for sessions already waiting at start or switch-on", async () => {
    const h = harness({ enabled: false, sessions: ["s1", "s2", "s3"], waiting: ["s1"] });
    h.start();
    h.emit("s2", "attention"); // settles while off
    await pass(10_000);
    h.emit("s3", "attention"); // still inside its 5 s at the switch-on
    await pass(3_000);
    h.set({ enabled: true });
    await pass(1_000);
    expect(h.states()).toEqual(["attention", "attention", "idle"]);
    await pass(60_000);
    expect(h.states()).toEqual(["attention", "attention", "attention"]);
    expect(h.banners()).toEqual([]);

    // The next wait of the same session is a new one.
    h.emit("s3", "busy");
    await pass(2_000);
    h.emit("s3", "attention");
    await pass(5_000);
    expect(h.banners()).toHaveLength(1);
  });

  it("no banner for sessions waiting when the panel starts with the bridge on", async () => {
    const h = harness({ waiting: ["s1"] });
    h.start();
    await pass(30_000);
    expect(h.states()).toEqual(["attention"]);
    expect(h.banners()).toEqual([]);
  });

  it("does not wait for a slow feed and is not retried", async () => {
    const h = harness();
    h.answer.mockReturnValueOnce(held().promise).mockImplementationOnce(unreachable);
    h.start();
    h.emit("s1", "attention");
    await pass(5_000);
    expect(h.banners()).toHaveLength(1);
    expect(h.feeds()).toHaveLength(1);
    await pass(300_000);
    expect(h.banners()).toHaveLength(1);
  });

  it("names the terminal when its answer cannot be read", async () => {
    const h = harness();
    h.deps.latestAnswer.mockImplementation(() => {
      throw new Error("no answer store");
    });
    h.start();
    h.emit("s1", "attention");
    await pass(5_000);
    expect(h.banners()).toEqual([{ title: "alpha", text: "s1", level: "ok" }]);
    expect(h.deps.log).toHaveBeenCalledWith("reading an answer failed: no answer store");
  });
});

describe("PhoneBox bridge: switch and failures", () => {
  it("sends nothing while off", async () => {
    const h = harness({ enabled: false });
    h.start();
    h.emit("s1", "attention");
    h.listChanged();
    await pass(200_000);
    expect(h.sent).toEqual([]);

    h.set({ enabled: true });
    await pass(1_000);
    expect(h.feeds()).toHaveLength(1);
    h.emit("s1", "idle"); // a change that waits for its turn
    h.emit("s1", "attention");
    h.set({ enabled: false });
    await pass(200_000);
    expect(h.sent).toHaveLength(1);
  });

  it("sends the feed again when the address changes", async () => {
    const h = harness();
    h.start();
    await pass(5_000);
    h.set({ host: "192.0.2.2" });
    await pass(0);
    expect(h.sent.map((s) => s.host)).toEqual(["192.0.2.1", "192.0.2.2"]);
  });

  it.each([
    ["address", { host: "192.0.2.2" }],
    ["key or certificate", {}], // stored elsewhere: the bridge only hears that something changed
  ])("a send from before a change of the %s leaves the status alone", async (_what, change) => {
    const h = harness();
    h.start();
    await pass(1_000);
    const banner = held();
    h.answer.mockImplementation(() => (h.sent.at(-1)!.path === NOTIFY ? banner.promise : Promise.resolve()));
    h.emit("s1", "attention");
    await pass(6_000);
    expect(h.banners()).toHaveLength(1);
    const before = h.feeds().length;
    h.set(change);
    await pass(1_000);
    expect(h.feeds()).toHaveLength(before + 1);
    const current = bridge!.status();
    expect(current.lastError).toBeNull();
    await pass(500);
    banner.reject(new PhoneBoxError("unreachable", "PhoneBox did not answer in 10 s"));
    await pass(0);
    expect(bridge!.status()).toEqual(current);
    expect(h.deps.log).toHaveBeenCalledWith("sending failed: PhoneBox did not answer in 10 s");
  });

  it("a late success from before a change does not hide a newer error", async () => {
    const h = harness();
    h.start();
    await pass(1_000);
    const banner = held();
    h.answer.mockImplementation(() => (h.sent.at(-1)!.path === NOTIFY ? banner.promise : unreachable()));
    h.emit("s1", "attention");
    await pass(6_000);
    h.set({ host: "192.0.2.2" });
    await pass(1_000);
    expect(h.sent.at(-1)!.host).toBe("192.0.2.2");
    const current = bridge!.status();
    expect(current.lastError?.code).toBe("unreachable");
    banner.resolve();
    await pass(0);
    expect(bridge!.status()).toEqual(current);
  });

  it("switching off clears the last error, also one still on its way", async () => {
    const h = harness();
    h.answer.mockImplementation(unreachable);
    h.start();
    await pass(1_000);
    expect(bridge!.status().lastError?.code).toBe("unreachable");
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    h.listChanged();
    await pass(0);
    h.set({ enabled: false });
    expect(bridge!.status().lastError).toBeNull();
    slow.reject(new PhoneBoxError("unreachable", "PhoneBox did not answer in 10 s"));
    await pass(0);
    expect(bridge!.status().lastError).toBeNull();
  });

  it("logs a repeated failure once a minute and recovers with the full state", async () => {
    const h = harness({ sessions: ["s1", "s2"] });
    h.answer.mockImplementation(unreachable);
    h.start();
    await pass(0);
    h.emit("s1", "attention");
    await pass(30_000); // a feed and a banner fail as well
    expect(h.sent).toHaveLength(3);
    expect(h.deps.log.mock.calls).toEqual([["sending failed: PhoneBox cannot be reached (ECONNREFUSED)"]]);
    expect(bridge!.status()).toEqual({
      lastSuccessAt: null,
      lastError: { code: "unreachable", message: "PhoneBox cannot be reached (ECONNREFUSED)" },
    });
    await pass(60_000);
    expect(h.deps.log).toHaveBeenCalledTimes(2);

    h.answer.mockImplementation(async () => {});
    const before = h.feeds().length;
    h.listChanged(); // nothing new, but PhoneBox does not have it yet
    await pass(0);
    expect(h.feeds()).toHaveLength(before + 1);
    expect(h.states()).toEqual(["attention", "idle"]);
    expect(bridge!.status()).toEqual({ lastSuccessAt: Date.now(), lastError: null });
  });

  it("keeps running when the sessions cannot be read", async () => {
    const h = harness();
    h.deps.listSessions.mockImplementation(() => {
      throw new Error("no session list");
    });
    h.start();
    h.emit("s1", "attention");
    await pass(6_000);
    expect(h.sent).toEqual([]);
    expect(h.deps.log.mock.calls).toEqual([
      ["reading the sessions failed: no session list"],
    ]);
    expect(bridge!.status().lastError).toEqual({ code: "internal", message: "no session list" });

    await pass(60_000); // a heartbeat finds nothing to send, and the next one still comes
    expect(h.sent).toEqual([]);
    h.deps.listSessions.mockImplementation(() => [...h.sessions.values()]);
    await pass(60_000);
    expect(h.states()).toEqual(["attention"]);
  });

  it("sends nothing after stop, also when a feed was on its way", async () => {
    const h = harness();
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    const b = h.start();
    await pass(0);
    h.emit("s1", "busy");
    h.listChanged();
    b.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(h.listeners()).toBe(0);
    slow.resolve();
    b.settingsChanged();
    await pass(200_000);
    expect(h.sent).toHaveLength(1);
  });

  it("drops a change that waits for a slow send when stopped", async () => {
    const h = harness();
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    const b = h.start();
    await pass(2_000); // only the send holds the next feed back now
    h.sessions.get("s1")!.title = "other";
    h.listChanged();
    b.stop();
    slow.resolve();
    await pass(200_000);
    expect(h.sent).toHaveLength(1);
  });
});

describe("PhoneBox bridge: test", () => {
  const TEST = { title: "Pavilio", text: "Test notification", level: "ok" };

  it("sends the feed and a banner while off, and nothing after that", async () => {
    const h = harness({ enabled: false });
    h.start();
    const done = bridge!.test();
    await pass(0);
    await done;
    expect(h.sent.map((s) => s.path)).toEqual([FEED, NOTIFY]);
    expect(h.states()).toEqual(["idle"]);
    expect(h.banners()).toEqual([TEST]);
    expect(bridge!.status()).toEqual({ lastSuccessAt: Date.now(), lastError: null });
    await pass(200_000);
    expect(h.sent).toHaveLength(2);
  });

  it("still runs when the bridge is switched off while it waits", async () => {
    const h = harness();
    h.start();
    await pass(100);
    const done = bridge!.test();
    h.set({ enabled: false });
    await pass(200_000);
    expect(h.sent.map((s) => [s.path, s.at])).toEqual([
      [FEED, 0],
      [FEED, 1_000],
      [NOTIFY, 1_000],
    ]);
    await done;
  });

  it("rejects with the reason and sends no banner when the feed fails", async () => {
    const h = harness({ enabled: false });
    h.answer.mockImplementation(() => Promise.reject(new PhoneBoxError("refused", "PhoneBox refused the key (403)")));
    h.start();
    const done = expect(bridge!.test()).rejects.toMatchObject({ code: "refused" });
    await pass(0);
    await done;
    expect(h.banners()).toEqual([]);
    expect(bridge!.status().lastError).toEqual({ code: "refused", message: "PhoneBox refused the key (403)" });
  });

  it("reports its own failure to the caller when the settings change meanwhile", async () => {
    const h = harness({ enabled: false });
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    h.start();
    const done = expect(bridge!.test()).rejects.toMatchObject({ code: "refused" });
    await pass(0);
    h.set({ host: "192.0.2.2" });
    slow.reject(new PhoneBoxError("refused", "PhoneBox refused the key (403)"));
    await done;
    expect(bridge!.status().lastError).toBeNull();
  });

  it.each([
    ["off", false],
    ["on", true],
  ])("rejects without a banner when the settings change during its feed (bridge %s)", async (_, enabled) => {
    const h = harness({ enabled });
    h.start();
    await pass(2_000);
    const before = h.sent.length;
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    const done = expect(bridge!.test()).rejects.toThrow("The settings changed during the test. Try again.");
    await pass(0);
    expect(h.sent).toHaveLength(before + 1);
    h.set({ host: "192.0.2.2" });
    slow.resolve();
    await done;
    await pass(2_000);
    expect(h.banners()).toEqual([]);
    expect(bridge!.status().lastError).toBeNull();
    // The next one uses the new address for both.
    const again = bridge!.test();
    await pass(1_000);
    await again;
    expect(h.sent.slice(-2).map((s) => [s.path, s.host])).toEqual([
      [FEED, "192.0.2.2"],
      [NOTIFY, "192.0.2.2"],
    ]);
  });

  it("passes when the settings change before its feed is sent", async () => {
    const h = harness({ enabled: false });
    h.start();
    h.set({});
    const done = bridge!.test();
    h.set({ host: "192.0.2.2" });
    await pass(0);
    await done;
    expect(h.sent.map((s) => [s.path, s.host])).toEqual([
      [FEED, "192.0.2.2"],
      [NOTIFY, "192.0.2.2"],
    ]);
  });

  it("waits for a feed on its way, then sends its own", async () => {
    const h = harness();
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    h.start();
    await pass(2_000);
    const done = bridge!.test();
    await pass(1_000);
    expect(h.sent).toHaveLength(1);
    slow.resolve();
    await pass(0);
    await done;
    expect(h.sent.map((s) => [s.path, s.at])).toEqual([
      [FEED, 0],
      [FEED, 3_000],
      [NOTIFY, 3_000],
    ]);
  });

  it("still sends the banner when the sessions cannot be read", async () => {
    const h = harness({ enabled: false });
    h.deps.listSessions.mockImplementation(() => {
      throw new Error("no session list");
    });
    h.start();
    const done = bridge!.test();
    await pass(0);
    await done;
    expect(h.sent.map((s) => s.body)).toEqual([TEST]);
  });

  it("rejects when the panel stops", async () => {
    const h = harness();
    const slow = held();
    h.answer.mockReturnValueOnce(slow.promise);
    const b = h.start();
    const underway = expect(b.test()).rejects.toThrow("stopped"); // taken along by the first feed
    await pass(0);
    const waiting = expect(b.test()).rejects.toThrow("stopped");
    b.stop();
    slow.resolve();
    await underway;
    await waiting;
    await expect(b.test()).rejects.toThrow("stopped");
    expect(h.sent).toHaveLength(1);
  });
});
