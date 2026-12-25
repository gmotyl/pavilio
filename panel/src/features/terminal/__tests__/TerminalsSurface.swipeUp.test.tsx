/**
 * The swipe up to Home through both real hosts — a project tab and
 * /terminals — over the real session hooks, grid, cells, answer pane, composer
 * and shortcut bar, with a router that really goes to Home and back. Only the
 * xterm/socket layer, the server and Home's two bodies are stand-ins.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { __resetPreferenceStoreForTests } from "../../../preferences/store";
import { installMatchMedia, mockFetchResponses, StubResizeObserver } from "../../../test-utils";
import { MOBILE_QUERY } from "../../../lib/breakpoints";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { armRetryOffer, beginRetryTicket, clearRetryTicket, RETRY_OFFER_MS } from "../answerRetry";
import { clearDraft } from "../composerDrafts";
import type { SessionMeta } from "../useTerminalSessions";
import { inputSent, resetInputSent } from "./answerPane.mocks";

vi.mock("../terminalInstances", async () => ({
  ...(await import("./answerPane.mocks")).terminalViewInstancesMock(),
  destroyTerminal: () => {},
  reconnectAllDisconnected: () => 0,
}));
vi.mock("../useTerminalConnection", () => ({ useTerminalConnection: () => "connected" }));
vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));
vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));
vi.mock("../../shell/useSidebarState", () => ({
  useSidebarState: (key: "leftSidebar" | "rightSidebar") => ({ expanded: sidebars[key] }),
}));
vi.mock("../../speech/SpeechHostProvider", async (importOriginal) => {
  const { answerSpeech } = await import("./answerPane.harness");
  const { speech } = answerSpeech("# Deploy plan\n\nThe migration has to finish first.\n");
  return {
    ...(await importOriginal<typeof import("../../speech/SpeechHostProvider")>()),
    usePanelSpeech: () => speech,
  };
});
vi.mock("../../projects/useProjects", () => ({
  useProjects: () => [{ name: "tailspin", repos: [] }],
}));
vi.mock("../../projects/useITermShortcuts", () => ({ useITermShortcuts: () => {} }));
vi.mock("../../projects/ProjectTiles", () => ({ ProjectTiles: () => <div>tiles</div> }));
vi.mock("../../projects/HomeProjects", () => ({ default: () => <div>projects</div> }));
vi.mock("../TerminalToolbar", () => ({ TerminalToolbar: () => <div /> }));
vi.mock("../TerminalMobileRail", () => ({ TerminalMobileRail: () => <div /> }));
vi.mock("../TerminalSpine", () => ({ TerminalSpine: () => <div /> }));

const SESSIONS: SessionMeta[] = ["cell-a", "cell-b"].map((id, i) => ({
  id,
  name: id,
  project: "tailspin",
  cwd: "/tailspin",
  pid: i + 1,
  createdAt: `2026-01-01T00:00:0${i}Z`,
}));
// Imported after the mocks so they pick them up.
const { default: ProjectTerminalsSurface } = await import("../ProjectTerminalsSurface");
const { TerminalsPage } = await import("../TerminalsPage");
const { default: Dashboard } = await import("../../projects/Dashboard");

const PROJECT = "/project/tailspin/iterm";
const GLOBAL = "/terminals";

function Home() {
  const navigate = useNavigate();
  return (
    <>
      <Dashboard />
      <button onClick={() => navigate(-1)}>back</button>
    </>
  );
}

async function open(path: string) {
  const r = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path={PROJECT} element={<ProjectTerminalsSurface projectName="tailspin" active />} />
        <Route path={GLOBAL} element={<TerminalsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await settle();
  return r;
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

let now = 0;
type Point = [x: number, y: number];
const START: Point = [200, 700];
const at = ([clientX, clientY]: Point) => ({ clientX, clientY });
/** A press at `START` and a drag through `points`, with the pointer events a phone also sends. */
function drag(el: Element, ...points: Point[]) {
  fireEvent.pointerDown(el, { pointerId: 1, ...at(START) });
  fireEvent.touchStart(el, { touches: [at(START)] });
  for (const p of points) dragOn(el, p);
}
function dragOn(el: Element, p: Point) {
  fireEvent.pointerMove(el, { pointerId: 1, ...at(p) });
  fireEvent.touchMove(el, { touches: [at(p)] });
}
/** A slow release. Returns false when it was `preventDefault`ed, which is what stops the click. */
function release(el: Element, p: Point) {
  now += 1000;
  fireEvent.pointerUp(el, { pointerId: 1, ...at(p) });
  return fireEvent.touchEnd(el, { changedTouches: [at(p)], touches: [] });
}
function swipeUp(el: Element) {
  drag(el, [200, 650], [200, 580]);
  return release(el, [200, 580]);
}

const key = () => screen.getByTestId("terminal-shortcut-ctrl-c");
const bar = () => key().parentElement!;
const surface = () => screen.getByTestId("terminals-surface");
const composer = (id = "cell-a") =>
  screen.getByTestId(`answer-pane-composer-${id}`) as HTMLTextAreaElement;
const cell = (id: string) => document.querySelector<HTMLElement>(`[data-holder="${id}"]`)!;
const label = () => screen.queryByText("Release for Home");
const atHome = () => screen.queryByRole("tab", { name: "Tiles" }) !== null;
const sent = () => [...inputSent.values()].flat();

function setReducedMotion() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: query === MOBILE_QUERY || query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });
}

describe("TerminalsSurface swipe up to Home", () => {
  let size: { width: number; height: number };
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    mockFetchResponses({ "/api/terminal/sessions": SESSIONS });
    installMatchMedia({ mobile: true });
    sidebars.leftSidebar = false;
    sidebars.rightSidebar = false;
    localStorage.clear();
    resetInputSent();
    for (const { id } of SESSIONS) {
      forgetAnswerPane(id);
      clearDraft(id);
    }
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    size = { width: window.innerWidth, height: window.innerHeight };
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "innerWidth", { value: size.width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: size.height, configurable: true });
  });

  it("swiping up from the shortcut bar opens Home on a project tab and in the global view", async () => {
    for (const path of [PROJECT, GLOBAL]) {
      const r = await open(path);
      expect(atHome()).toBe(false);
      swipeUp(bar());
      expect(screen.getByRole("tab", { name: "Tiles" })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByText("tiles")).toBeInTheDocument();
      r.unmount();
    }
  });

  it("swiping up from the composer blurs it, opens Home and keeps the draft", async () => {
    setAnswerPaneOpen("cell-a", true);
    await open(PROJECT);
    const field = composer();
    const blurred = vi.fn();
    field.addEventListener("blur", blurred);
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "ship it after lunch" } });

    // Straight after the keystroke, with nothing given time to settle.
    swipeUp(field);
    expect(blurred).toHaveBeenCalledTimes(1);
    expect(atHome()).toBe(true);

    fireEvent.click(screen.getByText("back"));
    await settle();
    expect(composer()).toHaveValue("ship it after lunch");
  });

  it("follows the finger and says Release for Home past the threshold", async () => {
    await open(PROJECT);
    drag(bar(), [200, 695]);
    expect(surface().style.transform).toBe(""); // not locked yet
    dragOn(bar(), [200, 650]);
    expect(surface().style.transform).toBe("translateY(-50px)");
    expect(label()).toBeNull();
    dragOn(bar(), [200, 600]);
    expect(surface().style.transform).toBe("translateY(-100px)");
    expect(surface()).toContainElement(label());
    dragOn(bar(), [200, 640]);
    expect(surface().style.transform).toBe("translateY(-60px)");
    expect(label()).toBeNull();
  });

  it("returns to place after a short drag", async () => {
    await open(PROJECT);
    drag(bar(), [200, 580], [200, 650]);
    release(bar(), [200, 650]);
    expect(surface().style.transform).toBe("translateY(0px)");
    expect(surface().dataset.homeSwipe).toBe("returning");
    expect(label()).toBeNull();

    // A new drag during the return takes over, and the old return cannot end it.
    drag(bar(), [200, 640]);
    act(() => void vi.advanceTimersByTime(200));
    expect(surface().style.transform).toBe("translateY(-60px)");
    expect(surface().dataset.homeSwipe).toBe("dragging");
    release(bar(), [200, 640]);
    act(() => void vi.advanceTimersByTime(200));
    // Gone rather than zero: any transform is a containing block for fixed children.
    expect(surface().style.transform).toBe("");
    expect(surface().dataset.homeSwipe).toBeUndefined();
    expect(atHome()).toBe(false);
  });

  it("returns to place when the touched composer row goes away", async () => {
    setAnswerPaneOpen("cell-a", true);
    await open(PROJECT);
    act(() => armRetryOffer("cell-a", beginRetryTicket("cell-a")));
    act(() => void vi.advanceTimersByTime(RETRY_OFFER_MS));
    const retry = screen.getByTestId("answer-pane-retry-enter-cell-a");
    drag(retry, [200, 580]);
    expect(surface().style.transform).toBe("translateY(-120px)");

    act(() => clearRetryTicket("cell-a"));
    expect(retry.isConnected).toBe(false);
    release(retry, [200, 580]);
    act(() => void vi.advanceTimersByTime(200));
    expect(surface().style.transform).toBe("");
    expect(label()).toBeNull();
    expect(atHome()).toBe(false);
  });

  it("does not move under reduced motion but still opens Home", async () => {
    setReducedMotion();
    await open(PROJECT);
    drag(bar(), [200, 650], [200, 580]);
    expect(surface().style.transform).toBe("");
    expect(surface().dataset.homeSwipe).toBeUndefined();
    expect(label()).toBeInTheDocument();
    release(bar(), [200, 580]);
    expect(atHome()).toBe(true);
  });

  it("sends no key when the swipe starts on one", async () => {
    await open(PROJECT);
    // A drag that comes back onto the key before it lifts is still not a tap.
    drag(key(), [200, 600], [200, 699]);
    release(key(), [200, 699]);
    // One that locked at exactly the lock distance is not either.
    drag(key(), [200, 690]);
    release(key(), [200, 690]);
    swipeUp(key());
    expect(atHome()).toBe(true);
    expect(sent()).toEqual([]);
  });

  it("a drag on a composer button does not press it", async () => {
    setAnswerPaneOpen("cell-a", true);
    await open(PROJECT);
    const button = screen.getByTestId("answer-pane-send-cell-a");
    drag(button, [200, 600], [200, 699]);
    expect(release(button, [200, 699])).toBe(false);
    // A tap keeps its click.
    drag(button);
    expect(release(button, START)).toBe(true);
  });

  it("a sideways drag on the bar is left to scroll it", async () => {
    await open(PROJECT);
    fireEvent.touchStart(bar(), { touches: [at(START)] });
    expect(fireEvent.touchMove(bar(), { touches: [at([140, 698])] })).toBe(true);
    release(bar(), [100, 580]);
    expect(surface().style.transform).toBe("");
    expect(atHome()).toBe(false);
  });

  it("dragging the answer or the terminal does not open Home", async () => {
    await open(PROJECT);
    swipeUp(document.querySelector('[data-holder="cell-a"]')!);
    expect(atHome()).toBe(false);

    act(() => setAnswerPaneOpen("cell-a", true));
    swipeUp(screen.getByText("The migration has to finish first."));
    expect(atHome()).toBe(false);
    expect(surface().style.transform).toBe("");
  });

  it("one touch on the composer drives only one of the two swipes", async () => {
    setAnswerPaneOpen("cell-a", true);
    await open(PROJECT);
    const pane = () => screen.getByTestId("answer-pane-cell-a");

    // Locked upward, then far sideways: no session switch, no carousel.
    drag(composer(), [200, 650], [30, 650]);
    act(() => void vi.advanceTimersByTime(50));
    expect(pane().style.transform).toBe("");
    release(composer(), [30, 650]);
    expect(getAnswerPaneState("cell-b").open).toBe(false);
    act(() => void vi.advanceTimersByTime(200));

    // Locked sideways, then far up: the session switches and Home stays shut.
    drag(composer(), [150, 700], [40, 560]);
    expect(surface().style.transform).toBe("");
    release(composer(), [40, 560]);
    expect(atHome()).toBe(false);
    expect(getAnswerPaneState("cell-b").open).toBe(true);
  });

  it("starts on whichever bottom bar the visible session shows", async () => {
    await open(GLOBAL);
    act(() => setAnswerPaneOpen("cell-a", true));
    expect(screen.queryByTestId("terminal-shortcut-ctrl-c")).toBeNull();
    drag(composer(), [200, 650]);
    expect(surface().style.transform).toBe("translateY(-50px)");
    // The pane closing under the finger ends the drag.
    act(() => setAnswerPaneOpen("cell-a", false));
    act(() => void vi.advanceTimersByTime(200));
    expect(surface().style.transform).toBe("");

    act(() => setAnswerPaneOpen("cell-a", true));
    const old = composer();
    drag(old, [140, 700], [40, 700]);
    release(old, [40, 700]);
    await settle();
    // cell-b is visible now: only its composer is the start zone.
    swipeUp(old);
    expect(atHome()).toBe(false);
    swipeUp(composer("cell-b"));
    expect(atHome()).toBe(true);
  });

  it("Back returns to the terminals", async () => {
    for (const path of [PROJECT, GLOBAL]) {
      const r = await open(path);
      expect(cell("cell-a")).toBeVisible();
      // Leave from the second session, so a fall back to the first one shows.
      const area = cell("cell-a");
      drag(area, [140, 700], [40, 700]);
      release(area, [40, 700]);
      await settle();
      expect(cell("cell-b")).toBeVisible();
      swipeUp(composer("cell-b"));
      expect(atHome()).toBe(true);

      fireEvent.click(screen.getByText("back"));
      await settle();
      expect(atHome()).toBe(false);
      expect(cell("cell-b")).toBeVisible();
      expect(cell("cell-a")).not.toBeVisible();
      expect(surface().style.transform).toBe("");
      expect(label()).toBeNull();
      r.unmount();
      localStorage.clear();
      __resetPreferenceStoreForTests();
      for (const { id } of SESSIONS) forgetAnswerPane(id);
    }
  });

  it("leaving mid-drag leaves nothing behind", async () => {
    const r = await open(PROJECT);
    drag(bar(), [200, 580]);
    expect(label()).toBeInTheDocument();
    r.unmount();
    await open(PROJECT);
    expect(surface().style.transform).toBe("");
    expect(label()).toBeNull();
    expect(atHome()).toBe(false);
  });

  it("attaches nothing on a desktop or with a side panel open", async () => {
    for (const side of [null, "leftSidebar", "rightSidebar"] as const) {
      installMatchMedia({ mobile: side !== null });
      sidebars.leftSidebar = side === "leftSidebar";
      sidebars.rightSidebar = side === "rightSidebar";
      const add = vi.spyOn(HTMLElement.prototype, "addEventListener");
      const r = await open(PROJECT);
      const zone = bar();
      expect(
        add.mock.calls.filter(([type], i) => type.startsWith("touch") && add.mock.contexts[i] === zone),
      ).toEqual([]);
      swipeUp(zone);
      expect(atHome()).toBe(false);
      add.mockRestore();
      r.unmount();
    }
  });
});
