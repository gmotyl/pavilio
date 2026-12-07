import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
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
import { readTerminalFocus, type SessionMeta } from "../useTerminalSessions";
import { forgetAnswerPane, getAnswerPaneState, subscribeAnswerPane } from "../answerPaneState";
import { INERT_SPEECH } from "./speech.harness";
import { installMatchMedia } from "../../../test-utils";
import { MOBILE_QUERY } from "../../../lib/breakpoints";

vi.mock("../../shell/useSidebarState", () => ({
  useSidebarState: (key: "leftSidebar" | "rightSidebar") => ({ expanded: sidebars[key] }),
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

const onFocus = vi.fn();
const onNavTo = vi.fn();
const handleFocus = vi.fn();

function Harness({
  sessions = [A, B, C],
  swipe,
}: {
  sessions?: SessionMeta[];
  swipe: SessionSwipeInputs;
}) {
  const handles = useRef(
    new Map<string, TerminalHandle>(
      sessions.map((s) => [s.id, { focus: handleFocus, send: () => true } as unknown as TerminalHandle]),
    ),
  );
  return (
    <TerminalsSurface
      currentProject="alpha"
      repos={[]}
      sessions={sessions}
      focusedId="a"
      onFocus={onFocus}
      onDeleteSession={() => {}}
      onUpdateSession={() => {}}
      allSessions={swipe.sessions}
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
  follow: true,
  sessions: [A, B, C],
  minimisedIds: [],
  ...over,
});
const projectTab = (over: Partial<SessionSwipeInputs> = {}): SessionSwipeInputs => ({
  follow: false,
  sessions: [A, B, C],
  minimisedIds: [],
  ...over,
});

let now = 0;
/** A left swipe (to "next") on `el`, slow and long: commits in both modes. */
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
    for (const id of ["a", "b", "c"]) forgetAnswerPane(id);
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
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
    expect(readTerminalFocus("__all__")).toBe("b");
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

  it("a swipe on a project tab slides then navigates to /terminals", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(<Harness sessions={[A]} swipe={projectTab()} />);
    const area = screen.getByTestId("terminals-area");

    swipeLeft(screen.getByTestId("body-a"));

    // Focus is written first, then the area slides; navigation waits for it.
    expect(readTerminalFocus("__all__")).toBe("b");
    expect(area.className).toContain("terminal-slide-out");
    expect(area.className).toContain("terminal-slide-out-next");
    expect(onNavTo).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled(); // the project's own focus is untouched

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onNavTo).toHaveBeenCalledTimes(1);
    expect(onNavTo).toHaveBeenLastCalledWith("/terminals");
    expect(dismissAttentionOnArrival).toHaveBeenCalledWith("b");

    // Under reduced motion there is no slide: navigation is immediate.
    onNavTo.mockReset();
    setReducedMotion(true);
    swipeLeft(screen.getByTestId("body-a"));
    expect(area.className).not.toContain("terminal-slide-out");
    expect(onNavTo).toHaveBeenCalledWith("/terminals");
  });

  it("a committed swipe reconnects the target in both modes", () => {
    // /terminals mounts on the stored focus without its focus handler, so the
    // project tab's swipe is the only activation the target gets.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const r = render(<Harness sessions={[A]} swipe={projectTab()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(reconnectOnActivate).toHaveBeenCalledWith("b");
    act(() => {
      vi.advanceTimersByTime(200);
    });
    r.unmount();

    reconnectOnActivate.mockReset();
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(reconnectOnActivate).toHaveBeenCalledTimes(1);
    expect(reconnectOnActivate).toHaveBeenCalledWith("b");
  });

  it("a committed swipe opens the target's answer pane", () => {
    render(<Harness swipe={globalView()} />);
    expect(getAnswerPaneState("b").open).toBe(false);
    swipeLeft(screen.getByTestId("body-a"));
    expect(getAnswerPaneState("b").open).toBe(true);
  });

  it("a committed swipe counts as an arrival", () => {
    render(<Harness swipe={globalView()} />);
    swipeLeft(screen.getByTestId("body-a"));
    expect(dismissAttentionOnArrival).toHaveBeenCalledTimes(1);
    expect(dismissAttentionOnArrival).toHaveBeenCalledWith("b");
  });

  it("a committed swipe runs its steps in order", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const composer = document.createElement("textarea");
    document.body.appendChild(composer);
    composer.addEventListener("blur", () => steps.push("blur"));
    onFocus.mockImplementation((id: string) => steps.push(`focus:${id}`));
    onNavTo.mockImplementation((path: string) => steps.push(`navigate:${path}`));
    dismissAttentionOnArrival.mockImplementation((id: string) => steps.push(`arrival:${id}`));
    const off = subscribeAnswerPane(() => {
      if (getAnswerPaneState("b").open && !steps.includes("pane-open:b")) steps.push("pane-open:b");
    });

    // On /terminals: the surface's own focus stands in for the navigation.
    // Under reduced motion, so the answer carousel (which opens the pane
    // already during the drag) stays out of the commit's own steps.
    setReducedMotion(true);
    const r = render(<Harness swipe={globalView()} />);
    composer.focus();
    swipeLeft(screen.getByTestId("body-a"));
    expect(steps).toEqual(["blur", "write-focus:b", "focus:b", "pane-open:b", "arrival:b"]);
    r.unmount();
    setReducedMotion(false);

    // On a project tab: navigation follows the slide.
    steps.length = 0;
    forgetAnswerPane("b");
    render(<Harness sessions={[A]} swipe={projectTab()} />);
    composer.focus();
    swipeLeft(screen.getByTestId("body-a"));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(steps).toEqual([
      "blur",
      "write-focus:b",
      "navigate:/terminals",
      "pane-open:b",
      "arrival:b",
    ]);
    off();
    composer.remove();
  });

  it("a single-session order makes the swipe a no-op", () => {
    // The others are minimised on the global surface: the order is just `a`.
    render(<Harness sessions={[A]} swipe={projectTab({ minimisedIds: ["b", "c"] })} />);
    swipeLeft(screen.getByTestId("body-a"));

    expect(screen.getByTestId("terminals-area").className).not.toContain("terminal-slide-out");
    expect(onNavTo).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled();
    expect(dismissAttentionOnArrival).not.toHaveBeenCalled();
    expect(readTerminalFocus("__all__")).toBeNull();
  });

  it("a vanished target cancels the commit", () => {
    const r = render(<Harness sessions={[A]} swipe={projectTab()} />);
    const body = screen.getByTestId("body-a");
    // The order [a, b, c] is frozen at touchstart...
    fireEvent.touchStart(body, { touches: [{ clientX: 350, clientY: 200 }] });
    // ...then `b` is closed elsewhere before the release.
    r.rerender(<Harness sessions={[A]} swipe={projectTab({ sessions: [A, C] })} />);
    now += 1000;
    fireEvent.touchEnd(body, { changedTouches: [{ clientX: 100, clientY: 205 }], touches: [] });

    expect(screen.getByTestId("terminals-area").className).not.toContain("terminal-slide-out");
    expect(onNavTo).not.toHaveBeenCalled();
    expect(dismissAttentionOnArrival).not.toHaveBeenCalled();
    expect(readTerminalFocus("__all__")).toBeNull();
    expect(getAnswerPaneState("b").open).toBe(false);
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
    expect(readTerminalFocus("__all__")).toBeNull();
  });
});
