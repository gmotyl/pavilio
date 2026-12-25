import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";

// The activity channel dials a WebSocket at import time; a socket that never
// closes keeps its reconnect timer out of the timer table.
vi.hoisted(() => {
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
});

import { TerminalsSurface } from "../TerminalsSurface";
import type { SessionSwipeInputs } from "../useSessionSwipe";
import { useSwipeTargetRef } from "../swipeTargets";
import type { TerminalHandle } from "../TerminalView";
import type { SessionMeta } from "../useTerminalSessions";
import {
  forgetAnswerPane,
  getAnswerPaneState,
  setAnswerPaneOpen,
  useAnswerPaneState,
} from "../answerPaneState";
import { INERT_SPEECH } from "./speech.harness";
import { installMatchMedia } from "../../../test-utils";
import { MOBILE_QUERY } from "../../../lib/breakpoints";

vi.mock("../../shell/useSidebarState", () => ({
  useSidebarState: () => ({ expanded: false }),
}));
vi.mock("../attentionArrival", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../attentionArrival")>()),
  dismissAttentionOnArrival: () => {},
}));
vi.mock("../terminalInstances", () => ({
  sendDismiss: () => {},
  reconnectOnActivate: () => {},
  reconnectSession: () => {},
  reconnectAllDisconnected: () => 0,
}));
vi.mock("../TerminalToolbar", () => ({ TerminalToolbar: () => <div /> }));
vi.mock("../TerminalMobileRail", () => ({ TerminalMobileRail: () => <div /> }));
vi.mock("../TerminalSpine", () => ({ TerminalSpine: () => <div /> }));
vi.mock("../TerminalShortcutBar", () => ({ TerminalShortcutBar: () => <div /> }));
vi.mock("../TerminalSpineDrawer", () => ({ TerminalSpineDrawer: () => <div /> }));

// A cell as the real TerminalView renders one: the terminal area holding the
// xterm and, when the pane is open, the answer pane (root + body) — reporting
// the same swipe slots the real components report.
function Cell({ id }: { id: string }) {
  const area = useSwipeTargetRef(id, "area");
  const { open } = useAnswerPaneState(id);
  return (
    <div data-testid={`area-${id}`} ref={area}>
      <div data-testid={`xterm-${id}`} className="xterm" />
      {open ? <Pane id={id} /> : null}
    </div>
  );
}
function Pane({ id }: { id: string }) {
  const pane = useSwipeTargetRef(id, "pane");
  const body = useSwipeTargetRef(id, "body");
  return (
    <div data-testid={`pane-${id}`} ref={pane}>
      <div data-testid={`body-${id}`} ref={body} />
    </div>
  );
}
// Mobile: every session is mounted, only the visible one (`a`) is shown.
vi.mock("../TerminalLayoutGrid", () => ({
  TerminalLayoutGrid: (props: { sessions: SessionMeta[]; focusedId: string | null }) => (
    <div>
      {props.sessions.map((s) => (
        <div
          key={s.id}
          data-testid={`cell-${s.id}`}
          style={{ visibility: s.id === props.focusedId ? "visible" : "hidden" }}
        >
          <Cell id={s.id} />
        </div>
      ))}
    </div>
  ),
}));

const session = (id: string, project: string): SessionMeta =>
  ({ id, project, name: id, createdAt: 0 }) as unknown as SessionMeta;
const A = session("a", "alpha");
const B = session("b", "beta");
const C = session("c", "gamma");

const onFocus = vi.fn();

function Harness({ order = "priority" }: { order?: SessionSwipeInputs["order"] }) {
  const handles = useRef(
    new Map<string, TerminalHandle>(
      [A, B, C].map((s) => [s.id, { focus: () => {}, send: () => true } as unknown as TerminalHandle]),
    ),
  );
  const swipe: SessionSwipeInputs = { order, sessions: [A, B, C], minimisedIds: [] };
  return (
    <TerminalsSurface
      currentProject="alpha"
      repos={[]}
      sessions={[A, B, C]}
      focusedId="a"
      onFocus={onFocus}
      onDeleteSession={() => {}}
      onUpdateSession={() => {}}
      allSessions={[A, B, C]}
      maximized={false}
      onToggleMaximize={() => {}}
      drawerOpen={false}
      onSetDrawerOpen={() => {}}
      terminalHandlesRef={handles}
      onCreateTerminal={() => {}}
      onNavTo={() => {}}
      speech={INERT_SPEECH}
      swipe={swipe}
    />
  );
}

let now = 0;
const start = (el: Element, x: number) =>
  fireEvent.touchStart(el, { touches: [{ clientX: x, clientY: 200 }] });
// Animation frames are queued and run by `flushFrames`, after React has
// committed whatever the drag rendered (the neighbour's pane mounting).
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
function flushFrames() {
  act(() => {
    for (const [id, cb] of frames) {
      frames.delete(id);
      cb(0);
    }
  });
}
const move = (el: Element, x: number) => {
  fireEvent.touchMove(el, { touches: [{ clientX: x, clientY: 201 }] });
  flushFrames();
};
const end = (el: Element, x: number) => {
  now += 1000; // slow: only the distance can commit
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: x, clientY: 201 }], touches: [] });
};

function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query === MOBILE_QUERY || (reduce && query.includes("prefers-reduced-motion")),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });
}

/** Every element carrying an inline transform. */
const transformed = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[style]")).filter(
    (el) => el.style.transform !== "",
  );

describe("TerminalsSurface answer carousel", () => {
  let innerWidth: number;
  beforeEach(() => {
    installMatchMedia({ mobile: true });
    onFocus.mockReset();
    localStorage.clear();
    for (const id of ["a", "b", "c"]) forgetAnswerPane(id);
    setAnswerPaneOpen("a", true);
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    frames.clear();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.set(++frameId, cb);
      return frameId;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: innerWidth, configurable: true });
  });

  it("locking a horizontal drag reveals the neighbour's answer pane", () => {
    render(<Harness />);
    expect(getAnswerPaneState("b").open).toBe(false);
    const area = screen.getByTestId("area-a");

    start(area, 350);
    move(area, 345); // under the lock: nothing happens yet
    expect(getAnswerPaneState("b").open).toBe(false);
    move(area, 300); // locked, toward "next"

    expect(getAnswerPaneState("b").open).toBe(true);
    // Not a user toggle: the pane is not marked as shown by choice.
    expect(getAnswerPaneState("b").hiddenByChoice).toBe(false);
    const pane = screen.getByTestId("pane-b");
    expect(pane.style.visibility).toBe("visible");
    // Its cell stays hidden: only the pane shows through.
    expect(screen.getByTestId("cell-b").style.visibility).toBe("hidden");
    // "next" comes in from the right, one width over.
    expect(pane.style.transform).toBe("translateX(calc(100% + -50px))");
    expect(screen.getByTestId("pane-a").style.transform).toBe("translateX(-50px)");
  });

  it("only answer panes are translated during a drag", () => {
    render(<Harness />);
    const area = screen.getByTestId("area-a");
    start(area, 350);
    move(area, 300);
    move(area, 250);

    const moved = transformed().map((el) => el.dataset.testid);
    expect(moved.sort()).toEqual(["pane-a", "pane-b"]);
    for (const id of ["a", "b", "c"]) {
      expect(screen.getByTestId(`xterm-${id}`).style.transform).toBe("");
      expect(screen.getByTestId(`area-${id}`).style.transform).toBe("");
    }
  });

  it("reversing the drag swaps the neighbour", () => {
    render(<Harness />);
    const area = screen.getByTestId("area-a");
    start(area, 200);
    move(area, 150); // toward "next": b
    expect(getAnswerPaneState("b").open).toBe(true);

    move(area, 260); // now toward "previous": c (wraps)
    expect(getAnswerPaneState("b").open).toBe(false);
    expect(getAnswerPaneState("c").open).toBe(true);
    expect(screen.getByTestId("pane-c").style.transform).toBe("translateX(calc(-100% + 60px))");
    expect(screen.getByTestId("pane-c").style.visibility).toBe("visible");
  });

  it("a cancelled drag restores the neighbour pane's open state", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(<Harness />);
    const area = screen.getByTestId("area-a");
    start(area, 350);
    move(area, 300);
    end(area, 300); // 50px of 400: short of the threshold

    // Both panes animate back first.
    const a = screen.getByTestId("pane-a");
    expect(a.style.transform).toBe("translateX(0px)");
    expect(a.classList).toContain("answer-carousel-return");
    expect(screen.getByTestId("pane-b").style.transform).toBe("translateX(100%)");

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(getAnswerPaneState("b").open).toBe(false);
    expect(screen.queryByTestId("pane-b")).toBeNull();
    expect(a.style.transform).toBe("");
    expect(a.classList).not.toContain("answer-carousel-return");
    // Focus is unchanged.
    expect(onFocus).not.toHaveBeenCalled();

    // A neighbour that was already open stays open.
    act(() => setAnswerPaneOpen("b", true));
    start(area, 350);
    move(area, 300);
    end(area, 300);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(getAnswerPaneState("b").open).toBe(true);
    expect(screen.getByTestId("pane-b").style.visibility).toBe("");
    expect(screen.getByTestId("pane-b").style.transform).toBe("");
  });

  it("a committed drag clears transforms and runs the commit", () => {
    render(<Harness />);
    const area = screen.getByTestId("area-a");
    start(area, 350);
    move(area, 300);
    move(area, 100);
    end(area, 100);

    expect(onFocus).toHaveBeenLastCalledWith("b");
    expect(getAnswerPaneState("b").open).toBe(true);
    expect(transformed()).toEqual([]);
    expect(screen.getByTestId("pane-b").style.visibility).toBe("");
  });

  it("the answer carousel follows the finger on a project tab", () => {
    const r = render(<Harness order="session" />);
    const area = screen.getByTestId("area-a");
    start(area, 350);
    move(area, 300);
    expect(screen.getByTestId("pane-a").style.transform).toBe("translateX(-50px)");
    expect(screen.getByTestId("pane-b").style.transform).toBe("translateX(calc(100% + -50px))");
    move(area, 100);
    end(area, 100);
    expect(onFocus).toHaveBeenLastCalledWith("b");
    expect(transformed()).toEqual([]);
    r.unmount();

    setReducedMotion(true);
    render(<Harness order="session" />);
    start(screen.getByTestId("area-a"), 350);
    move(screen.getByTestId("area-a"), 300);
    expect(transformed()).toEqual([]);
  });

  it("reduced motion applies no drag transform", () => {
    setReducedMotion(true);
    render(<Harness />);
    const area = screen.getByTestId("area-a");
    start(area, 350);
    move(area, 300);
    move(area, 100);

    expect(transformed()).toEqual([]);
    expect(getAnswerPaneState("b").open).toBe(false);

    end(area, 100);
    expect(onFocus).toHaveBeenLastCalledWith("b");
    expect(transformed()).toEqual([]);
  });
});
