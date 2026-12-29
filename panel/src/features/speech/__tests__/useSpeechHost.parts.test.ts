/**
 * A run of one part through the real host and player: what is spoken, what is
 * synthesized for it, and what is heard at its end.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endCurrentUnit,
  endRun,
  languageFor,
  played,
  requestedTexts,
  resetSpeechHarness,
  settle,
  synth,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

/** The host's own way to start a part, as it hands it to its controls. */
const host = vi.hoisted(() => ({
  speak: (_sessionId: string, _part: "body" | "section" | "whole"): void => {},
  unlock: (): void => {},
}));
vi.mock("../useTransportControls", async (importActual) => {
  const actual = await importActual<typeof import("../useTransportControls")>();
  return {
    useTransportControls: (input: Parameters<typeof actual.useTransportControls>[0]) => {
      host.speak = input.speak;
      host.unlock = input.player.unlock;
      return actual.useTransportControls(input);
    },
  };
});

import { voiceForSession } from "../../terminal/sessionVoice";
import type { SpeechRunEvent } from "../speechHostTypes";
import { useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

const TEXT = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.\n\nDone.";
const UNITS = unitsOf(TEXT);
const urls = (from: number, to: number) => UNITS.slice(from, to).map((text) => `blob:${text}`);

async function renderWithAnswer(onRunChange?: (event: SpeechRunEvent) => void) {
  const { result } = renderHook(() =>
    useSpeechHost({
      voiceFor: voiceForSession,
      languageFor,
      answerWaiting: storeAnswerWaiting,
      onRunChange,
    }),
  );
  await emitUtterance("cell-a", "a-1", TEXT);
  // The press a start comes with: unlocking later would replay the unit in the element.
  await settle(() => host.unlock());
  return result;
}

beforeEach(resetSpeechHarness);

describe("useSpeechHost runs of one part", () => {
  it("a body run speaks and synthesizes no section unit, and the answer is heard", async () => {
    const result = await renderWithAnswer();
    await settle(() => host.speak("cell-a", "body"));
    expect(result.current.runRangeFor("cell-a")).toEqual({ from: 0, to: 3 });
    await endRun();

    expect(played).toEqual(urls(0, 3));
    expect(requestedTexts()).toEqual(UNITS.slice(0, 3));
    expect(result.current.stateFor("cell-a")).toBe("heard");
    expect(result.current.runRangeFor("cell-a")).toBeNull();
  });

  it("a section run starts under the heading, and the answer is heard at its last unit", async () => {
    const result = await renderWithAnswer();
    await settle(() => host.speak("cell-a", "section"));
    await endCurrentUnit();
    expect(result.current.stateFor("cell-a")).toBe("speaking");
    await endCurrentUnit();

    expect(played).toEqual(urls(3, 5));
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });

  it("a stepped body run still ends before the section", async () => {
    const result = await renderWithAnswer();
    await settle(() => host.speak("cell-a", "body"));
    await settle(() => result.current.onNextUnit("cell-a"));
    await settle(() => result.current.onNextUnit("cell-a"));
    await settle(() => result.current.onNextUnit("cell-a"));
    expect(played).toEqual(urls(0, 3));
    await endRun();

    expect(played).toEqual(urls(0, 3));
    expect(result.current.stateFor("cell-a")).toBe("heard");
  });

  it("a stopped section run is not heard", async () => {
    const result = await renderWithAnswer();
    await settle(() => host.speak("cell-a", "section"));
    await settle(() => result.current.onStop("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("ready");
  });

  it("a play that names no part speaks the body", async () => {
    const result = await renderWithAnswer();
    await settle(() => result.current.onSpeak("cell-a"));
    await endRun();
    expect(played).toEqual(urls(0, 3));
  });

  it("a jump into an answer speaks to its last unit", async () => {
    const result = await renderWithAnswer();
    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    await endRun();
    expect(played).toEqual(urls(2, 5));
  });
});

describe("useSpeechHost: a seek back across a unit boundary", () => {
  const BODY = { from: 0, to: 3 };

  /** A body run in its second unit, sought back into the first. */
  async function seekInBodyRun({ paused = false } = {}) {
    const events: SpeechRunEvent[] = [];
    const result = await renderWithAnswer((event) => events.push(event));
    await settle(() => host.speak("cell-a", "body"));
    await endCurrentUnit();
    // Another cell's answer, waiting for the voice to be free.
    await settle(() => {
      result.current.cycleSpeechMode("cell-b"); // armed
      result.current.cycleSpeechMode("cell-b"); // autoplay
    });
    await emitUtterance("cell-b", "b-1", "Other.");
    if (paused) await settle(() => result.current.onPause("cell-a"));
    await settle(() => result.current.onSeekBackward(10));
    return { result, events };
  }

  describe.each([
    ["while speaking", false],
    ["while paused", true],
  ])("%s", (_when, paused) => {
    it("keeps the run: nothing is heard and no queued answer starts", async () => {
      const { result, events } = await seekInBodyRun({ paused });

      expect(played).toEqual([...urls(0, 2), ...urls(0, 1)]);
      expect(result.current.stateFor("cell-a")).toBe("speaking");
      expect(result.current.heardFor("cell-a").size).toBe(0);
      expect(result.current.runRangeFor("cell-a")).toEqual(BODY);
      expect(events.filter(({ type }) => type === "start" || type === "end")).toEqual([
        { type: "start", sessionId: "cell-a" },
      ]);
    });

    it("the run ends before the section, is heard once, and then the queued answer speaks", async () => {
      const { result, events } = await seekInBodyRun({ paused });
      await endCurrentUnit();
      await endCurrentUnit();
      expect(result.current.heardFor("cell-a").size).toBe(0);
      await endRun();

      expect(played).toEqual([...urls(0, 2), ...urls(0, 3), "blob:Other."]);
      expect([...result.current.heardFor("cell-a")]).toEqual(["a-1"]);
      expect(events.filter(({ type }) => type === "start" || type === "end")).toEqual([
        { type: "start", sessionId: "cell-a" },
        { type: "start", sessionId: "cell-b" },
        { type: "end" },
      ]);
    });

    it("a unit step afterwards goes on with the run's part", async () => {
      const { result } = await seekInBodyRun({ paused });
      await settle(() => result.current.onNextUnit("cell-a"));
      expect(result.current.runRangeFor("cell-a")).toEqual(BODY);
      await settle(() => result.current.onNextUnit("cell-a"));
      await settle(() => result.current.onNextUnit("cell-a"));

      expect(played).toEqual([...urls(0, 2), ...urls(0, 3)]);
      expect(result.current.heardFor("cell-a").size).toBe(0);
    });

    it("a stop afterwards leaves the answer unheard", async () => {
      const { result } = await seekInBodyRun({ paused });
      await settle(() => result.current.onStop("cell-a"));

      expect(result.current.stateFor("cell-a")).toBe("ready");
      expect(result.current.heardFor("cell-a").size).toBe(0);
    });
  });

  it("a second seek keeps the run too", async () => {
    const { result } = await seekInBodyRun();
    await endCurrentUnit();
    await settle(() => result.current.onSeekBackward(10));
    expect(result.current.heardFor("cell-a").size).toBe(0);
    await endCurrentUnit();
    await endCurrentUnit();
    expect(result.current.heardFor("cell-a").size).toBe(0);
    await endCurrentUnit();
    expect([...result.current.heardFor("cell-a")]).toEqual(["a-1"]);
  });

  it("a seek made while the next unit is synthesizing keeps the run", async () => {
    synth.hold("Three.");
    const { result } = await seekInBodyRun();
    // Two units end, and the run waits on the third, which is held.
    await endCurrentUnit();
    await endCurrentUnit();
    await settle(() => result.current.onSeekBackward(10));
    await settle(() => synth.release("Three."));
    expect(result.current.heardFor("cell-a").size).toBe(0);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
    await endRun();

    expect(played).toEqual([...urls(0, 2), ...urls(0, 2), ...urls(0, 3), "blob:Other."]);
    expect([...result.current.heardFor("cell-a")]).toEqual(["a-1"]);
  });
});
