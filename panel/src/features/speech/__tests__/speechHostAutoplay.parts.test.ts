/**
 * Autoplay speaks the part chosen on Settings: the machine names it, and the
 * host reads the setting for each turn it asks for.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endCurrentUnit,
  endRun,
  languageFor,
  played,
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
import type { RunPart } from "../runPart";
import type { AutoplayCell } from "../speechHostAutoplay";
import { initialFacts, step } from "../speechHostMachine";
import { useSpeechHost } from "../useSpeechHost";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const answer = (word: string) => `${word} one.\n\n${word} two.\n\n## 80/20\n\n${word} short.\n\n${word} done.`;
/** What is played for units `from` to `to` of a text. */
const urls = (text: string, from = 0, to?: number) =>
  unitsOf(text).slice(from, to).map((unit) => `blob:${unit}`);
const SECTION = 2;

describe("the machine's autoplay turn", () => {
  it.each<RunPart>(["section", "body", "whole"])(
    "an autoplay turn asks for the configured part: %s",
    (part) => {
      const empty: AutoplayCell = { sessionId: "cell-a", owed: [], underId: null, heardIds: new Set() };
      const owing: AutoplayCell = { ...empty, owed: [{ id: "a-1", at: 1 }], underId: "a-1" };
      const { facts } = step(initialFacts, { type: "autoplayCellsChanged", cells: [empty] });
      const turn = step(facts, { type: "autoplayTurn", cells: [owing], unlocked: true, part });
      expect(turn.effects).toEqual([
        { type: "speak", sessionId: "cell-a", utteranceId: "a-1", part },
      ]);
    },
  );
});

describe("the host's autoplay turn", () => {
  beforeEach(resetSpeechHarness);

  /** A host with `cell-a` in autoplay. */
  async function autoplaying() {
    const { result } = renderHook(() =>
      useSpeechHost({
        voiceFor: () => DEFAULT_SPEECH_VOICE,
        languageFor,
        answerWaiting: storeAnswerWaiting,
      }),
    );
    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    return result;
  }

  it("speaks only the 80/20 section by default, and the answer is heard", async () => {
    const result = await autoplaying();
    await emitUtterance("cell-a", "a-1", answer("First"));
    await endRun();

    expect(played).toEqual(urls(answer("First"), SECTION));
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });

  it("autoplay speaks a sectionless answer whole", async () => {
    await autoplaying();
    // As the question hook sends one: prose, the question, its options.
    const question = "Two ways to do it.\n\nWhich one?\n\n1: Fast.\n2: Safe.";
    await emitUtterance("cell-a", "q-1", question);
    await endRun();

    expect(played).toEqual(urls(question));
  });

  it("a setting change applies to the next autoplay turn", async () => {
    await autoplaying();
    await emitUtterance("cell-a", "a-1", answer("First"));
    // Queued before the change: its turn is still to come.
    await emitUtterance("cell-a", "a-2", answer("Second"));
    await settle(() => writePreference(preferences.speechAutoplayPart, "whole"));
    await endCurrentUnit();
    await endCurrentUnit();
    expect(played).toEqual([...urls(answer("First"), SECTION), ...urls(answer("Second"), 0, 1)]);
    await endRun();

    expect(played).toEqual([...urls(answer("First"), SECTION), ...urls(answer("Second"))]);
  });
});
