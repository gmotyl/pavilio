/**
 * The player in narrow places, measured in real Chromium against the shipped
 * stylesheet: the dock in the cells of a grid between both sidebars, and the
 * floating player in a slot its one line does not fit.
 */
import { act, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import { FloatingActionProvider, Layout } from "../../shell/Layout";
import { forgetAnswerPane, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalLayoutGrid } from "../../terminal/TerminalLayoutGrid";
import { answerSpeech } from "../../terminal/__tests__/answerPane.harness";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { ROW_PLAYER_MIN_WIDTH } from "../CellPlayer";
import { PlayerSlot } from "../PlayerSlot";
import type { SpeechHost } from "../speechHostTypes";
import { emptyUtteranceQueue } from "../utteranceQueue";
import { PlayerHost, setRun } from "./playerHost.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../../terminal/terminalInstances", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/terminalInstances")>()),
  ...(await import("../../terminal/__tests__/answerPane.mocks")).terminalViewInstancesMock(),
}));
vi.mock("../../terminal/useMobileReconnect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useMobileReconnect")>()),
  useMobileReconnect: () => {},
}));
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));
vi.mock("../../shell/LeftSidebar", () => ({ default: () => null }));
vi.mock("../../shell/RightSidebar", () => ({ default: () => null }));

const CELLS = ["cell-a", "cell-b", "cell-c", "cell-d"];
const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long answer.`).join("\n\n");
const UNITS = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));
// One object each: the player reads them as store snapshots.
const PROGRESS = { unitIndex: 1, unitTime: 0, unitDuration: 2 };
const pending = Array.from({ length: 12 }, (_, i) => ({ id: `q-${i}`, sessionId: "cell-a", text: "Later.", at: i }));
const QUEUED = { ...emptyUtteranceQueue, pending };
const CONTROLS = ["Previous sentence", "Pause", "Next sentence", /speed/, /^Stop/, /^Close/];

const sessionOf = (id: string) => ({ name: `Terminal ${id}`, project: "acme" });

const speak = (key: string, over: Partial<SpeechHost> = {}) =>
  setRun({
    speakingSessionId: key,
    unitsFor: () => UNITS,
    progressFor: () => PROGRESS,
    queueFor: () => QUEUED,
    ...over,
  });

/** One row of `columns` cells, in the real shell with both sidebars open. */
async function renderGrid(columns: number, { open = true, viewport = 1280 } = {}) {
  const cells = CELLS.slice(0, columns);
  for (const id of cells) setAnswerPaneOpen(id, open, { byUser: true });
  const { speech } = answerSpeech(ANSWER);
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/project/acme/iterm"]}>
        <FloatingActionProvider>
          <TerminalDrawerProvider>
            <PlayerHost sessionOf={sessionOf}>
              <Layout>
                <div className="flex flex-col px-3" style={{ height: 700 }}>
                  <TerminalLayoutGrid
                    sessions={cells.map((id, i) => ({ id, name: id, project: "acme", cwd: "/v", pid: i + 1, createdAt: "2026-11-14T00:00:00Z" }))}
                    focusedId="cell-a"
                    maximized={false}
                    onFocus={() => {}}
                    onExit={() => {}}
                    speech={speech}
                    tiles={cells.map((sessionId, i) => ({ sessionId, x: (i * 48) / columns, y: 0, w: 48 / columns, h: 48 }))}
                  />
                </div>
              </Layout>
            </PlayerHost>
          </TerminalDrawerProvider>
        </FloatingActionProvider>
      </MemoryRouter>
    </Wrapper>,
    { viewport },
  );
}

const player = () => screen.getByRole("group", { name: "Speech player" });
const area = (id: string) => document.querySelector(`[data-player-slot="${id}"]`)!.closest("[data-terminal-area]")!;
const controls = () => CONTROLS.map((name) => within(player()).getByRole("button", { name }));
const label = () => within(player()).getByRole("button", { name: /^Go to/ });

function expectReachable(buttons: HTMLElement[]) {
  for (const button of buttons) {
    const { left, right, top, bottom, width, height } = box(button);
    expect(width, button.title).toBeGreaterThanOrEqual(24);
    // The corners' neighbourhood as well as the middle: nothing lies over a part of it.
    for (const [x, y] of [[left + 2, top + height / 2], [right - 2, top + height / 2], [(left + right) / 2, bottom - 3]]) {
      expect(button.contains(document.elementFromPoint(x, y)), button.title).toBe(true);
    }
  }
}

function expectInside(inner: Element, outer: Element) {
  expect(box(inner).left).toBeGreaterThanOrEqual(box(outer).left);
  expect(box(inner).right).toBeLessThanOrEqual(box(outer).right);
  expect(box(inner).top).toBeGreaterThanOrEqual(box(outer).top);
  expect(box(inner).bottom).toBeLessThanOrEqual(box(outer).bottom);
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 }))));
afterEach(() => {
  setRun({});
  CELLS.forEach(forgetAnswerPane);
  vi.unstubAllGlobals();
});

it.each([
  { columns: 2, open: true },
  { columns: 3, open: true },
  { columns: 4, open: true },
  { columns: 4, open: false },
])("in $columns columns every cell keeps its dock to itself, answer pane open: $open", async ({ columns, open }) => {
  await renderGrid(columns, { open });
  for (const id of CELLS.slice(0, columns)) {
    const before = box(area(id)).toJSON();
    speak(id);
    const cell = area(id).closest("[data-terminal-view]")!;
    expect(box(cell).width).toBeLessThan(ROW_PLAYER_MIN_WIDTH);
    expectInside(player(), cell);
    expect(box(player()).top).toBe(box(cell).top);
    const eye = within(player()).getByRole("button", { name: /^Answer/ });
    expectReachable([...controls(), eye, label()]);
    // The row of controls is under the label and the count, and as even as it is whole.
    // By the square each stands in: the disc's is its 36px and its margins.
    const widths = [...controls(), eye].map((button) => {
      const { marginLeft, marginRight } = getComputedStyle(button);
      return box(button).width + parseFloat(marginLeft) + parseFloat(marginRight);
    });
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(0.1);
    // The disc's glyph shrinks with it: never more than 55% of the disc.
    const disc = within(player()).getByRole("button", { name: "Pause" });
    expect(box(disc.querySelector("svg")!).width).toBeLessThanOrEqual(Math.min(18, box(disc).width * 0.55) + 0.1);
    // On one line, by their centres: the disc is the shorter where the buttons are whole.
    expect(new Set(controls().map((button) => box(button).top + box(button).height / 2)).size).toBe(1);
    expect(box(controls()[0]).top).toBeGreaterThanOrEqual(box(label()).bottom);
    expect(box(within(player()).getByText("+12")).bottom).toBeLessThanOrEqual(box(controls()[0]).top);
    expect(box(within(player()).getByText("+12")).right).toBeLessThanOrEqual(box(player()).right);
    expect(box(label().querySelector("b")!).width).toBeGreaterThan(24);
    expect(box(area(id)).toJSON()).toEqual(before);
    if (open) expect(box(screen.getByTestId(`answer-pane-${id}`)).top).toBeCloseTo(box(player()).bottom, 0);
  }
});

it("a slot dragged across the threshold keeps one player, its element and its focus", async () => {
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={sessionOf}>
        <div data-testid="place" className="relative h-60">
          <PlayerSlot sourceKey="cell-a" />
        </div>
      </PlayerHost>
    </MemoryRouter>,
    { viewport: 1280 },
  );
  const place = screen.getByTestId("place");
  place.style.width = "500px";
  speak("cell-a");
  const own = player();
  const pause = controls()[1];
  act(() => pause.focus());
  for (const width of [500, 381, 379, 260, 379, 381, 500]) {
    place.style.width = `${width}px`;
    // At once, in the same frame: the form follows the width with no step between.
    expect(player()).toBe(own);
    expect(place.contains(own)).toBe(true);
    expect(box(own).height > 60, `${width}px`).toBe(width < 380);
    expect(pause).toHaveFocus();
    expectReachable(controls());
  }
});
