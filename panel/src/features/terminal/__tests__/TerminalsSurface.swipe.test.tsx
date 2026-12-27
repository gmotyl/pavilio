import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";

// The activity channel dials a WebSocket at import time; a socket that never
// closes keeps its reconnect timer out of the timer table.
const sidebars = vi.hoisted(() => {
  class QuietSocket {
    static OPEN = 1;
    readyState = 0;
    onopen: unknown = null;
    onmessage: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;
  return { leftSidebar: false, rightSidebar: false };
});

import { TerminalsSurface } from "../TerminalsSurface";
import type { SessionSwipeInputs } from "../useSessionSwipe";
import { useSwipeTargetRef } from "../swipeTargets";
import type { TerminalHandle } from "../TerminalView";
import { readTerminalFocus, writeTerminalFocus, type SessionMeta } from "../useTerminalSessions";
import type { ActivityState } from "../useTerminalActivityChannel";
import {
  forgetAnswerPane,
  getAnswerPaneState,
  setAnswerPaneOpen,
  subscribeAnswerPane,
} from "../answerPaneState";
import { INERT_SPEECH } from "./speech.harness";
import { installMatchMedia } from "../../../test-utils";
import { MOBILE_QUERY } from "../../../lib/breakpoints";

vi.mock("../../shell/useSidebarState", () => ({
  useSidebarState: (key: "leftSidebar" | "rightSidebar") => ({ expanded: sidebars[key] }),
}));

const activity = new Map<string, ActivityState>();
vi.mock("../useTerminalActivityChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useTerminalActivityChannel")>()),
  getActivityState: (id: string) => activity.get(id) ?? "idle",
}));

// Every commit step records itself here, so one test can assert their order.
const steps: string[] = [];

vi.mock("../useTerminalSessions", async (importOriginal) => {
  const real = await importOriginal<typeof import("../useTerminalSessions")>();
  return {
    ...real,
    writeTerminalFocus: (project: string, id: string | null) => {
      steps.push(`write-focus:${id}`);
      real.writeTerminalFocus(project, id);
    },
  };
});

const dismissAttentionOnArrival = vi.fn();
vi.mock("../attentionArrival", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../attentionArrival")>()),
  dismissAttentionOnArrival: (id: string) => dismissAttentionOnArrival(id),
}));

const reconnectOnActivate = vi.fn();
vi.mock("../terminalInstances", () => ({
  sendDismiss: () => {},
  reconnectOnActivate: (id: string) => reconnectOnActivate(id),
  reconnectSession: () => {},
  reconnectAllDisconnected: () => 0,
}));
vi.mock("../TerminalToolbar", () => ({ TerminalToolbar: () => <div /> }));
vi.mock("../TerminalMobileRail", () => ({ TerminalMobileRail: () => <div /> }));
vi.mock("../TerminalSpine", () => ({ TerminalSpine: () => <div /> }));
vi.mock("../TerminalShortcutBar", () => ({ TerminalShortcutBar: () => <div /> }));
vi.mock("../TerminalSpineDrawer", () => ({ TerminalSpineDrawer: () => <div /> }));

// Each visible cell reports its terminal area and, nested in it, its answer
// pane body — the two elements the real TerminalView and AnswerPane report.
function Cell({ id }: { id: string }) {
  const area = useSwipeTargetRef(id, "area");
  const body = useSwipeTargetRef(id, "body");
  return (
    <div data-testid={`area-${id}`} ref={area}>
      <div data-testid={`body-${id}`} ref={body} />
    </div>
  );
}
vi.mock("../TerminalLayoutGrid", () => ({
  TerminalLayoutGrid: (props: { sessions: SessionMeta[]; minimisedIds?: string[] }) => (
    <div>
      {props.sessions
        .filter((s) => !(props.minimisedIds ?? []).includes(s.id))
        .map((s) => (
          <Cell key={s.id} id={s.id} />
        ))}
    </div>
  ),
}));

const session = (id: string, project: string): SessionMeta =>
  ({ id, project, name: id, createdAt: 0 }) as unknown as SessionMeta;
const A = session("a", "alpha");
const B = session("b", "beta");
const C = session("c", "gamma");
/** A project tab's own sessions, in session order. */
const T1 = session("t1", "tailspin");
const T2 = session("t2", "tailspin");
const T3 = session("t3", "tailspin");

const onFocus = vi.fn();
const onNavTo = vi.fn();
const handleFocus = vi.fn();

function Harness({
  swipe,
  focusedId = "a",
}: {
  swipe: SessionSwipeInputs;
  focusedId?: string;
}) {
  const { sessions, minimisedIds } = swipe;
  const handles = useRef(
    new Map<string, TerminalHandle>(
      sessions.map((s) => [s.id, { focus: handleFocus, send: () => true } as unknown as TerminalHandle]),
    ),
  );
  return (
    <TerminalsSurface
      currentProject={sessions[0].project}
      repos={[]}
      sessions={sessions}
      focusedId={focusedId}
      onFocus={onFocus}
      onDeleteSession={() => {}}
      onUpdateSession={() => {}}
      allSessions={[A, B, C, T1, T2, T3]}
      minimisedIds={[...minimisedIds]}
      maximized={false}
      onToggleMaximize={() => {}}
      drawerOpen={false}
      onSetDrawerOpen={() => {}}
      terminalHandlesRef={handles}
      onCreateTerminal={() => {}}
      onNavTo={onNavTo}
      speech={INERT_SPEECH}
      swipe={swipe}
    />
  );
}

const globalView = (over: Partial<SessionSwipeInputs> = {}): SessionSwipeInputs => ({
  order: "priority",
  sessions: [A, B, C],
  minimisedIds: [],
  ...over,
});
const projectTab = (over: Partial<SessionSwipeInputs> = {}): SessionSwipeInputs => ({
  order: "session",
  sessions: [T1, T2, T3],
  minimisedIds: [],
  ...over,
});

let now = 0;
/** A left swipe (to "next") on `el`, slow and long: past the distance threshold. */
function swipeLeft(el: Element) {
  fireEvent.touchStart(el, { touches: [{ clientX: 350, clientY: 200 }] });
  fireEvent.touchMove(el, { touches: [{ clientX: 300, clientY: 202 }] });
  fireEvent.touchMove(el, { touches: [{ clientX: 100, clientY: 205 }] });
  now += 1000;
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: 100, clientY: 205 }], touches: [] });
}

function setReducedMotion(reduce: boolean) {
  const mobile = window.matchMedia(MOBILE_QUERY).matches;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches:
        query === MOBILE_QUERY ? mobile : reduce && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });
}

describe("TerminalsSurface swipe", () => {
  let innerWidth: number;
  beforeEach(() => {
    installMatchMedia({ mobile: true });
    sidebars.leftSidebar = false;
    sidebars.rightSidebar = false;
    onFocus.mockReset();
    onNavTo.mockReset();
    handleFocus.mockReset();
    dismissAttentionOnArrival.mockReset();
    reconnectOnActivate.mockReset();
    steps.length = 0;
    localStorage.clear();
    activity.clear();
    for (const id of ["a", "b", "c", "t1", "t2", "t3"]) forgetAnswerPane(id);
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: innerWidth, configurable: true });
  });

  it("a committed swipe blurs the composer", () => {
    render(<Harness swipe={globalView()} />);
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.focus();
    expect(document.activeElement).toBe(composer);

    swipeLeft(screen.getByTestId("body-a"));

    expect(document.activeElement).not.toBe(composer);
    composer.remove();
  });

  it("a committed swipe focuses the swipe target on the global surface", () => {
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("area-a"));

    expect(onFocus).toHaveBeenLastCalledWith("b");
    expect(onNavTo).not.toHaveBeenCalled(); // already on /terminals
    // The landing does not raise the keyboard (Task 3 keeps the xterm unfocused).
    expect(handleFocus).not.toHaveBeenCalled();

    // A right swipe from the same cell wraps to the last session.
    fireEvent.touchStart(screen.getByTestId("body-a"), { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(screen.getByTestId("body-a"), { touches: [{ clientX: 150, clientY: 200 }] });
    fireEvent.touchMove(screen.getByTestId("body-a"), { touches: [{ clientX: 350, clientY: 200 }] });
    now += 1000;
    fireEvent.touchEnd(screen.getByTestId("body-a"), {
      changedTouches: [{ clientX: 350, clientY: 200 }],
      touches: [],
    });
    expect(onFocus).toHaveBeenLastCalledWith("c");
  });

  it("a swipe in the global view steps by priority", () => {
    // By priority: a, c, b. In session order the next one would be b.
    activity.set("a", "attention");
    activity.set("c", "attention");
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(onFocus).toHaveBeenLastCalledWith("c");
  });

  it("a project tab swipe steps through its own sessions in session order", () => {
    // Activity ranks nothing here, neither the project's own nor another's:
    // by priority the order would be t2, t1, t3.
    activity.set("t2", "attention");
    activity.set("b", "attention");
    const r = render(<Harness swipe={projectTab()} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));
    expect(onFocus).toHaveBeenLastCalledWith("t2");
    expect(dismissAttentionOnArrival).toHaveBeenLastCalledWith("t2");

    r.rerender(<Harness swipe={projectTab()} focusedId="t2" />);
    swipeLeft(screen.getByTestId("body-t2"));
    expect(onFocus).toHaveBeenLastCalledWith("t3");
    expect(onFocus).toHaveBeenCalledTimes(2);
  });

  it("a project tab swipe does not navigate", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(<Harness swipe={projectTab()} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));
    vi.runAllTimers();
    vi.useRealTimers();
    expect(onFocus).toHaveBeenCalledWith("t2");
    expect(onNavTo).not.toHaveBeenCalled();
  });

  it("a project tab swipe wraps and skips minimised sessions", () => {
    const r = render(<Harness swipe={projectTab()} focusedId="t3" />);
    swipeLeft(screen.getByTestId("body-t3"));
    expect(onFocus).toHaveBeenLastCalledWith("t1");

    r.rerender(<Harness swipe={projectTab({ minimisedIds: ["t2"] })} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));
    expect(onFocus).toHaveBeenLastCalledWith("t3");
  });

  it("a project with one shown session does not swipe", () => {
    render(<Harness swipe={projectTab({ minimisedIds: ["t2", "t3"] })} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));

    expect(onNavTo).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled();
    expect(dismissAttentionOnArrival).not.toHaveBeenCalled();
  });

  it("a project tab swipe leaves the global focus alone", () => {
    writeTerminalFocus("__all__", "c");
    steps.length = 0;
    render(<Harness swipe={projectTab()} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));

    expect(onFocus).toHaveBeenCalledWith("t2");
    expect(readTerminalFocus("__all__")).toBe("c");
    expect(steps).toEqual([]);
  });

  it("a committed swipe reconnects the target in both views", () => {
    const r = render(<Harness swipe={projectTab()} focusedId="t1" />);
    swipeLeft(screen.getByTestId("body-t1"));
    expect(reconnectOnActivate.mock.calls).toEqual([["t2"]]);
    r.unmount();

    reconnectOnActivate.mockReset();
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(reconnectOnActivate.mock.calls).toEqual([["b"]]);
  });

  it("a committed swipe opens the target's answer pane", () => {
    render(<Harness swipe={globalView()} />);
    expect(getAnswerPaneState("b").open).toBe(false);
    swipeLeft(screen.getByTestId("body-a"));
    expect(getAnswerPaneState("b").open).toBe(true);
  });

  it("a committed swipe opens a pane hidden by choice", () => {
    setAnswerPaneOpen("b", false, { byUser: true });
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(getAnswerPaneState("b")).toEqual({ open: true, hiddenByChoice: true });
  });

  it("a committed swipe counts as an arrival", () => {
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(dismissAttentionOnArrival).toHaveBeenCalledTimes(1);
    expect(dismissAttentionOnArrival).toHaveBeenCalledWith("b");
  });

  it("a committed swipe runs its steps in order", () => {
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.addEventListener("blur", () => steps.push("blur"));
    onFocus.mockImplementation((id: string) => steps.push(`focus:${id}`));
    dismissAttentionOnArrival.mockImplementation((id: string) => steps.push(`arrival:${id}`));

    // Under reduced motion, so the answer carousel (which opens the pane
    // already during the drag) stays out of the commit's own steps.
    setReducedMotion(true);
    for (const [swipe, from, to] of [
      [globalView(), "a", "b"],
      [projectTab(), "t1", "t2"],
    ] as const) {
      steps.length = 0;
      const off = subscribeAnswerPane(() => {
        const step = `pane-open:${to}`;
        if (getAnswerPaneState(to).open && !steps.includes(step)) steps.push(step);
      });
      const r = render(<Harness swipe={swipe} focusedId={from} />);
      composer.focus();
      swipeLeft(screen.getByTestId(`body-${from}`));
      expect(steps).toEqual(["blur", `focus:${to}`, `pane-open:${to}`, `arrival:${to}`]);
      r.unmount();
      off();
    }
    composer.remove();
  });

  it("a vanished target cancels the commit", () => {
    const r = render(<Harness swipe={projectTab()} focusedId="t1" />);
    const body = screen.getByTestId("body-t1");
    // The order [t1, t2, t3] is frozen at touchstart...
    fireEvent.touchStart(body, { touches: [{ clientX: 350, clientY: 200 }] });
    // ...then `t2` is closed elsewhere before the release.
    r.rerender(<Harness swipe={projectTab({ sessions: [T1, T3] })} focusedId="t1" />);
    fireEvent.touchMove(body, { touches: [{ clientX: 100, clientY: 205 }] });
    now += 1000;
    fireEvent.touchEnd(body, { changedTouches: [{ clientX: 100, clientY: 205 }], touches: [] });

    expect(onFocus).not.toHaveBeenCalled();
    expect(dismissAttentionOnArrival).not.toHaveBeenCalled();
    expect(getAnswerPaneState("t2").open).toBe(false);
  });

  it("desktop and open side panels attach no swipe", () => {
    // Desktop.
    installMatchMedia({ mobile: false });
    const r = render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    r.unmount();

    // Mobile, but the left or the right side panel is open.
    installMatchMedia({ mobile: true });
    for (const side of ["leftSidebar", "rightSidebar"] as const) {
      sidebars.leftSidebar = side === "leftSidebar";
      sidebars.rightSidebar = side === "rightSidebar";
      const m = render(<Harness swipe={globalView()} />);
      swipeLeft(screen.getByTestId("body-a"));
      m.unmount();
    }

    expect(onFocus).not.toHaveBeenCalled();
    expect(dismissAttentionOnArrival).not.toHaveBeenCalled();
  });
});
