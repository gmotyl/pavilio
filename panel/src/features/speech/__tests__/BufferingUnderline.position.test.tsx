/** The buffering underline's name: the playing unit within the run's part, the one place the sentence position is told. */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { SpeechHost } from "../speechHostTypes";
import { BufferingUnderline } from "../SpeechTransport";
import { makeSpeech } from "./speech.harness";

const KEY = "cell-a";
const UNITS = Array.from({ length: 23 }, (_, i) => ({ text: `Sentence ${i}.`, chars: 11, source: `Sentence ${i}.` }));
/** The 80/20 section of the 23 units: the last five. */
const SECTION = { from: 18, to: 23 };
const at = (unitIndex: number) => ({ unitIndex, unitTime: 0, unitDuration: 2 });

function renderUnderline(run: Partial<SpeechHost>) {
  const speech = makeSpeech({ unitsFor: () => UNITS, ...run });
  return render(<BufferingUnderline speechKey={KEY} speech={speech} voice="a-voice" />);
}
const underline = () => screen.getByTestId(`speech-player-scrubber-${KEY}`);

it("the underline is one image named by the playing sentence and the part's total", () => {
  const playing = at(6);
  renderUnderline({ progressFor: () => playing });
  expect(screen.getByRole("img", { name: "Sentence 7 of 23" })).toBe(underline());
  // One name for the lot: no block is an item of its own.
  expect(screen.getAllByRole("img")).toHaveLength(1);
});

it("the name counts within the run's part", () => {
  const playing = at(20);
  const view = renderUnderline({ progressFor: () => playing, runRangeFor: () => SECTION });
  expect(underline()).toHaveAccessibleName("Sentence 3 of 5");
  expect(document.querySelectorAll("[data-segment]")).toHaveLength(5);
  // Before the playhead: the unit the part starts at.
  view.unmount();
  renderUnderline({ runRangeFor: () => SECTION });
  expect(underline()).toHaveAccessibleName("Sentence 1 of 5");
});

it("an underline with no units is no image", () => {
  renderUnderline({ unitsFor: () => [] });
  expect(screen.queryByRole("img")).toBeNull();
  expect(underline()).toHaveAttribute("aria-hidden", "true");
});
