/**
 * The swipe up to Home under real touches in real Chromium: what the browser
 * itself does with the drag (scroll, click), and that following the finger
 * moves the surface without resizing anything in it.
 */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp } from "vitest/browser";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import { forgetAnswerPane, setAnswerPaneOpen } from "../answerPaneState";
import { TerminalsSurface } from "../TerminalsSurface";
import type { TerminalHandle } from "../TerminalView";
import type { SessionMeta } from "../useTerminalSessions";
import { answerSpeech } from "./answerPane.harness";

const fit = vi.hoisted(() => vi.fn());

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => {
  const pool = (await import("./answerPane.mocks")).terminalViewInstancesMock();
  return {
    ...(await importOriginal<typeof import("../terminalInstances")>()),
    ...pool,
    acquireTerminal: (sessionId: string) => ({ ...pool.acquireTerminal(sessionId), fit }),
  };
});
vi.mock("../useMobileReconnect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMobileReconnect")>()),
  useMobileReconnect: () => {},
}));
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));
vi.mock("../../markdown/MermaidDiagram", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../markdown/MermaidDiagram")>()),
  ...(await import("./answerPane.mocks")).mermaidMock(),
}));

const KEY = "cell-a";
const SESSIONS = [
  { id: KEY, name: "dev", project: "tailspin", cwd: "/tailspin", pid: 1, createdAt: "2026-01-01T00:00:00Z" },
] as SessionMeta[];
const LONG = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of a long answer.`).join("\n\n");
const { speech } = answerSpeech(LONG);

const onNavTo = vi.fn();

function Harness() {
  const handles = useRef(new Map<string, TerminalHandle>());
  return (
    <MemoryRouter>
      <TerminalsSurface
        standalone
        currentProject=""
        repos={[]}
        sessions={SESSIONS}
        focusedId={KEY}
        onFocus={() => {}}
        onDeleteSession={() => {}}
        onUpdateSession={() => {}}
        allSessions={SESSIONS}
        maximized={false}
        onToggleMaximize={() => {}}
        drawerOpen={false}
        onSetDrawerOpen={() => {}}
        terminalHandlesRef={handles}
        onCreateTerminal={() => {}}
        onNavTo={onNavTo}
        speech={speech}
        swipe={{ order: "priority", sessions: SESSIONS, minimisedIds: [] }}
      />
    </MemoryRouter>
  );
}

const session = () =>
  cdp() as unknown as { send(method: string, params: object): Promise<unknown> };

/** One CDP touch event at a point of this test's frame, which the runner may offset and scale. */
async function touch(type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) {
  const frame = window.frameElement as HTMLElement | null;
  const outer = frame?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth };
  const scale = outer.width / window.innerWidth;
  const point = { x: outer.left + x * scale, y: outer.top + y * scale };
  await act(async () => {
    await session().send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [point],
    });
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}
/** Touches the middle of `el` and drags by `dx`/`dy` in steps, without letting go. */
async function dragFrom(el: Element, dx: number, dy: number) {
  const { left, top, width, height } = box(el);
  const [x, y] = [left + width / 2, top + height / 2];
  await touch("touchStart", x, y);
  for (let i = 1; i <= 6; i++) await touch("touchMove", x + (dx * i) / 6, y + (dy * i) / 6);
}
const pause = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const surface = () => screen.getByTestId("terminals-surface");
const key = () => screen.getByTestId("terminal-shortcut-left");
const bar = () => key().parentElement!;
const area = () => document.querySelector(`[data-holder="${KEY}"]`)!.parentElement!;
const body = () => screen.getByTestId(`answer-pane-body-${KEY}`);
const field = () => screen.getByTestId(`answer-pane-composer-${KEY}`);
const size = (el: Element) => [box(el).width, box(el).height];

describe("TerminalsSurface swipe up in the browser", () => {
  beforeEach(async () => {
    onNavTo.mockReset();
    forgetAnswerPane(KEY);
    await session().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  });
  afterEach(async () => {
    await session().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    cleanup();
    vi.unstubAllGlobals();
  });

  it("follows the finger without resizing the terminal, and comes back", async () => {
    await renderAtWidth(<Harness />, { viewport: 390 });
    await pause(400);
    const terminal = size(area());
    const whole = size(surface());
    const rest = box(surface()).top;
    expect(terminal[1]).toBeGreaterThan(100);
    fit.mockClear();

    await dragFrom(bar(), 0, -120);
    expect(box(surface()).top - rest).toBeCloseTo(-120, 0);
    expect(size(surface())).toEqual(whole);
    expect(size(area())).toEqual(terminal);
    const label = box(screen.getByText("Release for Home"));
    expect(label.bottom).toBeLessThan(box(bar()).top);
    expect(label.left + label.width / 2).toBeCloseTo(195, 0);
    expect(document.documentElement.scrollTop).toBe(0);

    const { left, width } = box(bar());
    await touch("touchMove", left + width / 2, box(bar()).top + 80);
    await pause(300); // slow, so the short distance decides
    await touch("touchEnd");
    await pause(300);
    expect(getComputedStyle(surface()).transform).toBe("none");
    expect(box(surface()).top).toBe(rest);
    expect(fit).not.toHaveBeenCalled();
    expect(onNavTo).not.toHaveBeenCalled();
  });

  it("the start zones carry no outline, at rest or during the drag", async () => {
    await renderAtWidth(<Harness />, { viewport: 390 });
    const outlined = (zone: Element[]) =>
      zone
        .flatMap((row) => [row, ...row.querySelectorAll("*")])
        .filter((el) => el !== document.activeElement)
        .map((el) => getComputedStyle(el))
        .filter((style) => style.outlineStyle !== "none" || style.borderStyle.includes("dashed"));
    expect(outlined([bar()])).toEqual([]);
    await dragFrom(bar(), 0, -120);
    expect(screen.getByText("Release for Home")).toBeTruthy();
    expect(outlined([bar()])).toEqual([]);
    await touch("touchEnd");

    act(() => setAnswerPaneOpen(KEY, true));
    const rows = [...document.querySelectorAll("[data-pane-row]")];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(outlined(rows)).toEqual([]);
    await dragFrom(field(), 0, -120);
    expect(screen.getByText("Release for Home")).toBeTruthy();
    expect(outlined(rows)).toEqual([]);
    await touch("touchEnd");
  });

  it("a draft that fits its field starts the swipe, a longer one scrolls", async () => {
    setAnswerPaneOpen(KEY, true);
    await renderAtWidth(<Harness />, { viewport: 390 });
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

    fireEvent.change(field(), { target: { value: lines(3) } });
    // The case that matters: it fits, and still reads taller than its inside.
    expect(field().scrollHeight).toBeGreaterThan(field().clientHeight);
    await dragFrom(field(), 0, -120);
    await touch("touchEnd");
    expect(onNavTo.mock.calls).toEqual([["/"]]);

    onNavTo.mockReset();
    fireEvent.change(field(), { target: { value: lines(6) } });
    field().scrollTop = 0;
    await dragFrom(field(), 0, -120);
    await touch("touchEnd");
    expect(onNavTo).not.toHaveBeenCalled();
    expect(getComputedStyle(surface()).transform).toBe("none");
    expect(field().scrollTop).toBeGreaterThan(0);
  });

  it("the skills list scrolls, and too short to scroll it opens Home", async () => {
    let count = 40;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          Array.from({ length: count }, (_, i) => ({
            name: `skill-${i + 1}`,
            description: "Does one thing",
            path: `skills/skill-${i + 1}/SKILL.md`,
          })),
        ),
      ),
    );
    const openList = async () => {
      setAnswerPaneOpen(KEY, true);
      await renderAtWidth(<Harness />, { viewport: 390 });
      fireEvent.click(screen.getByTestId(`answer-pane-skills-chip-${KEY}`));
      await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(count));
      return screen.getByRole("listbox");
    };

    const long = await openList();
    expect(long.scrollHeight).toBeGreaterThan(long.offsetHeight);
    await dragFrom(long, 0, -100);
    await touch("touchEnd");
    expect(long.scrollTop).toBeGreaterThan(0);
    expect(getComputedStyle(surface()).transform).toBe("none");
    expect(onNavTo).not.toHaveBeenCalled();
    cleanup();

    count = 2;
    await dragFrom(await openList(), 0, -120);
    await touch("touchEnd");
    expect(onNavTo.mock.calls).toEqual([["/"]]);
  });

  it("the composer's rows are laid out by the pane, not by the swipe's wrapper", async () => {
    setAnswerPaneOpen(KEY, true);
    await renderAtWidth(<Harness />, { viewport: 390 });
    const wrapper = field().closest("[data-pane-row]")!.parentElement!;
    expect(wrapper).not.toBe(screen.getByTestId(`answer-pane-${KEY}`));
    expect(wrapper.getClientRects()).toHaveLength(0);
  });

  it("the bar still scrolls sideways", async () => {
    await renderAtWidth(<Harness />, { viewport: 390 });
    expect(bar().scrollWidth).toBeGreaterThan(bar().clientWidth);
    await dragFrom(bar(), -120, 0);
    await touch("touchEnd");
    expect(bar().scrollLeft).toBeGreaterThan(0);
    expect(getComputedStyle(surface()).transform).toBe("none");
  });

  it("the answer still scrolls, and its composer opens Home", async () => {
    setAnswerPaneOpen(KEY, true);
    await renderAtWidth(<Harness />, { viewport: 390 });
    await pause(100);
    const from = body().scrollTop;
    await dragFrom(body(), 0, -200);
    await touch("touchEnd");
    expect(body().scrollTop).toBeGreaterThan(from);
    expect(onNavTo).not.toHaveBeenCalled();

    const send = screen.getByTestId(`answer-pane-send-${KEY}`);
    const clicked = vi.fn();
    send.addEventListener("click", clicked);
    await dragFrom(send, 0, -120);
    const label = box(screen.getByText("Release for Home"));
    expect(label.bottom).toBeLessThan(box(screen.getByTestId(`answer-pane-skills-chip-${KEY}`)).top);
    await touch("touchEnd");
    expect(onNavTo.mock.calls).toEqual([["/"]]);
    await pause(50);
    expect(clicked).not.toHaveBeenCalled();
  });
});
