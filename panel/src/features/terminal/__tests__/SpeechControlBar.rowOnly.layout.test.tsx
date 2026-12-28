/**
 * The cell's speech row without a transport, measured in real Chromium against
 * the shipped stylesheet: what is on it, in what order, and that none of it goes
 * on a narrow row.
 */
import { cleanup, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { CellSpeechState, Utterance } from "../../speech/types";
import { emptyUtteranceQueue } from "../../speech/utteranceQueue";
import { SpeechControlBar } from "../SpeechControlBar";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../sessionProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionProject")>()),
  projectOfSession: () => "acme",
}));

const answer = (id: string): Utterance => ({ id, sessionId: "cell-a", text: id, at: 1 });
const UNITS = ["One.", "Two."].map((text) => ({ text, chars: 4, source: text })) as never[];

async function renderRow(viewport: number, state: CellSpeechState = "speaking") {
  cleanup();
  const spoken = state !== "empty";
  const queue = spoken
    ? { ...emptyUtteranceQueue, current: answer("a-1"), pending: [answer("a-2")] }
    : emptyUtteranceQueue;
  const speech = makeSpeech({
    stateFor: () => state,
    queueFor: () => queue,
    unitsFor: () => (spoken ? UNITS : []),
    hasSectionFor: () => spoken,
  });
  await renderAtWidth(
    <SpeechControlBar
      sessionId="cell-a"
      speech={speech}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
    />,
    { viewport },
  );
}

const row = () => screen.getByTestId("speech-bar-cell-a").firstElementChild as HTMLElement;
const byName = (name: string) => screen.getByTestId(`speech-bar-${name}-cell-a`);
const buttons = () => [...row().querySelectorAll<HTMLElement>("button")].filter(isVisible);
const names = (els: HTMLElement[]) =>
  els.map((el) => el.dataset.testid?.replace(/^speech-bar-|-cell-a$/g, ""));
const ORDER = ["autoplay", "previous", "next", "play", "section", "eye"];

it("the cell row order is mode, answer steps, play, 80/20 start, queue, eye", async () => {
  for (const width of [768, 1280]) {
    await renderRow(width);
    const shown = [...row().querySelectorAll<HTMLElement>("[data-testid]")].filter(isVisible);
    expect(names(shown)).toEqual([...ORDER.slice(0, 5), "queue", "eye"]);
    const lefts = shown.map((el) => box(el).left);
    expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    // The free space is between the starts and the right group.
    expect(box(byName("queue")).left - box(byName("section")).right).toBeGreaterThan(100);
  }
});

it("the cell row has no transport, rate or underline", async () => {
  for (const state of ["ready", "speaking", "paused", "stalled", "heard"] as const) {
    await renderRow(1280, state);
    expect(names(buttons())).toEqual(ORDER);
    expect(byName("play")).toHaveAccessibleName("Play answer body");
    expect(row().querySelector(".lucide-pause, [data-segment], [data-testid*=scrubber]")).toBeNull();
    expect(screen.queryByTestId("speech-bar-rate-acme")).toBeNull();
  }
});

it("a silent cell row keeps its launchers", async () => {
  await renderRow(1280, "empty");
  expect(isVisible(byName("launchers"))).toBe(true);
  for (const name of ["previous", "next", "play", "section"]) {
    expect(isVisible(byName(name)), name).toBe(true);
    expect(byName(name), name).toBeDisabled();
  }
  for (const name of ["autoplay", "eye"]) expect(byName(name), name).toBeEnabled();
});

it("the narrow row hides nothing", async () => {
  for (const width of [409, 390, 350, 320]) {
    await renderRow(width);
    expect(names(buttons()), `at ${width}px`).toEqual(ORDER);
    for (const button of buttons()) {
      expect(box(button).width, `${button.title} at ${width}px`).toBe(40);
      expect(box(button).height).toBe(40);
    }
    // The eye is apart, across the free space.
    const lefts = buttons().slice(0, 5);
    lefts.slice(1).forEach((b, i) => expect(box(b).left - box(lefts[i]).right).toBeCloseTo(2, 1));
    expect(overflowsX(row())).toBe(false);
    expect(box(byName("eye")).right).toBeLessThanOrEqual(box(row()).right);
  }
  await renderRow(410);
  expect(box(byName("play")).width).toBeGreaterThan(40);
});
