/**
 * Arming prepares the part chosen on Settings: which units are requested ahead
 * of a click, and that a run over other units still plays.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endRun,
  languageFor,
  played,
  requestedTexts,
  resetSpeechHarness,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { preferences } from "../../../preferences/declarations";
import { writePreference } from "../../../preferences/store";
import { prepare } from "../prepare";
import { partRange, type RunPart } from "../runPart";
import { initialFacts, step } from "../speechHostMachine";
import { useSpeechHost } from "../useSpeechHost";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const ANSWER = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.";
const ALL = unitsOf(ANSWER);
const [ONE, TWO, THREE, HEADING, SHORT] = ALL;

const setPart = (part: RunPart) =>
  settle(() => writePreference(preferences.speechArmPreloadPart, part));

/** A host with `cell-a` armed, which then receives `text`. */
async function armedWith(text: string) {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
    }),
  );
  await settle(() => result.current.cycleSpeechMode("cell-a"));
  await emitUtterance("cell-a", "a-1", text);
  return result;
}

describe("the part an armed cell prepares", () => {
  beforeEach(resetSpeechHarness);

  it("whole preloads every unit", async () => {
    // The default: nothing is stored.
    await armedWith(ANSWER);
    expect(requestedTexts()).toEqual(ALL);
  });

  it("section preloads unit 0 and the section's units", async () => {
    await setPart("section");
    await armedWith(ANSWER);
    expect(requestedTexts()).toEqual([ONE, HEADING, SHORT]);
  });

  it("body preloads the units before the section", async () => {
    await setPart("body");
    await armedWith(ANSWER);
    expect(requestedTexts()).toEqual([ONE, TWO, THREE]);
  });

  it.each<[RunPart, string, string]>([
    ["section", "no section", "One.\n\nTwo.\n\nThree."],
    ["body", "no section", "One.\n\nTwo.\n\nThree."],
    ["body", "no body", "## 80/20\n\nShort."],
  ])("a missing part preloads every unit: %s, %s", async (part, _lacks, text) => {
    await setPart(part);
    await armedWith(text);
    expect(requestedTexts()).toEqual(unitsOf(text));
  });

  it("a run over units that were not preloaded synthesizes them and plays to its end", async () => {
    await setPart("section");
    const result = await armedWith(ANSWER);
    await settle(() => result.current.onSpeak("cell-a"));
    // Ahead of the playhead: the first unit is still the one playing.
    expect(played).toEqual([`blob:${ONE}`]);
    expect(requestedTexts()).toEqual([ONE, HEADING, SHORT, TWO, THREE]);
    await endRun();

    expect(played).toEqual([ONE, TWO, THREE].map((unit) => `blob:${unit}`));
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });

  it("a changed setting reaches a waiting answer at the next pass, not on its own", async () => {
    await setPart("section");
    await armedWith(ANSWER);
    await setPart("body");
    expect(requestedTexts()).toEqual([ONE, HEADING, SHORT]);

    await emitUtterance("cell-b", "b-1", "Other.");
    expect(requestedTexts()).toEqual([ONE, HEADING, SHORT, "Other.", TWO, THREE]);
  });

  it("no unit is preloaded twice, whatever the part of a later pass", () => {
    // On the machine's effects: the synthesizer's cache would hide a repeat.
    const prepared = prepare(ANSWER, { language: "en" });
    let facts = initialFacts;
    const unitsAskedFor = (part: RunPart) => {
      const result = step(facts, {
        type: "warmingPass",
        entries: [
          {
            utteranceId: "a-1", sessionId: "cell-a", at: 1, mode: "armed", newest: true, heard: false,
            unitCount: prepared.units.length, preloadRange: partRange(prepared, part),
          },
        ],
      });
      facts = result.facts;
      return result.effects.flatMap((effect) => (effect.type === "synthesize" ? [effect.unit] : []));
    };
    expect(unitsAskedFor("section")).toEqual([0, 3, 4]);
    expect(unitsAskedFor("section")).toEqual([]);
    expect(unitsAskedFor("body")).toEqual([1, 2]);
    expect(unitsAskedFor("whole")).toEqual([]);
  });
});
