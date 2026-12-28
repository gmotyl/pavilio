/**
 * How the host wires the autoplay region: what it asks before it reports a
 * transport step, and what a mount leaves alone. The rules themselves are
 * tested in `speechHostAutoplay.test.ts`.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endCurrentUnit,
  endRun,
  languageFor,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  unitsOf,
  unlocks,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import type { TransportStep } from "../speechHostTypes";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { type AnswerWaitingPort, type SpeechRunEvent, useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

/** A port that notes each press, and how often the element was unlocked before it was asked. */
function notingPort(
  answers: { back: TransportStep; forward: TransportStep } = { back: "none", forward: "moved" },
): { port: AnswerWaitingPort; asked: string[] } {
  const asked: string[] = [];
  const note = (direction: "back" | "forward") => (sessionId: string): TransportStep => {
    asked.push(`${direction} ${sessionId}, unlocked ${unlocks.length}`);
    return answers[direction];
  };
  const port: AnswerWaitingPort = {
    transport: () => {},
    transportBack: note("back"),
    transportForward: note("forward"),
    snapshot: () => ({ waiting: false, pending: false }),
  };
  return { port, asked };
}

describe("useSpeechHost — the autoplay wiring", () => {
  beforeEach(resetSpeechHarness);

  const mount = (answerWaiting: AnswerWaitingPort) =>
    renderHook(() =>
      useSpeechHost({ voiceFor: () => DEFAULT_SPEECH_VOICE, languageFor, answerWaiting }),
    );

  it("asks the port once for a press with nowhere to go, which unlocks nothing", async () => {
    const { port, asked } = notingPort();
    const { result } = mount(port);
    await emitUtterance("cell-a", "a-1", response(1));

    await settle(() => result.current.onPrevious("cell-a"));
    await settle(() => result.current.onNext("cell-a"));
    expect(asked).toEqual(["back cell-a, unlocked 0", "forward cell-a, unlocked 0"]);
    expect(unlocks).toHaveLength(0);
    expect(result.current.queueFor("cell-a").cursor).toBe(0);
  });

  it.each([
    ["onPrevious", "back"],
    ["onNext", "forward"],
  ] as const)("%s asks the port before it unlocks", async (press, direction) => {
    // A wave step: the one press that unlocks with a single answer in hand.
    const { port, asked } = notingPort({ back: "offWave", forward: "ontoWave" });
    const { result } = mount(port);
    await emitUtterance("cell-a", "a-1", response(1));

    await settle(() => result.current[press]("cell-a"));
    expect(asked).toEqual([`${direction} cell-a, unlocked 0`]);
    expect(unlocks).toHaveLength(1);
  });

  it("an answer behind a cursor parked in the history takes its turn once the cursor is back", async () => {
    const { result } = mount(storeAnswerWaiting);
    for (const sessionId of ["cell-a", "cell-b"]) {
      await settle(() => {
        result.current.cycleSpeechMode(sessionId); // armed
        result.current.cycleSpeechMode(sessionId); // autoplay
      });
    }
    await emitUtterance("cell-a", "a-1", response(1, "First"));
    await endCurrentUnit();
    await emitUtterance("cell-a", "a-2", response(1, "Second"));
    await settle(() => result.current.onPrevious("cell-a"));
    await emitUtterance("cell-a", "a-3", response(1, "Third"));
    await emitUtterance("cell-b", "b-1", response(1, "Other"));
    await settle(() => result.current.onNext("cell-a"));
    await endRun();

    expect(played).toEqual(
      ["First", "Second", "Other", "Third"].map((word) => `blob:${unitsOf(response(1, word))[0]}`),
    );
  });

  it("a development double mount speaks each autoplay answer once", async () => {
    const events: SpeechRunEvent[] = [];
    const { result } = renderHook(
      () =>
        useSpeechHost({
          voiceFor: () => DEFAULT_SPEECH_VOICE,
          languageFor,
          answerWaiting: storeAnswerWaiting,
          onRunChange: (event) => events.push(event),
        }),
      { reactStrictMode: true },
    );
    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "a-1", response(1, "First"));
    await emitUtterance("cell-a", "a-2", response(1, "Second"));
    await endRun();

    expect(played).toEqual(
      ["First", "Second"].map((word) => `blob:${unitsOf(response(1, word))[0]}`),
    );
    const start = { type: "start", sessionId: "cell-a" };
    expect(events).toEqual([start, start, { type: "end" }]);
  });
});
