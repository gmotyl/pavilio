/** Stop and Close on both forms of the player: their fit in real Chromium against the shipped stylesheet. */
import { act, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { CellDock } from "../PlayerDock";
import { PlayerSlot } from "../PlayerSlot";
import { emptyUtteranceQueue } from "../utteranceQueue";
import { PlayerHost, setRun } from "./playerHost.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));

const pending = Array.from({ length: 12 }, (_, i) => ({ id: `a-${i}`, sessionId: "cell-a", text: "Later.", at: i }));
const QUEUED = { ...emptyUtteranceQueue, pending };
const STOP = "Stop — done with this answer";
const CLOSE = "Close — stop and clear the queue";

const player = () => screen.getByRole("group", { name: "Speech player" });
const buttons = (el: Element) => [...el.querySelectorAll<HTMLElement>("button")].filter(isVisible);
const takesPress = (el: Element) => {
  const { left, top, width, height } = box(el);
  return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

afterEach(() => setRun({}));

async function renderDock(viewport: number) {
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "Player design", project: "acme" })}>
        <CellDock cellId="cell-a" eye={<button type="button" aria-label="Answer" className="size-10 flex-none" />} />
      </PlayerHost>
    </MemoryRouter>,
    { viewport },
  );
  setRun({ speakingSessionId: "cell-a", queueFor: () => QUEUED });
  return player().children[1] as HTMLElement;
}

it("the dock carries Stop and Close before the eye", async () => {
  const controls = buttons(await renderDock(390));
  expect(controls.map((b) => b.getAttribute("aria-label"))).toEqual([
    "Previous sentence",
    "Pause",
    "Next sentence",
    expect.stringContaining("speed"),
    STOP,
    CLOSE,
    "Answer",
  ]);
  // The free space parts them from the transport.
  const gaps = controls.slice(1).map((b, i) => box(b).left - box(controls[i]).right);
  expect(gaps.indexOf(Math.max(...gaps))).toBe(3);
});

it("seven dock buttons fit 350px", async () => {
  const line = await renderDock(350);
  const controls = buttons(line);
  // Six 40px squares, and the disc: 36px in a square of its own.
  const squares = controls.map((b) => [box(b).width, box(b).height]);
  expect(squares).toEqual([[40, 40], [36, 36], ...Array(5).fill([40, 40])]);
  expect(box(controls[2]).left - box(controls[0]).right).toBeCloseTo(44, 1);
  expect(controls.every(takesPress)).toBe(true);
  expect(box(controls[6]).right).toBeLessThanOrEqual(350);
  expect(overflowsX(line)).toBe(false);
});

it("the player keeps every control in the narrowest slot of its one line, and under it on two", async () => {
  await renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "Player design", project: "acme" })}>
        <div data-testid="place" className="relative h-60" style={{ width: 380 }}>
          <PlayerSlot sourceKey="cell-a" />
        </div>
      </PlayerHost>
    </MemoryRouter>,
    { viewport: 1280 },
  );
  setRun({ speakingSessionId: "cell-a", queueFor: () => QUEUED });
  const place = screen.getByTestId("place");
  expect(place.contains(player())).toBe(true);
  expect(buttons(player())).toHaveLength(7);
  expect(buttons(player()).every(takesPress)).toBe(true);
  expect(isVisible(within(player()).getByText("+12"))).toBe(true);
  expect(box(within(player()).getByRole("button", { name: CLOSE })).right).toBeLessThanOrEqual(box(player()).right);

  const height = box(player()).height;

  // One pixel less, and it takes two.
  place.style.width = "379px";
  expect(place.contains(player())).toBe(true);
  expect(box(player()).height).toBeGreaterThan(height);
  expect(buttons(player()).every(takesPress)).toBe(true);
});

it("holding Enter on Stop stops one answer", async () => {
  await renderDock(390);
  const onDone = vi.fn();
  setRun({ speakingSessionId: "cell-a", queueFor: () => QUEUED, onDone });
  act(() => within(player()).getByRole("button", { name: STOP }).focus());
  await userEvent.keyboard("{Enter>5/}");
  expect(onDone).toHaveBeenCalledTimes(1);
});
