/**
 * The speech player in a terminal cell from 768px up, measured in real Chromium
 * against the shipped stylesheet: in the Speech row where the cell is wide
 * enough, else the dock in the row's place.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { holdFullscreenLayer } from "../../shell/Layout/fullscreenLayer";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalView } from "../../terminal/TerminalView";
import { answerSpeech } from "../../terminal/__tests__/answerPane.harness";
import { ROW_PLAYER_MIN_WIDTH } from "../CellPlayer";
import { DocumentSpeechBar } from "../DocumentSpeechBar";
import { PlayerSlotOnScreen } from "../PlayerSlot";
import { setProjectRate } from "../rate";
import type { SpeechHost } from "../speechHostTypes";
import { forgetStopFocus } from "../usePlayerFocus";
import { emptyUtteranceQueue } from "../utteranceQueue";
import { RAIL_VOICE_MIN_WIDTH } from "../RailVoiceSelect";
import { voiceForProject } from "../voices";
import { PlayerHost, setRun } from "./playerHost.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
const cache = vi.hoisted(() => new Map<string, "warming">());
vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  speechCacheState: (text: string) => cache.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));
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

const CELLS = ["cell-a", "cell-b"];
const PAGE = "doc:acme/notes/page.md";
const WIDE = 900;
const NARROW = ROW_PLAYER_MIN_WIDTH - 1;
const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long answer.`).join("\n\n");
const UNITS = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));
const PROGRESS = { unitIndex: 1, unitTime: 0, unitDuration: 2 };
const QUEUED = {
  ...emptyUtteranceQueue,
  current: { id: "a-1", sessionId: "cell-a", text: ANSWER, at: 1 },
  pending: Array.from({ length: 12 }, (_, i) => ({ id: `q-${i}`, sessionId: "cell-a", text: "Later.", at: i + 2 })),
};
const TRANSPORT = ["Previous sentence", "Pause", "Next sentence", expect.stringContaining("speed")];
const ENDS = [expect.stringMatching(/^Stop/), expect.stringMatching(/^Close/)];

const speak = (key: string, over: Partial<SpeechHost> = {}) =>
  setRun({ speakingSessionId: key, unitsFor: () => UNITS, progressFor: () => PROGRESS, queueFor: () => QUEUED, ...over });

interface CellsProps {
  row?: boolean;
  hidden?: readonly string[];
  /** Not mounted, as a minimised cell. */
  gone?: readonly string[];
  /** A page's Speech row beside the cells. */
  page?: boolean;
}

const onPause = vi.fn();
/** A start on the row starts the run at once. */
const onSpeak = vi.fn(() => speak("cell-a", { onPause }));
const { speech } = answerSpeech(ANSWER, { queueFor: () => QUEUED, hasSectionFor: () => true, onSpeak });

const cells = ({ row = true, hidden = [], gone = [], page = false }: CellsProps) => (
  <MemoryRouter>
    <PlayerHost sessionOf={(id) => (CELLS.includes(id) ? { name: `Terminal ${id}`, project: "acme" } : undefined)} voiceFor={() => voiceForProject("acme")}>
      {CELLS.map((id, i) => gone.includes(id) ? null : (
        <PlayerSlotOnScreen.Provider key={id} value={!hidden.includes(id)}>
          <div data-testid={`grid-${id}`} className="absolute inset-y-0 overflow-hidden" style={{ left: i * 1000, width: WIDE }}>
            <TerminalView sessionId={id} speech={speech} speechBarVisible={row} focused={id === "cell-a"} />
          </div>
        </PlayerSlotOnScreen.Provider>
      ))}
      {page && (
        <div data-testid="grid-page" className="absolute" style={{ left: 2000, width: WIDE }}>
          <DocumentSpeechBar docKey={PAGE} />
        </div>
      )}
    </PlayerHost>
  </MemoryRouter>
);

/** Two cells side by side, cell A `width` px wide. */
async function renderCells({ width = WIDE, open = false, ...props }: { width?: number; open?: boolean } & CellsProps = {}) {
  for (const id of CELLS) setAnswerPaneOpen(id, open, { byUser: true });
  const view = await renderAtWidth(cells(props), { viewport: 1920 });
  await resize(width);
  return view;
}

/** Cell A takes `width`, and the frame that sees it is over. */
async function resize(width: number) {
  grid("cell-a").style.width = `${width}px`;
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

const grid = (id: string) => screen.getByTestId(`grid-${id}`);
const row = (id = "cell-a") => screen.queryByTestId(`speech-bar-${id}`);
const area = (id = "cell-a") => grid(id).querySelector("[data-terminal-area]")!;
const chips = (id = "cell-a") => grid(id).querySelector('[data-pane-row="chips"]')!;
const player = () => screen.getByRole("group", { name: "Speech player" });
const control = (name: RegExp | string) => within(player()).getByRole("button", { name });
const players = () => screen.queryAllByRole("group", { name: "Speech player", hidden: true });
const buttons = (el: Element) => [...el.querySelectorAll<HTMLElement>("button")].filter(isVisible);
const names = (el: Element) => buttons(el).map((b) => b.getAttribute("aria-label"));
const queued = () => screen.queryByTestId("speech-bar-queue-cell-a");
const style = (el: Element) => getComputedStyle(el);
const CLEAR = "rgba(0, 0, 0, 0)";
/** Each Speech row by the key it speaks for: the cell's, and the page's of `renderCells({ page: true })`. */
const rows = (): [string, HTMLElement][] => [["cell-a", row()!], [PAGE, screen.getByTestId(`document-speech-bar-${PAGE}`)]];
/** The row's buffering underline. */
const underline = (el: Element) => el.querySelector("[data-segment]")!.parentElement!;
const counter = () => player().querySelector('[data-testid^="speech-player-counter-"]');
const voice = () => player().querySelector('[data-testid^="speech-player-voice-"]')!;
/** The width the row's line has left over: its content box less its items and the gaps between them. */
function freeSpace(el: Element): number {
  const line = el.firstElementChild!;
  const { paddingLeft, paddingRight, columnGap } = style(line);
  const items = [...line.children].filter(isVisible);
  const taken = items.reduce((sum, item) => sum + box(item).width, 0) + (items.length - 1) * Number.parseFloat(columnGap);
  return box(line).width - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight) - taken;
}

/** Where the only player is. */
function place() {
  expect(players()).toHaveLength(1);
  if (player().closest('[data-testid="player-window-slot"]')) return "window";
  const cell = CELLS.find((id) => grid(id).contains(player()));
  if (row(cell)?.contains(player())) return `row ${cell}`;
  // In the row's place, not anywhere else in the cell.
  expect(box(player()).top).toBe(box(grid(cell!)).top);
  return `dock ${cell}`;
}

function expectReachable(els: HTMLElement[]) {
  for (const el of els) {
    const { left, right, top, height } = box(el);
    for (const x of [left + 2, right - 2]) {
      expect(el.contains(document.elementFromPoint(x, top + height / 2)), el.title).toBe(true);
    }
  }
}

/** Every box of the row is inside it and beside its neighbours. */
function expectRowFits() {
  const line = row()!.firstElementChild!;
  expect(overflowsX(line)).toBe(false);
  const items = [...line.children].map(box);
  expect(items[0].left).toBeGreaterThanOrEqual(box(line).left);
  expect(items.at(-1)!.right).toBeLessThanOrEqual(box(line).right);
  items.slice(1).forEach((item, i) => expect(item.left).toBeGreaterThanOrEqual(items[i].right));
  expect(overflowsX(player())).toBe(false);
  expectReachable(buttons(row()!));
}

beforeEach(() => {
  cache.clear();
  onPause.mockClear();
  onSpeak.mockClear();
  forgetStopFocus();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});
afterEach(() => {
  setRun({});
  setProjectRate("acme", 1);
  CELLS.forEach(forgetAnswerPane);
  vi.unstubAllGlobals();
});

it("the player is in the speaking cell's row, between the 80/20 start and the eye", async () => {
  await renderCells();
  const plain = names(row()!);
  speak("cell-a");
  expect(place()).toBe("row cell-a");
  expect(names(row()!)).toEqual([...plain.slice(0, -1), ...TRANSPORT, ...ENDS, plain.at(-1)]);
  const start = screen.getByTestId("speech-bar-section-cell-a");
  expect(box(player()).left).toBeGreaterThanOrEqual(box(start).right);
  expect(isVisible(queued()!)).toBe(true);
  expect(box(player()).right).toBeLessThanOrEqual(box(queued()!).left);
  expectRowFits();
  expect(names(row("cell-b")!)).toEqual(plain);
});

it("a cell row with the player keeps the mockup's order with both answer steps", async () => {
  await renderCells();
  speak("cell-a");
  const at = (id: string) => screen.getByTestId(`speech-bar-${id}-cell-a`);
  const section = at("section");
  // Check 1, with both answer steps: mode, previous answer, next answer, Play, 80/20, player, count, eye.
  const order = [at("autoplay"), at("previous"), at("next"), at("play"), section, player(), queued()!, at("eye")];
  expect(order.slice(1, 5).map((el) => el.title)).toEqual(["Previous answer", "Next answer", "Play answer body", "Play 80/20 section"]);
  order.slice(1).forEach((el, i) => expect(box(el).left, el.dataset.testid).toBeGreaterThanOrEqual(box(order[i]).right));
  expect(buttons(row()!)).toEqual([...order.slice(0, 5), ...buttons(player()), at("eye")]);
  // The player is centred in the free space between the starts and the trail.
  const before = box(player()).left - box(section).right;
  expect(before).toBeGreaterThan(40);
  expect(box(queued()!).left - box(player()).right).toBeCloseTo(before, 0);
});

it("the underline spans the row at its bottom edge", async () => {
  await renderCells({ page: true });
  for (const [key, el] of rows()) {
    speak(key);
    // No underline of the player's own, as no label or count of answers.
    expect(player().contains(underline(el)), key).toBe(false);
    expect(within(player()).getAllByRole("button").map((button) => button.textContent).join("")).toBe("1.0×");
    const [line, edge] = [box(underline(el)), box(el)];
    expect([line.height, line.left, line.right, line.bottom], key).toEqual([4, edge.left, edge.right, edge.bottom]);
    // The hairline stays in the box and loses its colour.
    expect([style(el).borderBottomWidth, style(el).borderBottomColor], key).toEqual(["1px", CLEAR]);
    // Every control stands clear of it, the disc with its focus ring (2px, 2px off).
    for (const button of buttons(el)) expect(box(button).bottom, button.title).toBeLessThanOrEqual(line.top);
    expect(box(control("Pause")).bottom + 4).toBeLessThanOrEqual(line.top);
    expect(box(control("Pause")).top - 4).toBeGreaterThanOrEqual(edge.top);
  }
});

it("the row is 56px with and without the player", async () => {
  await renderCells({ page: true });
  const hairline = style(row("cell-b")!).borderBottomColor;
  expect(hairline).not.toBe(CLEAR);
  const terminal = box(area()).toJSON();
  for (const [key, el] of rows()) {
    for (const [run, edge, blocks] of [
      [{ speakingSessionId: null }, hairline, 0],
      [{}, CLEAR, 3],
      [{ speakingSessionId: null, pausedSessionId: key }, CLEAR, 3],
      [{ speakingSessionId: null }, hairline, 0],
    ] as const) {
      speak(key, run);
      // The line is 56px over the 1px hairline; no player, no underline.
      expect([box(el.firstElementChild!).height, box(el).height], key).toEqual([56, 57]);
      expect([style(el).borderBottomColor, el.querySelectorAll("[data-segment]").length], key).toEqual([edge, blocks]);
      expect(box(area()).toJSON()).toEqual(terminal);
    }
  }
});

it("the warming unit is red on the row's underline", async () => {
  cache.set("Three.", "warming");
  await renderCells({ page: true });
  for (const [key, el] of rows()) {
    speak(key, { stateFor: () => "stalled" });
    const blocks = [...underline(el).children] as HTMLElement[];
    expect(blocks.slice(1).map((block) => [block.dataset.segment, style(block).backgroundColor]), key).toEqual([
      ["playing", "rgb(158, 206, 106)"],
      ["warming", "rgb(248, 113, 113)"],
    ]);
    // The red block is the last third of the row's bottom edge.
    const [warming, edge] = [box(blocks[2]), box(el)];
    expect([warming.height, warming.bottom], key).toEqual([4, edge.bottom]);
    expect([warming.width, warming.right].map(Math.round), key).toEqual([edge.width / 3, edge.right]);
  }
});

it("the cell row's and the page row's players match", async () => {
  cache.set("Three.", "warming");
  await renderCells({ page: true });
  const look = ([key, el]: [string, HTMLElement]) => {
    speak(key);
    const [line, edge] = [box(underline(el)), box(el)];
    return {
      controls: buttons(player()).map((b) => [box(b).width, box(b).height, style(b).color, style(b).backgroundColor, style(b).borderRadius]),
      player: [box(player()).height, box(player()).top - edge.top, style(player()).columnGap],
      underline: [line.left - edge.left, line.width, line.height, edge.bottom - line.bottom],
      blocks: [...underline(el).children].map((block) => [box(block).width, style(block).backgroundColor]),
    };
  };
  const [cell, page] = rows();
  const ofCell = look(cell);
  expect(ofCell.controls).toHaveLength(6);
  expect(look(page)).toEqual(ofCell);
});

it("at the minimum width nothing in the row is clipped", async () => {
  // A long part at its last unit: the rail has no counter to grow with it.
  const units = Array.from({ length: 123 }, () => UNITS[0]);
  const last = { ...PROGRESS, unitIndex: 122 };
  const long = { unitsFor: () => units, progressFor: () => last };
  await renderCells({ width: ROW_PLAYER_MIN_WIDTH, page: true });
  grid("page").style.width = `${ROW_PLAYER_MIN_WIDTH}px`;
  await resize(ROW_PLAYER_MIN_WIDTH);
  speak("cell-a", long);
  expect(place()).toBe("row cell-a");
  expect(counter()).toBeNull();
  // Without the voice select, which a row this tight hides.
  expect(isVisible(voice())).toBe(false);
  expect(isVisible(queued()!)).toBe(true);
  expectRowFits();
  // The minimum is the measure: the row's contents and its padding, and nothing over.
  expect(freeSpace(row()!)).toBeGreaterThanOrEqual(0);
  expect(freeSpace(row()!)).toBeLessThan(4);

  // The voice select comes back once every control has its room beside it, the pill by the eye too.
  await resize(RAIL_VOICE_MIN_WIDTH);
  expect(isVisible(voice())).toBe(true);
  expect(voice()).toHaveAccessibleName("Voice");
  expectRowFits();
  expect(freeSpace(row()!)).toBeGreaterThanOrEqual(0);
  expect(freeSpace(row()!)).toBeLessThan(4);
  await resize(RAIL_VOICE_MIN_WIDTH - 1);
  expect(isVisible(voice())).toBe(false);
  expectRowFits();

  // A page's row holds less, so the same minimum clips nothing there.
  speak(PAGE, long);
  const [, [, pageRow]] = rows();
  expect(pageRow.contains(player())).toBe(true);
  expect(overflowsX(pageRow.firstElementChild!)).toBe(false);
  expect(freeSpace(pageRow)).toBeGreaterThan(0);
  expect(buttons(pageRow)).toHaveLength(8);
  for (const button of buttons(pageRow)) {
    expect(box(button).left, button.title).toBeGreaterThanOrEqual(box(pageRow).left);
    expect(box(button).right, button.title).toBeLessThanOrEqual(box(pageRow).right);
  }
});

it.each([
  { width: WIDE, open: true },
  { width: WIDE, open: false },
  { width: NARROW, open: true },
  { width: NARROW, open: false },
])("a run resizes nothing in a cell of $width px, pane open: $open", async ({ width, open }) => {
  await renderCells({ width, open });
  const container = area().firstElementChild!;
  const resized = vi.fn();
  const observer = new ResizeObserver(resized);
  observer.observe(container);
  await resize(width);
  resized.mockClear();
  const height = box(row()!).height;
  const before = box(container).toJSON();
  for (const run of [
    () => speak("cell-a"),
    () => speak("cell-a", { speakingSessionId: null, pausedSessionId: "cell-a" }),
    () => setRun({}),
  ]) {
    run();
    await resize(width);
    expect(box(container).toJSON()).toEqual(before);
    if (row()) expect(box(row()!).height).toBe(height);
  }
  expect(resized).not.toHaveBeenCalled();
  observer.disconnect();
});

it("at the threshold the row holds everything, and one pixel less is the dock", async () => {
  setProjectRate("acme", 2);
  await renderCells({ width: ROW_PLAYER_MIN_WIDTH });
  speak("cell-a");
  expect(place()).toBe("row cell-a");
  expect(isVisible(queued()!)).toBe(true);
  expectRowFits();

  await resize(ROW_PLAYER_MIN_WIDTH - 1);
  expect(place()).toBe("dock cell-a");
  expect(row()).toBeNull();
  expect(names(player())).toEqual(["Go to Terminal cell-a in acme", ...TRANSPORT, ...ENDS, expect.stringMatching(/^Answer/)]);
  expect(within(player()).getByText("+12")).toBeVisible();
  expectReachable(buttons(player()));
});

it("the row holds everything where the count is a pill beside the eye, and right under that width", async () => {
  await renderCells();
  speak("cell-a");
  for (const width of [768, 767]) {
    await resize(width);
    expect(place()).toBe("row cell-a");
    expectRowFits();
  }
});

it("a cell resized during a run changes the form in the same frame, and keeps the run and the focus", async () => {
  const [onDone, onClose, onPause] = [vi.fn(), vi.fn(), vi.fn()];
  await renderCells();
  speak("cell-a", { onDone, onClose, onPause });
  act(() => control("Pause").focus());
  for (const [width, form] of [[NARROW, "dock cell-a"], [ROW_PLAYER_MIN_WIDTH, "row cell-a"], [NARROW, "dock cell-a"]] as const) {
    // An observer younger than the cell's runs right after it, before the frame is painted.
    const seen = await new Promise<string>((done) => {
      const observer = new ResizeObserver(() => {
        if (box(grid("cell-a")).width !== width) return;
        observer.disconnect();
        done(place());
      });
      observer.observe(grid("cell-a"));
      grid("cell-a").style.width = `${width}px`;
    });
    expect(seen).toBe(form);
    // The frame ends before the next width.
    await new Promise((next) => setTimeout(next));
    expect(control("Pause")).toHaveFocus();
  }
  for (const spy of [onDone, onClose, onPause]) expect(spy).not.toHaveBeenCalled();
});

it("a hidden row gives a cell of any width the dock, with no eye", async () => {
  await renderCells({ row: false });
  const before = box(area()).toJSON();
  speak("cell-a");
  expect(place()).toBe("dock cell-a");
  expect(within(player()).queryByRole("button", { name: /^Answer/ })).toBeNull();
  expect(box(area()).toJSON()).toEqual(before);
});

it.each([
  { width: WIDE, form: "row" },
  { width: NARROW, form: "dock" },
])("an open answer pane is whole under the $form", async ({ width }) => {
  await renderCells({ width, open: true });
  const body = screen.getByTestId("answer-pane-body-cell-a");
  const padding = getComputedStyle(body).paddingBottom;
  speak("cell-a");
  const pane = box(screen.getByTestId("answer-pane-cell-a"));
  expect(pane.top).toBeGreaterThanOrEqual(box(player()).bottom - 0.5);
  expect(getComputedStyle(body).paddingBottom).toBe(padding);
  expectReachable(buttons(chips()));
  const field = screen.getByTestId("answer-pane-cell-a").querySelector("textarea")!;
  const { left, top, width: across, height } = box(field);
  expect(document.elementFromPoint(left + across / 2, top + height / 2)).toBe(field);
});

it("one player follows the run between the cells and the window", async () => {
  const view = await renderCells();
  speak("cell-a");
  expect(place()).toBe("row cell-a");
  speak("cell-b");
  expect(place()).toBe("row cell-b");
  speak("elsewhere");
  expect(place()).toBe("window");
  // Behind a maximised cell, and back.
  speak("cell-b");
  view.rerender(cells({ hidden: ["cell-b"] }));
  expect(place()).toBe("window");
  view.rerender(cells({}));
  expect(place()).toBe("row cell-b");
  // Under a fullscreen layer.
  let release = (): void => {};
  act(() => void (release = holdFullscreenLayer()));
  expect(place()).toBe("window");
  act(() => release());
  expect(place()).toBe("row cell-b");
  setRun({});
  expect(players()).toHaveLength(0);
});

it("the player keeps its focus between the row and the window, and leaves it by its cell at the end", async () => {
  const view = await renderCells();
  speak("cell-a");
  act(() => control(/^Stop/).focus());
  view.rerender(cells({ hidden: ["cell-a"] }));
  expect(place()).toBe("window");
  expect(control(/^Stop/)).toHaveFocus();
  view.rerender(cells({}));
  expect(place()).toBe("row cell-a");
  expect(control(/^Stop/)).toHaveFocus();
  setRun({});
  await waitFor(() => expect(document.activeElement).toHaveAttribute("data-player-slot", "cell-a"));
});

it("the player stays in the row while its answer pane opens and closes", async () => {
  await renderCells();
  speak("cell-a");
  const own = player();
  for (let i = 0; i < 2; i += 1) {
    fireEvent.click(screen.getByTestId("speech-bar-eye-cell-a"));
    expect(place()).toBe("row cell-a");
    expect(player()).toBe(own);
  }
});

const onRow = (name: string) => screen.getByTestId(`speech-bar-${name}-cell-a`);
const focusOnRow = (name: string) => act(() => onRow(name).focus());
/** What the commit left for right after it is done too. */
const settled = () => act(async () => {});

it.each(["play", "section"])("Enter on the row's %s start moves the focus to the dock's play/pause", async (start) => {
  await renderCells({ width: 390, open: true });
  focusOnRow(start);
  await userEvent.keyboard("{Enter}");
  await settled();
  expect(place()).toBe("dock cell-a");
  expect(control("Pause")).toHaveFocus();
  expect(onPause).not.toHaveBeenCalled();
  // The next press is the player's.
  await userEvent.keyboard("{Enter}");
  expect(onPause).toHaveBeenCalledTimes(1);
});

it("Enter held on a start does not repeat on the dock's play/pause, and Space still presses it", async () => {
  await renderCells({ width: 390, open: true });
  focusOnRow("play");
  await userEvent.keyboard("{Enter>5/}");
  expect(control("Pause")).toHaveFocus();
  expect(onSpeak).toHaveBeenCalledTimes(1);
  expect(onPause).not.toHaveBeenCalled();
  await userEvent.keyboard("{ >3/}");
  expect(onPause).toHaveBeenCalledTimes(1);
});

it("a start that opens the answer pane leaves the focus to the pane", async () => {
  await renderCells({ width: 390 });
  focusOnRow("play");
  await userEvent.keyboard("{Enter}");
  await settled();
  expect(getAnswerPaneState("cell-a").open).toBe(true);
  expect(place()).toBe("dock cell-a");
  expect(screen.getByTestId("answer-pane-cell-a")).toHaveFocus();
});

it("the eye keeps the focus as a run brings the dock and takes it away", async () => {
  await renderCells({ width: 390, open: true });
  focusOnRow("eye");
  speak("cell-a");
  await settled();
  expect(place()).toBe("dock cell-a");
  expect(onRow("eye")).toHaveFocus();
  setRun({});
  await settled();
  expect(row()!.contains(document.activeElement)).toBe(true);
  expect(onRow("eye")).toHaveFocus();
});

it("the eye keeps the focus as the cell crosses the threshold during a run", async () => {
  await renderCells({ open: true });
  speak("cell-a");
  focusOnRow("eye");
  for (const [width, form] of [[NARROW, "dock cell-a"], [WIDE, "row cell-a"]] as const) {
    await resize(width);
    expect(place()).toBe(form);
    expect(onRow("eye")).toHaveFocus();
  }
});

it("a player's own control keeps the focus as the row with it goes, and rests by the cell at the end", async () => {
  await renderCells({ open: true });
  speak("cell-a");
  act(() => control("Next sentence").focus());
  await resize(NARROW);
  expect(control("Next sentence")).toHaveFocus();
  setRun({});
  await settled();
  expect(document.activeElement).toHaveAttribute("data-player-slot", "cell-a");
});

it("a speaking cell reserves no room at the page's foot", async () => {
  await renderCells();
  const room = () => document.documentElement.style.getPropertyValue("--player-room");
  speak("elsewhere");
  expect(room()).not.toBe("");
  speak("cell-a");
  expect(room()).toBe("");
});

it("Tab held goes on through play/pause and Stop", async () => {
  await renderCells();
  speak("cell-a", { onPause });
  act(() => control("Previous sentence").focus());
  // Seven stops on: the voice select is one, between the steps and the rate.
  await userEvent.keyboard("{Tab>7/}");
  expect(onRow("eye")).toHaveFocus();
  await userEvent.keyboard("{Shift>}{Tab>7/}{/Shift}");
  expect(control("Previous sentence")).toHaveFocus();
});

it.each(["play", "eye"])("a cell that goes with the focus on the row's %s gives it to no player elsewhere", async (name) => {
  const view = await renderCells({ open: true });
  speak("cell-a", { onPause });
  focusOnRow(name);
  view.rerender(cells({ gone: ["cell-a"] }));
  expect(place()).toBe("window");
  expect(player().contains(document.activeElement)).toBe(false);
  await settled();
  expect(document.body).toHaveFocus();
});

it("a player's own control keeps the focus as its cell goes", async () => {
  const view = await renderCells();
  speak("cell-a");
  act(() => control("Pause").focus());
  view.rerender(cells({ gone: ["cell-a"] }));
  expect(place()).toBe("window");
  expect(control("Pause")).toHaveFocus();
});

it("the dock takes no focus where the row had none", async () => {
  await renderCells({ width: NARROW, open: true });
  act(() => (document.activeElement as HTMLElement).blur());
  speak("cell-a");
  expect(place()).toBe("dock cell-a");
  expect(document.body).toHaveFocus();
});

it("a row hidden with the focus on it gives it to no later dock", async () => {
  const view = await renderCells();
  focusOnRow("play");
  view.rerender(cells({ row: false }));
  await settled();
  speak("cell-a");
  expect(place()).toBe("dock cell-a");
  expect(document.body).toHaveFocus();
});
