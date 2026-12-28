/**
 * Where the speech player stands, measured in real Chromium over whole terminal
 * cells and the shipped stylesheet. Boxes are compared with each other.
 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { box, isVisible, renderAtWidth } from "../../../test/layoutHarness";
import { forgetAnswerPane, setAnswerPaneOpen } from "../../terminal/answerPaneState";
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
const ANSWER = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long answer.`).join("\n\n");

const player = () => screen.getByRole("group", { name: "Speech player" });
const cell = (id: string) => screen.getByTestId(`grid-${id}`);
const chips = (id: string) => cell(id).querySelector('[data-pane-row="chips"]')!;
const centre = (r: DOMRect) => r.left + r.width / 2;
const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

async function renderCells({ paneOpen = true } = {}) {
  for (const id of CELLS) setAnswerPaneOpen(id, paneOpen, { byUser: true });
  const { speech } = answerSpeech(ANSWER);
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost>
        <div className="grid grid-cols-2 gap-1 h-screen">
          {CELLS.map((id) => (
            <div key={id} data-testid={`grid-${id}`} className="relative overflow-hidden min-w-0">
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
  CELLS.forEach(forgetAnswerPane);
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

  // The last line of the answer scrolls clear of the player.
  const body = screen.getByTestId("answer-pane-body-cell-b");
  act(() => void (body.scrollTop = body.scrollHeight));
  const last = [...body.querySelectorAll("p")].at(-1)!;
  expect(box(last).bottom).toBeLessThanOrEqual(p.top);
});

it("the player coming and going leaves the terminal's size alone", async () => {
  await renderCells({ paneOpen: false });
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
