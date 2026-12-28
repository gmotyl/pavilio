import { expect, it } from "vitest";
import { unitInSplit } from "../runUnit";
import type { SpeechUnit } from "../types";

const unit = (block: number, text: string, source = `block ${block}`): SpeechUnit => ({
  text,
  chars: text.length,
  source,
  block,
});

const RUN = [unit(0, "a b"), unit(1, "c"), unit(1, "d e"), unit(1, "f"), unit(2, "g")];

it("a split is its own", () => {
  expect(RUN.map((_, i) => unitInSplit(RUN, RUN, i))).toEqual([0, 1, 2, 3, 4]);
});

it("finds the unit that starts where the run's does, and none after another cut in the block", () => {
  const shown = [unit(0, "a"), unit(0, "b"), unit(1, "c"), unit(1, "d"), unit(1, "e f"), unit(2, "g")];
  expect(RUN.map((_, i) => unitInSplit(shown, RUN, i))).toEqual([0, 2, 3, null, 5]);
});

it("finds none in a block that is not the run's, nor past the end of one", () => {
  expect(unitInSplit([unit(0, "a b", "other")], RUN, 0)).toBeNull();
  expect(unitInSplit([unit(1, "c"), unit(2, "g")], RUN, 2)).toBeNull();
  expect(unitInSplit(RUN, RUN.slice(), 9)).toBeNull();
});
