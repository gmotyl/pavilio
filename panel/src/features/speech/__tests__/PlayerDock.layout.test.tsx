/**
 * The speech player below 768px, measured in real Chromium against the shipped
 * stylesheet: a dock in the place of the visible cell's Speech row, or at the
 * foot of a page with no cell on it.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { FloatingActionProvider, Layout } from "../../shell/Layout";
import { holdFullscreenLayer } from "../../shell/Layout/fullscreenLayer";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalView } from "../../terminal/TerminalView";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { answerSpeech } from "../../terminal/__tests__/answerPane.harness";
import { PagePlayFromHere } from "../PagePlayFromHere";
import { PlayerSlotOnScreen } from "../PlayerSlot";
import type { SpeechHost } from "../speechHostTypes";
import { emptyUtteranceQueue, type UtteranceQueue } from "../utteranceQueue";
import { INERT_ANSWER_WAITING, PlayerHost, setRun } from "./playerHost.harness";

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

const onArrival = vi.fn();
const answerWaiting = { ...INERT_ANSWER_WAITING, transport: vi.fn() };
const SESSIONS: Record<string, { name: string; project: string }> = {
  "cell-a": { name: "Player design", project: "acme" },
  "cell-b": { name: "Release status", project: "demo" },
};
const UNITS = ["One.", "Two.", "Three."].map((text) => ({ text, chars: 4, source: text }));
const later = (id: string) => ({ id, sessionId: "cell-a", text: "Later.", at: 2 });
const QUEUED = { ...emptyUtteranceQueue, current: later("a-1"), pending: [later("a-2"), later("a-3")] };

const speak = (key: string, over: Partial<SpeechHost> = {}) =>
  setRun({ speakingSessionId: key, unitsFor: () => UNITS, queueFor: () => QUEUED, ...over });

/** Cell A on screen and cell B mounted behind it, as a phone shows a project's cells. */
async function renderCell({
  width = 390,
  open = true,
  row = true,
  queue = QUEUED,
}: { width?: number; open?: boolean; row?: boolean; queue?: UtteranceQueue } = {}) {
  setAnswerPaneOpen("cell-a", open, { byUser: true });
  const { speech } = answerSpeech("An answer.\n\nIts second line.", { queueFor: () => queue });
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={(id) => SESSIONS[id]} answerWaiting={answerWaiting} onArrival={onArrival}>
        {Object.keys(SESSIONS).map((id) => (
          <PlayerSlotOnScreen.Provider key={id} value={id === "cell-a"}>
            <div data-testid={`grid-${id}`} className="absolute inset-0" style={{ visibility: id === "cell-a" ? "visible" : "hidden" }}>
              <TerminalView sessionId={id} speech={speech} speechBarVisible={row} focused={id === "cell-a"} />
            </div>
          </PlayerSlotOnScreen.Provider>
        ))}
      </PlayerHost>
    </MemoryRouter>,
    { viewport: width },
  );
}

const docks = () => screen.queryAllByRole("group", { name: "Speech player", hidden: true });
const dock = () => screen.getByRole("group", { name: "Speech player" });
const cell = () => screen.getByTestId("grid-cell-a");
const row = () => screen.queryByTestId("speech-bar-cell-a");
const area = () => cell().querySelector("[data-terminal-area]")!;
const buttons = (el: Element) => [...el.querySelectorAll<HTMLElement>("button")].filter(isVisible);
const names = (els: Element[]) => els.map((el) => el.getAttribute("aria-label"));

beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 }))));
afterEach(() => {
  setRun({});
  Object.keys(SESSIONS).forEach(forgetAnswerPane);
  vi.unstubAllGlobals();
});

it("the dock replaces the row while a run exists", async () => {
  await renderCell();
  const place = box(row()!);
  for (const run of [{}, { speakingSessionId: null, pausedSessionId: "cell-a" }]) {
    speak("cell-a", run);
    expect(docks()).toHaveLength(1);
    expect(cell().contains(dock())).toBe(true);
    expect(row()).toBeNull();
    expect([box(dock()).left, box(dock()).top, box(dock()).width]).toEqual([place.left, place.top, place.width]);
  }
});

it("the dock order is source line, unit steps around play/pause, rate, eye", async () => {
  await renderCell();
  speak("cell-a");
  const [source, controls] = [...dock().children] as HTMLElement[];
  expect(source.textContent).toBe("Player designacme+2");
  expect(box(within(dock()).getByText("+2")).left).toBeGreaterThanOrEqual(box(buttons(source)[0]).right);
  expect(names(buttons(controls))).toEqual([
    "Previous sentence",
    "Pause",
    "Next sentence",
    expect.stringContaining("speed"),
    expect.stringMatching(/^Answer/),
  ]);
  const lefts = buttons(controls).map((el) => box(el).left);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  // The free space is before the eye, and the underline is under them all.
  expect(lefts[4] - box(buttons(controls)[3]).right).toBeGreaterThan(80);
  const underline = dock().querySelector("[data-segment]")!.parentElement!;
  expect(box(underline).top).toBeGreaterThanOrEqual(box(buttons(controls)[1]).bottom);
  expect(box(underline).width).toBe(box(dock()).width);
  expect(box(buttons(controls)[0]).top).toBeGreaterThanOrEqual(box(buttons(source)[0]).bottom);
});

it("play/pause on the dock is a press of its source's transport, a page's only an arrival", async () => {
  await renderCell();
  const PAGE = "doc:acme/notes/page.md";
  const press = (name: string) => fireEvent.click(within(dock()).getByRole("button", { name }));
  answerWaiting.transport.mockClear();
  onArrival.mockClear();
  speak("cell-b");
  press("Pause");
  speak("cell-b", { speakingSessionId: null, pausedSessionId: "cell-b" });
  press("Play");
  speak(PAGE);
  press("Pause");
  expect(answerWaiting.transport.mock.calls).toEqual([["cell-b"], ["cell-b"]]);
  expect(onArrival.mock.calls).toEqual([["cell-b"], ["cell-b"], [PAGE]]);
});

it("the dock's eye toggles the visible cell's answer pane", async () => {
  await renderCell();
  // Another cell speaks: the eye is still the visible one's.
  speak("cell-b");
  const eye = within(dock()).getByRole("button", { name: /^Answer/ });
  expect(eye).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(eye);
  expect(getAnswerPaneState("cell-a").open).toBe(false);
  expect(getAnswerPaneState("cell-b").open).toBe(false);
  fireEvent.click(eye);
  expect(getAnswerPaneState("cell-a").open).toBe(true);
});

it("the dock names a source from another cell", async () => {
  await renderCell();
  speak("cell-b");
  expect(docks()).toHaveLength(1);
  expect(cell().contains(dock())).toBe(true);
  expect(within(dock()).getByRole("button", { name: "Go to Release status in demo" })).toBeVisible();
  expect(dock()).toHaveAttribute("data-elsewhere");
  speak("cell-a");
  expect(dock()).not.toHaveAttribute("data-elsewhere");
});

it("the row returns when nothing speaks", async () => {
  await renderCell();
  speak("cell-a");
  setRun({});
  expect(docks()).toHaveLength(0);
  expect(isVisible(row()!)).toBe(true);
});

it("no floating player below 768px", async () => {
  await renderCell({ width: 767 });
  for (const source of ["cell-a", "cell-b", "elsewhere"]) {
    speak(source);
    expect(docks()).toHaveLength(1);
    expect(screen.queryByTestId("player-window-slot")).toBeNull();
    expect(document.querySelector("[data-player-slot] [data-speech-player]")).toBeNull();
  }
  // And from 768px the row and the floating player are back.
  await act(() => page.viewport(768, 900));
  speak("cell-a");
  await waitFor(() => expect(row()).not.toBeNull());
  expect(dock().closest("[data-player-slot]")).not.toBeNull();
});

it("the dock fits 350px", async () => {
  await renderCell({ width: 350 });
  speak("cell-a");
  const controls = dock().children[1] as HTMLElement;
  expect(buttons(controls)).toHaveLength(5);
  for (const button of buttons(controls)) {
    expect([box(button).width, box(button).height], button.title).toEqual([40, 40]);
    expect(box(button).right).toBeLessThanOrEqual(350);
  }
  // Two more, for Stop and Close.
  for (let i = 0; i < 2; i += 1) buttons(controls)[3].after(buttons(controls)[3].cloneNode(true));
  expect(buttons(controls).map((b) => box(b).width)).toEqual(Array(7).fill(40));
  expect(overflowsX(controls)).toBe(false);
});

it.each([{ open: true }, { open: false }])("the dock coming and going leaves the terminal's size alone (pane open: $open)", async ({ open }) => {
  await renderCell({ open });
  const before = box(area()).toJSON();
  speak("cell-a");
  expect(box(area()).toJSON()).toEqual(before);
  if (open) {
    // The pane gives way to the dock's lower part, so nothing of the answer is under it.
    expect(box(screen.getByTestId("answer-pane-cell-a")).top).toBeCloseTo(box(dock()).bottom, 0);
  }
  setRun({});
  expect(box(area()).toJSON()).toEqual(before);
});

it("the dock coming and going leaves a reply being typed alone", async () => {
  await renderCell();
  const field = cell().querySelector("textarea")!;
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "Half a reply" } });
  for (const run of [() => speak("cell-b"), () => setRun({})]) {
    run();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Half a reply");
  }
});

it("answers queued with no run are a badge on the row's eye", async () => {
  await renderCell();
  const badge = box(screen.getByTestId("speech-bar-queue-cell-a"));
  const eye = box(screen.getByTestId("speech-bar-eye-cell-a"));
  expect(badge.left).toBeGreaterThan(eye.left);
  expect(badge.top).toBeLessThan(eye.top + eye.height / 2);
  expect(badge.right).toBeLessThanOrEqual(eye.right + 1);
});

it("a cell whose row is hidden still gets a dock, over the terminal and with no eye", async () => {
  await renderCell({ row: false, open: false });
  const before = box(area()).toJSON();
  speak("cell-a");
  expect(cell().contains(dock())).toBe(true);
  expect(within(dock()).queryByRole("button", { name: /^Answer/ })).toBeNull();
  expect(box(dock()).top).toBe(box(cell()).top);
  expect(box(area()).toJSON()).toEqual(before);
  const pause = box(within(dock()).getByRole("button", { name: "Pause" }));
  expect(dock().contains(document.elementFromPoint(pause.left + 20, pause.top + 20))).toBe(true);
});

/** The page in the real shell. */
async function renderInShell(content: ReactNode, viewport: number) {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/view/acme/notes/page.md"]}>
        <FloatingActionProvider>
          <TerminalDrawerProvider>
            <PlayerHost sessionOf={(id) => SESSIONS[id]} answerWaiting={answerWaiting} onArrival={onArrival}>
              <Layout>{content}</Layout>
            </PlayerHost>
          </TerminalDrawerProvider>
        </FloatingActionProvider>
      </MemoryRouter>
    </Wrapper>,
    { viewport },
  );
}

const onTop = (el: Element) => {
  const { left, top, width, height } = box(el);
  return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

it("a cell in the shell on a phone has the only dock, whatever speaks", async () => {
  setAnswerPaneOpen("cell-a", false, { byUser: true });
  const { speech } = answerSpeech("An answer.");
  await renderInShell(
    <div data-testid="grid-cell-a" className="relative h-[600px]">
      <TerminalView sessionId="cell-a" speech={speech} focused />
    </div>,
    390,
  );
  for (const source of ["cell-a", "cell-b", "doc:acme/notes/page.md"]) {
    speak(source);
    expect(docks(), source).toHaveLength(1);
    expect(cell().contains(dock()), source).toBe(true);
  }
});

it("the dock stays in reach over a fullscreen mockup on a phone", async () => {
  await renderInShell(<div data-testid="mockup" className="fixed inset-0 z-[90] bg-black" />, 390);
  const release = holdFullscreenLayer();
  try {
    speak("cell-b");
    for (const button of buttons(dock())) expect(onTop(button), button.title).toBe(true);
    expect(onTop(screen.getByTestId("mockup"))).toBe(true);
  } finally {
    act(release);
  }
});

it("the boot legend goes while the dock is there, with the row it names", async () => {
  await renderCell({ queue: emptyUtteranceQueue });
  expect(screen.getByTestId("boot-legend-cell-a")).toBeInTheDocument();
  speak("cell-b");
  expect(screen.queryByTestId("boot-legend-cell-a")).toBeNull();
  setRun({});
  expect(screen.getByTestId("boot-legend-cell-a")).toBeInTheDocument();
});

it("a page on a phone has the dock at its foot, below what scrolls", async () => {
  await renderInShell(
    <PagePlayFromHere docKey="doc:acme/notes/page.md" text="A page.">
      <p style={{ height: 2000 }}>A page.</p>
    </PagePlayFromHere>,
    350,
  );
  const scroller = document.querySelector("[data-page-scroller]")!;
  // The page itself, or a terminal of another project.
  for (const source of ["doc:acme/notes/page.md", "cell-b"]) {
    speak(source);
    expect(docks()).toHaveLength(1);
    expect(box(dock()).bottom).toBeCloseTo(window.innerHeight, 0);
    expect(box(scroller).bottom).toBeLessThanOrEqual(box(dock()).top);
    expect(within(dock()).queryByRole("button", { name: /^Answer/ })).toBeNull();
    expect(screen.queryByTestId("player-window-slot")).toBeNull();
  }
  setRun({});
  expect(docks()).toHaveLength(0);
  expect(box(scroller).bottom).toBe(window.innerHeight);
});
