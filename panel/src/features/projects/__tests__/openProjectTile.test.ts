import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetPreferenceStoreForTests } from "../../../preferences/store";
import {
  readTerminalFocus,
  TERMINAL_FOCUS_EVENT,
  type TerminalFocusEventDetail,
  writeTerminalFocus,
} from "../../terminal/useTerminalSessions";
import { _resetForTests } from "../../terminal/useTerminalActivityChannel";
import { openProjectTile } from "../openProjectTile";
import type { ProjectTile } from "../projectTileModel";
import { publish } from "./projectTile.fixtures";

const socket = vi.hoisted(() => ({ open: new Set<string>(), sent: [] as string[] }));
vi.mock("../../terminal/terminalInstances", () => ({
  sendDismiss: (id: string) => {
    if (!socket.open.has(id)) return false;
    socket.sent.push(id);
    return true;
  },
}));

const waiting = (project: string, sessionId: string): ProjectTile => ({
  project,
  dots: [{ sessionId, state: "attention" }],
  line: { kind: "waiting", sessionId, name: sessionId, since: 1, more: 0 },
});
const idle = (project: string): ProjectTile => ({ project, dots: [], line: { kind: "idle" } });

const broadcast: TerminalFocusEventDetail[] = [];
const onFocus = (e: Event) => broadcast.push((e as CustomEvent<TerminalFocusEventDetail>).detail);

describe("openProjectTile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetPreferenceStoreForTests();
    socket.open.clear();
    socket.sent.length = 0;
    broadcast.length = 0;
    window.addEventListener(TERMINAL_FOCUS_EVENT, onFocus);
  });
  afterEach(() => {
    window.removeEventListener(TERMINAL_FOCUS_EVENT, onFocus);
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    _resetForTests();
    __resetPreferenceStoreForTests();
  });

  it("opens the longest-waiting session and dismisses it once connected", () => {
    const focusAtNavigation: (string | null)[] = [];
    const navigate = vi.fn(() => void focusAtNavigation.push(readTerminalFocus("tail spin#1")));
    publish("t2", "attention", 1);

    openProjectTile(waiting("tail spin#1", "t2"), navigate);
    expect(navigate.mock.calls).toEqual([["/project/tail%20spin%231/iterm"]]);
    // Stored first: the surface reads it when the navigation mounts it.
    expect(focusAtNavigation).toEqual(["t2"]);
    vi.advanceTimersByTime(1_000);
    expect(broadcast).toEqual([{ project: "tail spin#1", sessionId: "t2" }]);
    expect(socket.sent).toEqual([]);

    socket.open.add("t2");
    vi.advanceTimersByTime(1_000);
    expect(socket.sent).toEqual(["t2"]);
  });

  it("a second tile tap cancels the first wait", () => {
    publish("t1", "attention", 1);
    publish("n1", "attention", 1);
    openProjectTile(waiting("tailspin", "t1"), vi.fn());
    openProjectTile(waiting("northwind", "n1"), vi.fn());
    socket.open.add("t1").add("n1");
    vi.advanceTimersByTime(1_000);
    expect(socket.sent).toEqual(["n1"]);
  });

  it("a tap on a tile where nobody waits cancels the wait too", () => {
    publish("t1", "attention", 1);
    openProjectTile(waiting("tailspin", "t1"), vi.fn());
    openProjectTile(idle("northwind"), vi.fn());
    socket.open.add("t1");
    vi.advanceTimersByTime(1_000);
    expect(socket.sent).toEqual([]);
  });

  it("leaves the stored focus alone when nobody waits", () => {
    writeTerminalFocus("tailspin", "t3");
    const navigate = vi.fn();
    openProjectTile(idle("tailspin"), navigate);
    openProjectTile(idle("northwind"), navigate);
    vi.advanceTimersByTime(1_000);
    expect(navigate.mock.calls).toEqual([["/project/tailspin/iterm"], ["/project/northwind/iterm"]]);
    expect(readTerminalFocus("tailspin")).toBe("t3");
    expect(readTerminalFocus("northwind")).toBeNull();
    expect(broadcast).toEqual([]);
  });
});
