/**
 * The unit steps and the buffering underline keep to the units of the run's
 * part, whatever else the answer holds.
 */
import { render, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpeech, resetSpeechHarness, selectSynth, synthMock } from "./speech.harness";

vi.mock("../synth", () => synthMock());

import { playPressCount } from "../playPresses";
import { createPreparations } from "../preparations";
import { partRange, type RunPart, type UnitRange } from "../runPart";
import { createSpeechHostStore } from "../speechHostStore";
import { BufferingUnderline } from "../SpeechTransport";
import type { Utterance } from "../types";
import { useTransportControls } from "../useTransportControls";
import { useUnitSteps } from "../useUnitSteps";
import { emptyUtteranceQueue } from "../utteranceQueue";

const ANSWER: Utterance = {
  id: "a-1",
  sessionId: "cell-a",
  text: "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.\n\nDone.",
  at: 1,
};
const OLDER: Utterance = { ...ANSWER, id: "a-0" };
const preparations = createPreparations();
preparations.prepare(OLDER, "en");
const PREPARED = preparations.prepare(ANSWER, "en");
const BODY = partRange(PREPARED, "body");
const SECTION = partRange(PREPARED, "section");

/** A host with a run over `range`, the playhead in `unitIndex`. */
function speechAt(range: UnitRange | null, unitIndex: number | null) {
  const progress = unitIndex === null ? null : { unitIndex, unitTime: 0, unitDuration: 2 };
  return makeSpeech({
    stateFor: () => "speaking",
    unitsFor: () => PREPARED.units,
    progressFor: () => progress,
    runRangeFor: () => range,
  });
}

beforeEach(resetSpeechHarness);

describe("unit steps over a run's part", () => {
  const stepsAt = (range: UnitRange | null, unit: number | null) => {
    const { canPrevUnit, canNextUnit } = renderHook(() =>
      useUnitSteps(speechAt(range, unit), "cell-a", "voice"),
    ).result.current;
    return { canPrevUnit, canNextUnit };
  };

  it("unit steps stop at the ends of the run's range", () => {
    expect(PREPARED.units).toHaveLength(5);
    expect(stepsAt(BODY, 0)).toEqual({ canPrevUnit: false, canNextUnit: true });
    expect(stepsAt(BODY, 2)).toEqual({ canPrevUnit: true, canNextUnit: false });
    expect(stepsAt(SECTION, 3)).toEqual({ canPrevUnit: false, canNextUnit: true });
    expect(stepsAt(SECTION, 4)).toEqual({ canPrevUnit: true, canNextUnit: false });
    // Before the playhead is known, a run is at its own first unit.
    expect(stepsAt(SECTION, null)).toEqual({ canPrevUnit: false, canNextUnit: true });
    // Its own, not the answer's: the last unit alone has no neighbour.
    expect(stepsAt({ from: 4, to: 5 }, null)).toEqual({ canPrevUnit: false, canNextUnit: false });
    // With no run, the whole answer.
    expect(stepsAt(null, null)).toEqual({ canPrevUnit: false, canNextUnit: true });
  });

  /**
   * The host's presses on cell-a, which shows `a-1`, over a live run of `part`,
   * the playhead in `unitIndex`. The run is of that answer unless `runOf` differs.
   */
  function pressesDuring(
    part: RunPart,
    unitIndex: number,
    runOf: { sessionId?: string; utteranceId?: string } = {},
  ) {
    const store = createSpeechHostStore();
    const starts: Array<Record<"sessionId" | "utteranceId", string> & UnitRange & { fromUnit: number }> =
      [];
    store.connect(
      (effect) => {
        if (effect.type !== "startPlayback") return;
        const { sessionId, utteranceId, from, to, fromUnit } = effect;
        starts.push({ sessionId, utteranceId, from, to, fromUnit });
      },
      () => {},
    );
    store.dispatch({
      type: "playRequested",
      sessionId: "cell-a",
      utteranceId: "a-1",
      ...runOf,
      part,
      range: partRange(PREPARED, part),
      fromUnit: unitIndex,
    });
    starts.length = 0;
    const speakUtterance = vi.fn();
    const unlock = vi.fn();
    type Input = Parameters<typeof useTransportControls>[0];
    const queue = { ...emptyUtteranceQueue, current: ANSWER, previous: [OLDER] };
    const { result } = renderHook(() =>
      useTransportControls({
        channel: { queueFor: () => queue } as Partial<Input["channel"]> as Input["channel"],
        player: { unlock } as Partial<Input["player"]> as Input["player"],
        answerWaitingRef: { current: null } as unknown as Input["answerWaitingRef"],
        languageOf: () => "en",
        preparations,
        runProgressFor: () => ({ unitIndex, unitTime: 0, unitDuration: null }),
        speak: () => {},
        speakDocument: () => {},
        speakUtterance,
        store,
      }),
    );
    return { controls: result.current, speakUtterance, starts, store, unlock };
  }

  it("a step past an end of the run's range starts nothing", () => {
    const body = pressesDuring("body", 2);
    body.controls.onNextUnit("cell-a");
    expect(body.starts).toEqual([]);

    const section = pressesDuring("section", 3);
    section.controls.onPrevUnit("cell-a");
    expect(section.starts).toEqual([]);
  });

  it("a step inside the range goes on with the run's part", () => {
    const { controls, starts, store } = pressesDuring("body", 1);
    controls.onNextUnit("cell-a");
    expect(starts).toEqual([{ sessionId: "cell-a", utteranceId: "a-1", ...BODY, fromUnit: 2 }]);
    expect(store.facts().run.current?.part).toBe("body");
  });

  it("a step of a run is a play press, and spends its gesture on the element", () => {
    const { controls, unlock } = pressesDuring("body", 1);
    const before = playPressCount("cell-a");
    controls.onNextUnit("cell-a");
    expect(playPressCount("cell-a")).toBe(before + 1);
    expect(unlock).toHaveBeenCalledTimes(1);
  });

  it("a run of another answer in the cell is stepped, in its own part", () => {
    const { controls, starts, store } = pressesDuring("body", 1, { utteranceId: "a-0" });
    controls.onNextUnit("cell-a");
    expect(starts).toEqual([{ sessionId: "cell-a", utteranceId: "a-0", ...BODY, fromUnit: 2 }]);
    expect(store.facts().run.current?.part).toBe("body");
  });

  it("a run of another cell lends the step neither its part nor its range", () => {
    const { controls, speakUtterance } = pressesDuring("body", 2, { sessionId: "cell-b" });
    controls.onNextUnit("cell-a");
    expect(speakUtterance.mock.calls).toEqual([["cell-a", ANSWER, "whole", 3]]);
  });
});

describe("the underline over a run's part", () => {
  const blocks = (range: UnitRange | null, unit: number) => {
    const { container } = render(
      createElement(BufferingUnderline, {
        speechKey: "cell-a",
        speech: speechAt(range, unit),
        voice: "voice",
      }),
    );
    const found = [...container.querySelectorAll<HTMLElement>("[data-segment]")];
    return found.map((el) => ({ state: el.dataset.segment, width: el.style.width, title: el.title }));
  };

  it("the underline shows only the run's units", () => {
    selectSynth("simple", "never");
    expect(blocks(BODY, 1).map(({ state }) => state)).toEqual(["played", "playing", "cold"]);
    expect(blocks(SECTION, 4)).toEqual([
      { state: "played", width: "50%", title: "Unit 1 of 2" },
      { state: "playing", width: "50%", title: "Unit 2 of 2" },
    ]);
    expect(blocks(null, 0)).toHaveLength(5);
  });
});
