/**
 * The session swipe through the REAL cell: `TerminalsSurface` over the real
 * `TerminalLayoutGrid`, `TerminalView` and `AnswerPane`, so the swipe targets
 * are the ones those components register through `useSwipeTargetRef` — not
 * the stand-in cells of `TerminalsSurface.swipe.test.tsx` and
 * `TerminalsSurface.carousel.test.tsx`. Only the xterm/socket layer is
 * replaced, with the same terminal stand-in `TerminalLayoutGrid.answerPane.test.tsx`
 * uses.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

import { makeSpeech } from "../../speech/__tests__/speech.harness";
import { prepare } from "../../speech/prepare";
import type { GridSpeech, Utterance } from "../../speech/types";
import { emptyUtteranceQueue, utteranceQueueReducer } from "../../speech/utteranceQueue";
import type { SessionSwipeInputs } from "../useSessionSwipe";
import type { TerminalHandle } from "../TerminalView";
import { readTerminalFocus, type SessionMeta } from "../useTerminalSessions";
import { forgetAnswerPane, setAnswerPaneOpen } from "../answerPaneState";
import { installMatchMedia, StubResizeObserver } from "../../../test-utils";

vi.mock("../terminalInstances", () => {
  const holders = new Map<string, HTMLDivElement>();
  return {
    acquireTerminal: (sessionId: string) => {
      let holder = holders.get(sessionId);
      if (!holder) {
        holder = document.createElement("div");
        holder.setAttribute("data-holder", sessionId);
        holders.set(sessionId, holder);
      }
      return {
        sessionId,
        terminal: { cols: 80, rows: 24, refresh: () => {}, focus: () => {} },
        fitAddon: {},
        holder,
        ws: { readyState: 1, send: () => {} },
        send: () => {},
        fit: () => {},
        focus: () => {},
        addExitListener: () => () => {},
        reopen: () => {},
        onWsChange: () => () => {},
      };
    },
    releaseTerminal: () => {},
    sendDismiss: () => {},
    destroyTerminal: () => {},
    hasExited: () => false,
    reconnectSession: () => {},
    reconnectOnActivate: () => {},
    reconnectAllDisconnected: () => 0,
    THEME: new Proxy({}, { get: () => "#000000" }),
    followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
  };
});
vi.mock("../useTerminalConnection", () => ({ useTerminalConnection: () => "connected" }));
vi.mock("../TerminalActivityLed", () => ({
  TerminalActivityLed: () => <span data-testid="activity-led" />,
}));
vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));
vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));
vi.mock("../../shell/useSidebarState", () => ({
  useSidebarState: () => ({ expanded: false }),
}));
vi.mock("../attentionArrival", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../attentionArrival")>()),
  dismissAttentionOnArrival: () => {},
}));
// The surface's chrome around the grid plays no part in the swipe.
vi.mock("../TerminalToolbar", () => ({ TerminalToolbar: () => <div /> }));
vi.mock("../TerminalMobileRail", () => ({ TerminalMobileRail: () => <div /> }));
vi.mock("../TerminalSpine", () => ({ TerminalSpine: () => <div /> }));
vi.mock("../TerminalShortcutBar", () => ({ TerminalShortcutBar: () => <div /> }));
vi.mock("../TerminalSpineDrawer", () => ({ TerminalSpineDrawer: () => <div /> }));

// Imported after the mocks so it picks them up.
const { TerminalsSurface } = await import("../TerminalsSurface");

const MARKDOWN = "# Deploy plan\n\nThe first paragraph explains why the deploy waits.\n";

function answeredSpeech(): GridSpeech {
  const utterance: Utterance = { id: "u-1", sessionId: "cell-a", text: MARKDOWN, at: 1 };
  const queue = utteranceQueueReducer(emptyUtteranceQueue, {
    type: "arrived",
    utterance,
    speaking: false,
  });
  const units = prepare(MARKDOWN).units;
  return makeSpeech({
    stateFor: () => "ready",
    queueFor: () => queue,
    unitsFor: () => units,
  });
}

const session = (id: string, n: number): SessionMeta => ({
  id,
  name: id,
  project: "p",
  cwd: "/p",
  pid: n,
  createdAt: `2026-12-06T00:00:0${n}Z`,
});
const SESSIONS = [session("cell-a", 1), session("cell-b", 2), session("cell-c", 3)];

const onFocus = vi.fn();

function Harness({ speech }: { speech: GridSpeech }) {
  const handles = useRef(new Map<string, TerminalHandle>());
  const swipe: SessionSwipeInputs = { follow: true, sessions: SESSIONS, minimisedIds: [] };
  return (
    <MemoryRouter>
      <TerminalsSurface
        currentProject="p"
        repos={[]}
        sessions={SESSIONS}
        focusedId="cell-a"
        onFocus={onFocus}
        onDeleteSession={() => {}}
        onUpdateSession={() => {}}
        allSessions={SESSIONS}
        maximized={false}
        onToggleMaximize={() => {}}
        drawerOpen={false}
        onSetDrawerOpen={() => {}}
        terminalHandlesRef={handles}
        onCreateTerminal={() => {}}
        onNavTo={() => {}}
        speech={speech}
        swipe={swipe}
      />
    </MemoryRouter>
  );
}

let now = 0;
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
const start = (el: Element, x: number) =>
  fireEvent.touchStart(el, { touches: [{ clientX: x, clientY: 200 }] });
const move = (el: Element, x: number) => {
  fireEvent.touchMove(el, { touches: [{ clientX: x, clientY: 201 }] });
  flushFrames();
};
const end = (el: Element, x: number) => {
  now += 1000; // slow: only the distance can commit
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: x, clientY: 201 }], touches: [] });
};

/** The terminal area `TerminalView` registers: the holder's container's parent. */
const areaOf = (id: string): HTMLElement => {
  const holder = document.querySelector(`[data-holder="${id}"]`);
  const area = holder?.parentElement?.parentElement;
  if (!area) throw new Error(`no terminal area for ${id}`);
  return area;
};

async function settleMount(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

describe("TerminalsSurface swipe — real cells", () => {
  let innerWidth: number;
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    installMatchMedia({ mobile: true });
    onFocus.mockReset();
    localStorage.clear();
    for (const s of SESSIONS) forgetAnswerPane(s.id);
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
    vi.unstubAllGlobals();
    Object.defineProperty(window, "innerWidth", { value: innerWidth, configurable: true });
  });

  it("a swipe on the real answer pane drives the carousel and commits", async () => {
    setAnswerPaneOpen("cell-a", true);
    render(<Harness speech={answeredSpeech()} />);
    await settleMount();
    const pane = screen.getByTestId("answer-pane-cell-a");
    const body = screen.getByTestId("answer-pane-body-cell-a");

    start(body, 300);
    move(body, 280);
    move(body, 140);
    // The pane root AnswerPane registered follows the finger.
    expect(pane.style.transform).toBe("translateX(-160px)");
    end(body, 140);

    expect(onFocus).toHaveBeenLastCalledWith("cell-b");
    expect(readTerminalFocus("__all__")).toBe("cell-b");
    expect(pane.style.transform).toBe("");
  });

  it("a swipe on the real terminal area commits with no pane open", async () => {
    render(<Harness speech={answeredSpeech()} />);
    await settleMount();
    expect(screen.queryByTestId("answer-pane-cell-a")).toBeNull();
    const area = areaOf("cell-a");

    start(area, 100);
    move(area, 120);
    move(area, 260);
    end(area, 260);

    // A right swipe: the previous session, wrapping to the last.
    expect(onFocus).toHaveBeenLastCalledWith("cell-c");
    expect(readTerminalFocus("__all__")).toBe("cell-c");
  });
});
