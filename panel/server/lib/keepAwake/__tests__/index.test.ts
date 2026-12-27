import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundWork } from "../../../../shared/api/terminal";
import type { ProcessInfo } from "../../session-tree";
import type { ActivityEvent, ActivityState } from "../../terminalActivity";
import { CHECK_MS, startKeepAwake, type KeepAwakeDeps } from "../index";
import { helperStarter } from "./fakeHelper";

const SECRET = "deploy --key neutral-secret";
const report: BackgroundWork = { tasks: [{ type: "shell", command: SECRET }], wakeups: [] };
const processes: ProcessInfo[] = [
  { pid: 10, ppid: 1, name: "zsh", args: "-zsh" },
  { pid: 11, ppid: 10, name: "claude", args: "claude" },
  { pid: 12, ppid: 11, name: "zsh", args: `zsh -c eval '${SECRET}'` },
];

function setup(opts: { enabled?: boolean; supported?: boolean } = {}) {
  const helpers = helperStarter();
  const states = new Map<string, ActivityState>([["a", "idle"]]);
  const reports = new Map<string, BackgroundWork>();
  const listeners = new Set<(ev: ActivityEvent) => void>();
  const settings = { enabled: opts.enabled ?? true };
  const readProcesses = vi.fn(() => processes);
  const log = vi.fn<(msg: string) => void>();
  const deps: KeepAwakeDeps = {
    supported: opts.supported ?? true,
    getSettings: () => settings,
    getSnapshot: () => [...states].map(([sessionId, state]) => ({ sessionId, state, at: Date.now() })),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    listSessions: () => [...states.keys()].map((id) => ({ id, pid: 10 })),
    getReport: (id) => reports.get(id),
    readProcesses,
    startHelper: helpers.start,
    now: Date.now,
    log,
  };
  return {
    ...helpers,
    deps,
    states,
    reports,
    listeners,
    settings,
    readProcesses,
    log,
    emit: (state: ActivityState, sessionId = "a") => {
      states.set(sessionId, state);
      for (const fn of listeners) fn({ sessionId, state, at: Date.now() });
    },
  };
}

const pass = (ms: number) => vi.advanceTimersByTime(ms);

describe("keep awake service", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts one helper while work goes on and closes it when none is left", () => {
    const h = setup();
    const service = startKeepAwake(h.deps);
    expect(h.started).toHaveLength(0);
    h.emit("busy");
    pass(CHECK_MS);
    h.started[0].held();
    pass(2 * CHECK_MS);
    expect(h.started).toHaveLength(1);
    pass(1_000);
    h.emit("attention");
    pass(CHECK_MS); // the spell ended after the check before
    expect(h.running()).toHaveLength(1);
    pass(CHECK_MS);
    expect(h.running()).toHaveLength(0);
    service.stop();
  });

  it("sees a long busy spell that began and ended between two checks", () => {
    const h = setup();
    const service = startKeepAwake(h.deps);
    pass(5_000);
    h.emit("busy");
    pass(20_000);
    h.emit("attention");
    pass(35_000);
    expect(h.running()).toHaveLength(1);
    pass(CHECK_MS);
    expect(h.running()).toHaveLength(0);
    service.stop();
  });

  it("a later short spell does not hide a long one", () => {
    const h = setup();
    const service = startKeepAwake(h.deps);
    h.emit("busy");
    pass(20_000);
    h.emit("attention");
    pass(10_000);
    h.emit("busy");
    pass(3_000);
    h.emit("idle");
    pass(27_000);
    expect(h.running()).toHaveLength(1);
    service.stop();
  });

  it("a waiting terminal that repaints every minute does not hold off sleep", () => {
    const h = setup();
    h.states.set("a", "attention");
    const service = startKeepAwake(h.deps);
    // A burst just before each check: 2 s busy, then attention.
    pass(CHECK_MS - 3_000);
    for (let i = 0; i < 5; i++) {
      h.emit("busy");
      pass(2_000);
      h.emit("attention");
      pass(CHECK_MS - 2_000);
    }
    expect(h.started).toHaveLength(0);
    service.stop();
  });

  it("a repaint that settles well before the check does not hold off sleep", () => {
    const h = setup();
    h.states.set("a", "attention");
    const service = startKeepAwake(h.deps);
    pass(20_000);
    for (let i = 0; i < 3; i++) {
      h.emit("busy");
      pass(4_000); // 3 s of output and the second of silence that ends it
      h.emit("attention");
      pass(CHECK_MS - 4_000);
    }
    expect(h.started).toHaveLength(0);
    service.stop();
  });

  it("an ended spell counts from exactly 15 s", () => {
    for (const [length, helpers] of [[14_000, 0], [15_000, 1]]) {
      const h = setup();
      const service = startKeepAwake(h.deps);
      pass(10_000);
      h.emit("busy");
      pass(length);
      h.emit("attention");
      pass(CHECK_MS - 10_000 - length);
      expect(h.started).toHaveLength(helpers);
      service.stop();
    }
  });

  it("background work holds until its process is gone", () => {
    const h = setup();
    h.reports.set("a", report);
    const service = startKeepAwake(h.deps);
    expect(h.running()).toHaveLength(1);
    h.readProcesses.mockReturnValue(processes.slice(0, 2));
    pass(CHECK_MS);
    expect(h.running()).toHaveLength(0);
    service.stop();
  });

  it("a session that ended no longer holds off sleep", () => {
    const h = setup();
    const service = startKeepAwake(h.deps);
    h.emit("busy");
    pass(CHECK_MS);
    expect(h.running()).toHaveLength(1);
    h.states.delete("a");
    pass(CHECK_MS);
    expect(h.running()).toHaveLength(0);
    service.stop();
  });

  it("reads the process table only when a session has a report", () => {
    const h = setup();
    const service = startKeepAwake(h.deps);
    h.emit("busy");
    pass(2 * CHECK_MS);
    expect(h.readProcesses).not.toHaveBeenCalled();
    h.reports.set("a", report);
    h.states.set("b", "idle");
    h.reports.set("b", report);
    pass(CHECK_MS);
    expect(h.readProcesses).toHaveBeenCalledTimes(1);
    service.stop();
  });

  it("restarts a helper that died", () => {
    const h = setup();
    h.reports.set("a", report);
    const service = startKeepAwake(h.deps);
    h.started[0].held();
    h.started[0].die();
    expect(h.started).toHaveLength(1);
    pass(CHECK_MS);
    expect(h.started).toHaveLength(2);
    service.stop();
  });

  it("releases at once when switched off", () => {
    const h = setup();
    h.reports.set("a", report);
    const service = startKeepAwake(h.deps);
    h.settings.enabled = false;
    service.settingsChanged();
    expect(h.running()).toHaveLength(0);
    pass(3 * CHECK_MS);
    expect(h.started).toHaveLength(1);
    service.stop();
  });

  it("checks at once when switched on", () => {
    const h = setup({ enabled: false });
    h.reports.set("a", report);
    const service = startKeepAwake(h.deps);
    expect(h.started).toHaveLength(0);
    h.settings.enabled = true;
    service.settingsChanged();
    expect(h.running()).toHaveLength(1);
    service.stop();
  });

  it("holds at once when switched on while a session has long been busy", () => {
    const h = setup({ enabled: false });
    const service = startKeepAwake(h.deps);
    h.emit("busy");
    pass(10 * CHECK_MS);
    h.settings.enabled = true;
    service.settingsChanged();
    expect(h.running()).toHaveLength(1);
    service.stop();
  });

  it("work that ended while it was off does not count when switched on", () => {
    const h = setup({ enabled: false });
    const service = startKeepAwake(h.deps);
    h.emit("busy");
    pass(CHECK_MS);
    h.emit("attention");
    pass(CHECK_MS);
    h.settings.enabled = true;
    service.settingsChanged();
    expect(h.started).toHaveLength(0);
    service.stop();
  });

  it("does nothing when off or outside WSL", () => {
    for (const opts of [{ enabled: false }, { supported: false }]) {
      const h = setup(opts);
      h.reports.set("a", report);
      const service = startKeepAwake(h.deps);
      service.settingsChanged();
      expect(vi.getTimerCount()).toBe(0);
      pass(3 * CHECK_MS);
      expect(h.readProcesses).not.toHaveBeenCalled();
      expect(h.started).toHaveLength(0);
      service.stop();
    }
  });

  it("a failed start is tried at the next check and logs no command", () => {
    const h = setup();
    h.reports.set("a", report);
    const service = startKeepAwake(h.deps);
    h.started[0].die(1);
    pass(CHECK_MS);
    expect(h.started).toHaveLength(2);
    h.started[1].die(1);
    expect(h.log).toHaveBeenCalledTimes(1);
    expect(h.log.mock.calls.flat().join()).not.toContain("neutral-secret");
    service.stop();
  });

  it("stop releases the hold and ends everything for good", () => {
    const h = setup();
    h.reports.set("a", report);
    h.emit("busy");
    const service = startKeepAwake(h.deps);
    service.stop();
    expect(h.running()).toHaveLength(0);
    expect(h.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    service.settingsChanged();
    pass(3 * CHECK_MS);
    expect(h.started).toHaveLength(1);
  });
});
