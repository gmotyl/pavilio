/** The sentence counter's reading: the playing unit within the run's part. Its look is in `RailPlayer.layout.test.tsx`. */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SentenceCounter } from "../SentenceCounter";
import type { SpeechHost } from "../speechHostTypes";
import { BufferingUnderline } from "../SpeechTransport";
import { makeSpeech } from "./speech.harness";

const KEY = "cell-a";
const UNITS = Array.from({ length: 23 }, (_, i) => ({ text: `Sentence ${i}.`, chars: 11, source: `Sentence ${i}.` }));
/** The 80/20 section of the 23 units: the last five. */
const SECTION = { from: 18, to: 23 };
const at = (unitIndex: number) => ({ unitIndex, unitTime: 0, unitDuration: 2 });

function renderCounter(run: Partial<SpeechHost>) {
  const speech = makeSpeech({ unitsFor: () => UNITS, ...run });
  return render(
    <>
      <SentenceCounter speechKey={KEY} speech={speech} />
      <BufferingUnderline speechKey={KEY} speech={speech} voice="a-voice" />
    </>,
  );
}
const counter = () => screen.getByTestId(`speech-player-counter-${KEY}`);
const reading = () => counter().textContent?.replace(/\s+/g, " ");

it("the counter reads the playing sentence and the part's total", () => {
  const playing = at(6);
  renderCounter({ progressFor: () => playing });
  expect(reading()).toBe("7 / 23");
  expect(counter().querySelector("b")).toHaveTextContent(/^7$/);
});

it("the counter counts within the run's part", () => {
  const playing = at(20);
  const view = renderCounter({ progressFor: () => playing, runRangeFor: () => SECTION });
  expect(reading()).toBe("3 / 5");
  // The range the buffering underline shows.
  expect(document.querySelectorAll("[data-segment]")).toHaveLength(5);
  // Before the playhead: the unit the part starts at.
  view.unmount();
  renderCounter({ runRangeFor: () => SECTION });
  expect(reading()).toBe("1 / 5");
});

it("the counter is named for assistive technology", () => {
  const playing = at(6);
  renderCounter({ progressFor: () => playing });
  expect(screen.getByRole("img", { name: "Sentence 7 of 23" })).toBe(counter());
});

it("a run with no units has no counter", () => {
  renderCounter({ unitsFor: () => [] });
  expect(screen.queryByRole("img")).toBeNull();
});
