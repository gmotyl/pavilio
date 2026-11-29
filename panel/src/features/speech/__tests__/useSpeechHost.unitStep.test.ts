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
  drain,
  emitUtterance,
  languageFor,
  pageCache,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  unlocks,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { voiceForSession } from "../../terminal/sessionVoice";
import { docSpeechKey } from "../docKey";
import { useSpeechHost } from "../useSpeechHost";
import { useUnitSteps } from "../useUnitSteps";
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
    // `unlock()` runs once, as for any jump: the step is a user gesture.
    expect(unlocks.length).toBe(1);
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

  it("steps from unit 0 of the cursor's answer while another answer of the cell is speaking", async () => {
    const aText = response(3, "Alpha");
    const bUnits = unitsOf(response(4, "Beta"));
    const result = renderHost();
    await emitUtterance("cell-a", "u-a", aText);
    await settle(() => result.current.onJumpToUnit("cell-a", 2)); // A speaks at unit 2
    await emitUtterance("cell-a", "u-b", response(4, "Beta"));
    // B queues behind A; the answer-step moves the cursor there silently, so A
    // keeps playing at unit 2 while the row now shows B.
    await settle(() => result.current.onNext("cell-a"));
    expect(result.current.unitsFor("cell-a")).toHaveLength(4);
    expect(result.current.progressFor("cell-a")?.unitIndex ?? 0).toBe(0);
    // The buttons are computed for B (4 units, at its first), not A's index 2.
    const steps = renderHook(() => useUnitSteps(result.current, "cell-a", "test-voice")).result.current;
    expect(steps.canPrevUnit).toBe(false);
    expect(steps.canNextUnit).toBe(true);
    const before = played.length;

    await settle(() => result.current.onNextUnit("cell-a"));

    expect(played.slice(before)).toEqual([`blob:${bUnits[1]}`]);
  });

  it("a unit step on a doc key restarts the page at the neighbouring unit", async () => {
    const text = response(4, "Page");
    const units = unitsOf(text);
    const result = renderHost();
    await settle(() => result.current.speakDocument({ key: PAGE, text, startUnit: 1 }));
    const before = played.length;
    const listsBefore = pageCache.loadPageList.mock.calls.length;
    const prunesBefore = pageCache.prunePage.mock.calls.length;

    await settle(() => result.current.onNextUnit(PAGE));
    expect(played.slice(before)).toEqual([`blob:${units[2]}`]);
    // Only `speakDocument` lists and prunes the page's cache (a cell jump
    // does not), so these calls prove the page went the document path, with
    // its own stored text's units.
    expect(pageCache.loadPageList.mock.calls.slice(listsBefore)).toEqual([[PAGE]]);
    await drain();
    const prunes = pageCache.prunePage.mock.calls.slice(prunesBefore);
    expect(prunes.length).toBe(1);
    expect(prunes[0][0]).toBe(PAGE);
    expect(prunes[0][1].map((unit) => unit.text)).toEqual(units);

    await settle(() => result.current.onPrevUnit(PAGE));
    expect(played[played.length - 1]).toBe(`blob:${units[1]}`);
  });
});
