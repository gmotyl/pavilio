/**
 * Where the speech player stands, measured in real Chromium over whole terminal
 * cells and the shipped stylesheet. Boxes are compared with each other.
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import { forgetAnswerPane, setAnswerPaneOpen } from "../../terminal/answerPaneState";
import { TerminalLayoutGrid } from "../../terminal/TerminalLayoutGrid";
import { TerminalView } from "../../terminal/TerminalView";
import { answerSpeech } from "../../terminal/__tests__/answerPane.harness";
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
vi.mock("../useSpeechKeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechKeys")>()),
  useSpeechKeys: () => {},
}));

const CELLS = ["cell-a", "cell-b"];
/** The second row of a two-row grid. */
const LOWER = ["cell-c", "cell-d"];
/** The window slot's gap under the player. */
const GAP = 16;
/** The composer's grip, the row above its quick replies. */
const GRIP = 10;
const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long answer.`).join("\n\n");

const player = () => screen.getByRole("group", { name: "Speech player" });
const cell = (id: string) => screen.getByTestId(`grid-${id}`);
const chips = (id: string) => cell(id).querySelector('[data-pane-row="chips"]')!;
const centre = (r: DOMRect) => r.left + r.width / 2;
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Cells two to a row under `chrome` px of page; `closed` ones have no answer pane. */
async function renderCells({
  cells = CELLS,
  closed = [],
  chrome = 0,
}: { cells?: string[]; closed?: string[]; chrome?: number } = {}) {
  for (const id of cells) setAnswerPaneOpen(id, !closed.includes(id), { byUser: true });
  const { speech } = answerSpeech(ANSWER);
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost>
        <div
          className="grid grid-cols-2 auto-rows-fr gap-1"
          style={{ height: `calc(100vh - ${chrome}px)`, marginTop: chrome }}
        >
          {cells.map((id) => (
            <div key={id} data-testid={`grid-${id}`} className="relative overflow-hidden min-w-0 min-h-0">
              <TerminalView sessionId={id} speech={speech} focused={id === "cell-a"} />
            </div>
          ))}
        </div>
      </PlayerHost>
    </MemoryRouter>,
    { viewport: 1280 },
  );
}

afterEach(() => {
  setRun({});
  [...CELLS, ...LOWER].forEach(forgetAnswerPane);
});

it("the player is centred in the speaking cell, above its quick replies and composer", async () => {
  await renderCells();
  setRun({ speakingSessionId: "cell-b" });
  const p = box(player());
  const own = box(cell("cell-b"));
  expect(isVisible(player())).toBe(true);
  expect(centre(p)).toBeCloseTo(centre(own), 0);
  expect(p.bottom).toBeLessThanOrEqual(box(chips("cell-b")).top);
  expect(p.left).toBeGreaterThanOrEqual(own.left);
  expect(p.right).toBeLessThanOrEqual(own.right);
  expect(overlaps(p, box(cell("cell-a")))).toBe(false);

  // The slot spans the cell, but only the player takes the pointer there.
  const y = p.top + p.height / 2;
  const beside = (own.left + p.left) / 2;
  const slot = player().parentElement!;
  expect(p.left - own.left).toBeGreaterThan(4);
  expect(box(slot).left).toBeLessThan(beside);
  expect(player().contains(document.elementFromPoint(centre(p), y))).toBe(true);
  expect(slot.contains(document.elementFromPoint(beside, y))).toBe(false);
  expect(cell("cell-b").contains(document.elementFromPoint(beside, y))).toBe(true);

  // The last line of the answer scrolls clear of the player.
  const body = screen.getByTestId("answer-pane-body-cell-b");
  act(() => void (body.scrollTop = body.scrollHeight));
  const last = [...body.querySelectorAll("p")].at(-1)!;
  expect(box(last).bottom).toBeLessThanOrEqual(p.top);
});

it("a cell too narrow for the controls speaks from the window slot, until it is wide enough", async () => {
  await renderCells();
  const columns = cell("cell-b").parentElement!.style;
  setRun({ speakingSessionId: "cell-b" });
  expect(cell("cell-b").contains(player())).toBe(true);
  columns.gridTemplateColumns = "1fr 300px";
  await waitFor(() => expect(screen.getByTestId("player-window-slot").contains(player())).toBe(true));
  // The cell is still in view: nothing says the voice is elsewhere.
  expect(player()).not.toHaveAttribute("data-elsewhere");
  columns.gridTemplateColumns = "";
  await waitFor(() => expect(cell("cell-b").contains(player())).toBe(true));
});

it("the player coming and going leaves the terminal's size alone", async () => {
  await renderCells({ closed: CELLS });
  const container = cell("cell-a").querySelector("[data-terminal-area]")!.firstElementChild!;
  const before = box(container);
  setRun({ speakingSessionId: "cell-a" });
  expect(centre(box(player()))).toBeCloseTo(centre(box(cell("cell-a"))), 0);
  expect(box(player()).bottom).toBeLessThanOrEqual(before.bottom);
  expect(box(container).toJSON()).toEqual(before.toJSON());
  setRun({});
  expect(box(container).toJSON()).toEqual(before.toJSON());
});

it("a file name too long for the player is cut at its end, inside the player", async () => {
  await renderCells();
  setRun({ speakingSessionId: `doc:acme/${"long-name-".repeat(20)}.md` });
  const name = player().querySelector("b")!;
  expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
  expect(getComputedStyle(name).textOverflow).toBe("ellipsis");
  expect(box(name).right).toBeLessThan(box(player()).right);
  expect(isVisible(player().querySelector("small")!)).toBe(true);
});

it("the window slot is centred, clear of the composers, and takes no click beside the player", async () => {
  await renderCells();
  setRun({ speakingSessionId: "elsewhere" });
  const p = box(player());
  expect(centre(p)).toBeCloseTo(window.innerWidth / 2, 0);
  for (const id of CELLS) expect(p.bottom).toBeLessThanOrEqual(box(chips(id)).top);

  const slot = screen.getByTestId("player-window-slot");
  const y = p.top + p.height / 2;
  expect(player().contains(document.elementFromPoint(centre(p), y))).toBe(true);
  expect(slot.contains(document.elementFromPoint(p.left - 8, y))).toBe(false);

  // A composer dragged taller pushes the player up with it.
  const grip = screen.getAllByRole("separator", { name: /reply|composer/i })[0];
  for (let i = 0; i < 10; i += 1) fireEvent.keyDown(grip, { key: "ArrowUp" });
  await waitFor(() => expect(box(chips("cell-a")).top).toBeLessThan(p.bottom));
  await waitFor(() => expect(box(player()).bottom).toBeLessThanOrEqual(box(chips("cell-a")).top));
});

it.each([
  { closed: [], panes: "all open", lifted: true },
  { closed: [...CELLS, ...LOWER], panes: "all closed", lifted: false },
  { closed: CELLS, panes: "only the top row closed", lifted: true },
  { closed: LOWER, panes: "only the bottom row closed", lifted: false },
])("over two rows the window slot clears the bottom row's composers only: $panes", async ({ closed, lifted }) => {
  await renderCells({ cells: [...CELLS, ...LOWER], closed, chrome: 80 });
  setRun({ speakingSessionId: "elsewhere" });
  const edge = lifted ? Math.min(...LOWER.map((id) => box(chips(id)).top)) : window.innerHeight;
  const { bottom } = box(player());
  expect(bottom).toBeLessThanOrEqual(edge - GAP);
  expect(bottom).toBeGreaterThanOrEqual(edge - GAP - (lifted ? GRIP : 0));
  expect(centre(box(player()))).toBeCloseTo(window.innerWidth / 2, 0);
});

it("a pane dragged short takes its composer off the bottom edge", async () => {
  await renderCells();
  setRun({ speakingSessionId: "elsewhere" });
  for (const id of CELLS) {
    const rail = within(cell(id)).getByRole("separator", { name: "Resize the answer pane" });
    for (let i = 0; i < 20; i += 1) fireEvent.keyDown(rail, { key: "ArrowUp" });
  }
  await waitFor(() => expect(box(player()).bottom).toBeCloseTo(window.innerHeight - GAP, 0));
  for (const id of CELLS) expect(overlaps(box(player()), box(chips(id)))).toBe(false);
});

it("two cells of one size trading places move the window slot", async () => {
  // The composer along the bottom edge belongs to whichever cell stands there.
  setAnswerPaneOpen("cell-a", true, { byUser: true });
  setAnswerPaneOpen("cell-b", false, { byUser: true });
  const { speech } = answerSpeech(ANSWER);
  const grid = (order: string[]) => (
    <MemoryRouter>
      <PlayerHost>
        <div style={{ height: "100vh" }}>
          <TerminalLayoutGrid
            sessions={CELLS.map((id, i) => ({ id, name: id, project: "acme", cwd: "/v", pid: i + 1, createdAt: "2026-11-14T00:00:00Z" }))}
            focusedId="cell-a"
            maximized={false}
            onFocus={() => {}}
            onExit={() => {}}
            speech={speech}
            tiles={order.map((sessionId, i) => ({ sessionId, x: 0, y: i * 24, w: 48, h: 24 }))}
          />
        </div>
      </PlayerHost>
    </MemoryRouter>
  );
  const view = await renderAtWidth(grid(["cell-a", "cell-b"]), { viewport: 1280 });
  setRun({ speakingSessionId: "elsewhere" });
  await waitFor(() => expect(box(player()).bottom).toBeCloseTo(window.innerHeight - GAP, 0));
  view.rerender(grid(["cell-b", "cell-a"]));
  const composer = document.querySelector('[data-pane-row="chips"]')!;
  await waitFor(() => expect(box(player()).bottom).toBeLessThanOrEqual(box(composer).top));
  view.rerender(grid(["cell-a", "cell-b"]));
  await waitFor(() => expect(box(player()).bottom).toBeCloseTo(window.innerHeight - GAP, 0));
});
