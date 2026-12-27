import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetPreferenceStoreForTests } from "../../../preferences/store";
import { ARRIVAL_DISMISS_WAIT_MS } from "../../notifications/notificationClickTarget";
import {
  forgetAnswerPane,
  getAnswerPaneState,
  setAnswerPaneOpen,
} from "../../terminal/answerPaneState";
import {
  dispatchTerminalFocus,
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

const idleWith = (project: string, ...ids: string[]): ProjectTile => ({
  ...idle(project),
  dots: ids.map((sessionId) => ({ sessionId, state: "idle" })),
});
const paneOpen = (id: string) => getAnswerPaneState(id).open;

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
    for (const id of ["t1", "t2", "t3", "n1"]) forgetAnswerPane(id);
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

  it("opens the waiting session's pane before navigating", () => {
    const navigate = vi.fn(() => expect(paneOpen("t2")).toBe(true));
    writeTerminalFocus("tailspin", "t1");
    openProjectTile(waiting("tailspin", "t2"), navigate, { openPane: true });
    expect(navigate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(paneOpen("t1")).toBe(false);
  });

  it("opens the last focused session's pane when nobody waits", () => {
    const navigate = vi.fn(() => expect(paneOpen("t2")).toBe(true));
    writeTerminalFocus("tailspin", "t2");
    openProjectTile(idleWith("tailspin", "t1", "t2"), navigate, { openPane: true });
    expect(navigate).toHaveBeenCalledTimes(1);
    // The session is known, so a later focus event is not waited for.
    dispatchTerminalFocus("tailspin", "t1");
    expect(paneOpen("t1")).toBe(false);
  });

  it("opens the adopted session's pane when the stored focus is missing or closed", () => {
    for (const stored of [null, "t3"]) {
      writeTerminalFocus("tailspin", stored);
      // Broadcast from inside the navigation: the tap already listens by then.
      const navigate = vi.fn(() => {
        expect(paneOpen("t1")).toBe(false);
        dispatchTerminalFocus("northwind", "n1");
        dispatchTerminalFocus("tailspin", "t1");
      });
      openProjectTile(idleWith("tailspin", "t1", "t2"), navigate, { openPane: true });
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(paneOpen("t1")).toBe(true);
      expect(paneOpen("n1")).toBe(false);
      expect(paneOpen("t3")).toBe(false);
      // Only the first event counts.
      dispatchTerminalFocus("tailspin", "t2");
      expect(paneOpen("t2")).toBe(false);
      forgetAnswerPane("t1");
    }
  });

  it("a second tap or the time limit ends the wait for a focus event", () => {
    const tapUnfocused = () =>
      openProjectTile(idleWith("tailspin", "t1"), vi.fn(), { openPane: true });
    const secondTaps = [
      () => openProjectTile(waiting("northwind", "n1"), vi.fn(), { openPane: true }),
      () => openProjectTile(idleWith("northwind", "n1"), vi.fn(), { openPane: true }),
      () => openProjectTile(idleWith("northwind", "n1"), vi.fn()),
    ];
    for (const secondTap of secondTaps) {
      tapUnfocused();
      secondTap();
      dispatchTerminalFocus("tailspin", "t1");
      expect(paneOpen("t1")).toBe(false);
    }

    tapUnfocused();
    vi.advanceTimersByTime(ARRIVAL_DISMISS_WAIT_MS);
    dispatchTerminalFocus("tailspin", "t1");
    expect(paneOpen("t1")).toBe(false);

    tapUnfocused();
    vi.advanceTimersByTime(ARRIVAL_DISMISS_WAIT_MS - 1);
    dispatchTerminalFocus("tailspin", "t1");
    expect(paneOpen("t1")).toBe(true);
  });

  it("shows a pane hidden by choice and keeps the choice", () => {
    for (const id of ["t1", "t2", "n1"]) setAnswerPaneOpen(id, false, { byUser: true });
    const shownButHiddenByChoice = { open: true, hiddenByChoice: true };

    openProjectTile(waiting("tailspin", "t1"), vi.fn(), { openPane: true });
    expect(getAnswerPaneState("t1")).toEqual(shownButHiddenByChoice);

    writeTerminalFocus("tailspin", "t2");
    openProjectTile(idleWith("tailspin", "t1", "t2"), vi.fn(), { openPane: true });
    expect(getAnswerPaneState("t2")).toEqual(shownButHiddenByChoice);

    // Never focused: the pane opens on the session the surface adopts.
    openProjectTile(idleWith("northwind", "n1"), vi.fn(), { openPane: true });
    dispatchTerminalFocus("northwind", "n1");
    expect(getAnswerPaneState("n1")).toEqual(shownButHiddenByChoice);
  });

  it("touches no pane without openPane", () => {
    openProjectTile(waiting("tailspin", "t1"), vi.fn());
    vi.advanceTimersByTime(1_000);
    writeTerminalFocus("tailspin", "t2");
    openProjectTile(idleWith("tailspin", "t1", "t2"), vi.fn());
    openProjectTile(idleWith("northwind", "n1"), vi.fn(), { openPane: false });
    dispatchTerminalFocus("northwind", "n1");
    expect(["t1", "t2", "n1"].filter(paneOpen)).toEqual([]);

    // Nor does it close one that is open.
    setAnswerPaneOpen("t2", true);
    openProjectTile(idleWith("tailspin", "t1", "t2"), vi.fn());
    expect(paneOpen("t2")).toBe(true);
  });
});
