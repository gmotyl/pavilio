/**
 * The order in which the host reports one commit to the machine. The order is
 * a rule of its own (warming before promotion, the autoplay turn before the
 * voice's end), and it holds only through where each effect, and each hook
 * holding effects, stands in `useSpeechHost`.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  languageFor,
  pageCacheMock,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  useWebSocketMock,
} from "./speech.harness";

const events = vi.hoisted(() => [] as string[]);

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
// The real store, with every event the host hands it noted.
vi.mock("../speechHostStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../speechHostStore")>();
  return {
    createSpeechHostStore: (...args: Parameters<typeof actual.createSpeechHostStore>) => {
      const store = actual.createSpeechHostStore(...args);
      return {
        ...store,
        dispatch: (event: Parameters<typeof store.dispatch>[0]) => {
          events.push(event.type);
          store.dispatch(event);
        },
      };
    },
  };
});

import { useSpeechHost } from "../useSpeechHost";
import { DEFAULT_SPEECH_VOICE } from "../voices";
import { storeAnswerWaiting } from "./answerWaitingPort";

const mount = () =>
  renderHook(() =>
    useSpeechHost({
      voiceFor: () => DEFAULT_SPEECH_VOICE,
      languageFor,
      answerWaiting: storeAnswerWaiting,
    }),
  );

describe("useSpeechHost — the effect order", () => {
  beforeEach(() => {
    resetSpeechHarness();
    events.length = 0;
  });

  it("a mount releases, warms, promotes, then asks autoplay, the silence and the pause", () => {
    const { unmount } = mount();
    expect(events).toEqual([
      "workReleased",
      "warmingPass",
      "cellLookedAt",
      "autoplayCellsChanged",
      "autoplayTurn",
      "silenceChecked",
      "pausedChanged",
    ]);

    events.length = 0;
    unmount();
    expect(events).toEqual(["unmounted"]);
  });

  it("an arrival in a paused autoplay cell checks the held run between promotion and the turn", async () => {
    const { result } = mount();
    await settle(() => {
      result.current.cycleSpeechMode("cell-a"); // armed
      result.current.cycleSpeechMode("cell-a"); // autoplay
    });
    await emitUtterance("cell-a", "a-1", response(3, "First"));
    await settle(() => result.current.onPause("cell-a"));
    expect(result.current.pausedSessionId).toBe("cell-a");

    events.length = 0;
    await emitUtterance("cell-a", "a-2", response(3, "Second"));

    expect(events.slice(0, 5)).toEqual([
      "workReleased",
      "warmingPass",
      "cellLookedAt",
      "heldRunChecked",
      "autoplayTurn",
    ]);
  });
});
