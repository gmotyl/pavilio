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
import { useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

const TEXT = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.";
const UNITS = unitsOf(TEXT);
const urls = (from: number, to: number) => UNITS.slice(from, to).map((text) => `blob:${text}`);

async function renderWithAnswer() {
  const { result } = renderHook(() =>
    useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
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

  it("a section run starts at the heading, and the answer is heard at its last unit", async () => {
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

  it("the play control and a jump into an answer speak to its last unit", async () => {
    const result = await renderWithAnswer();
    await settle(() => result.current.onSpeak("cell-a"));
    await endRun();
    expect(played).toEqual(urls(0, 5));

    played.length = 0;
    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    await endRun();
    expect(played).toEqual(urls(2, 5));
  });
});
