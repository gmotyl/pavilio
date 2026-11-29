/**
 * Unit steps — `onNextUnit` / `onPrevUnit` — seen from the host.
 *
 * A step is a jump to the neighbouring unit of the utterance under the cursor,
 * so it travels the same path as `onJumpToUnit`: `unlock()`, the outgoing run
 * stamped superseded, a sound even for a cell that never spoke in this tab.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  languageFor,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { voiceForSession } from "../../terminal/sessionVoice";
import { docSpeechKey } from "../docKey";
import { useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

const PAGE = docSpeechKey("p/wiki/page.md");

function renderHost() {
  return renderHook(() =>
    useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
  ).result;
}

beforeEach(() => {
  resetSpeechHarness();
});

describe("useSpeechHost unit steps", () => {
  it("next unit plays the following unit of the answer under the cursor", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const before = played.length;

    await settle(() => result.current.onNextUnit("cell-a"));

    expect(played.slice(before)).toEqual([`blob:${units[2]}`]);
    // The superseded run must not leave the cell marked heard.
    await settle(() => result.current.onStop("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("ready");
  });

  it("next unit from pause plays the following unit", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    await settle(() => result.current.onPause("cell-a"));
    expect(result.current.stateFor("cell-a")).toBe("paused");
    const before = played.length;

    await settle(() => result.current.onNextUnit("cell-a"));

    expect(played.slice(before)).toEqual([`blob:${units[2]}`]);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
  });

  it("next unit on a cell that never spoke makes a sound", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    expect(played).toEqual([]);

    await settle(() => result.current.onNextUnit("cell-a"));

    expect(played).toEqual([`blob:${units[1]}`]);
  });

  it("previous unit plays the preceding unit", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    const before = played.length;

    await settle(() => result.current.onPrevUnit("cell-a"));

    expect(played.slice(before)).toEqual([`blob:${units[1]}`]);
  });

  it("unit steps clamp at the first and last unit", async () => {
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(3));

    // Idle at unit 0: stepping back has nowhere to go.
    await settle(() => result.current.onPrevUnit("cell-a"));
    expect(played).toEqual([]);

    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    const before = played.length;
    await settle(() => result.current.onNextUnit("cell-a"));
    expect(played.length).toBe(before);
    expect(result.current.progressFor("cell-a")?.unitIndex).toBe(2);
  });

  it("a unit step on a doc key restarts the page at the neighbouring unit", async () => {
    const text = response(4, "Page");
    const units = unitsOf(text);
    const result = renderHost();
    await settle(() => result.current.speakDocument({ key: PAGE, text, startUnit: 1 }));
    const before = played.length;

    await settle(() => result.current.onNextUnit(PAGE));
    expect(played.slice(before)).toEqual([`blob:${units[2]}`]);

    await settle(() => result.current.onPrevUnit(PAGE));
    expect(played[played.length - 1]).toBe(`blob:${units[1]}`);
  });
});
