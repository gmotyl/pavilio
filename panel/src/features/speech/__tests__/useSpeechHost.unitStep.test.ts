/**
 * Unit steps — `onNextUnit` / `onPrevUnit` — seen from the host.
 *
 * A step of a run starts it again at the neighbouring unit, in the same part
 * and the same units. A key that is not running steps the utterance under its
 * cursor, as `onJumpToUnit` does. Both spend the gesture (`unlock()`) and
 * supersede the outgoing run.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  elements,
  emitUtterance,
  endCurrentUnit,
  languageFor,
  pageCache,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  setVoiceLanguage,
  settle,
  synth,
  synthMock,
  unlocks,
  unitsOf,
  voicesRequestedFor,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { preferences } from "../../../preferences/declarations";
import { writePreference } from "../../../preferences/store";
import { voiceForSession } from "../../terminal/sessionVoice";
import { docSpeechKey } from "../docKey";
import { prepare } from "../prepare";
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

  it("steps the answer that speaks while the cell shows another of its answers", async () => {
    const alpha = unitsOf(response(3, "Alpha"));
    const result = renderHost();
    await emitUtterance("cell-a", "u-a", response(3, "Alpha"));
    await settle(() => result.current.onJumpToUnit("cell-a", 2));
    await emitUtterance("cell-a", "u-b", response(4, "Beta"));
    // Silent: the cell now shows Beta, and Alpha goes on speaking.
    await settle(() => result.current.onNext("cell-a"));
    expect(result.current.unitsFor("cell-a")).toHaveLength(4);
    const run = { ...result.current, ...result.current.runReadings };
    expect(run.unitsFor("cell-a")).toHaveLength(3);
    const steps = renderHook(() => useUnitSteps(run, "cell-a", "test-voice")).result.current;
    expect(steps).toMatchObject({ canPrevUnit: true, canNextUnit: false });
    const before = played.length;

    await settle(() => result.current.onNextUnit("cell-a"));
    expect(played).toHaveLength(before);
    await settle(() => result.current.onPrevUnit("cell-a"));
    expect(played.slice(before)).toEqual([`blob:${alpha[1]}`]);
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
    expect(result.current.speakingSessionId).toBe(PAGE);
    // The page's Play listed and pruned its cache; a step of that run is no new Play.
    await drain();
    expect(pageCache.loadPageList.mock.calls).toHaveLength(listsBefore);
    expect(pageCache.prunePage.mock.calls).toHaveLength(prunesBefore);

    await settle(() => result.current.onPrevUnit(PAGE));
    expect(played[played.length - 1]).toBe(`blob:${units[1]}`);
  });
});

/*
 * The first sentence is over the unit ceiling in Polish alone ("identyfikator"
 * for "identifier"), so every later unit has another index there.
 */
describe("useSpeechHost unit steps when the language is known only during the run", () => {
  const ID = "0a1b2c3d-0000-4000-8000-000000000000";
  const TEXT = `Ids: ${Array(36).fill(ID).join(" ")}.\n\nTwo.\n\nThree.\n\nFour.`;
  const [EN, PL] = (["en", "pl"] as const).map((language) =>
    prepare(TEXT, { language }).units.map((unit) => unit.text),
  );
  let language: "en" | "pl" | undefined;

  beforeEach(() => {
    language = undefined;
    setVoiceLanguage(() => language);
  });

  /** A host with a run in the provisional split, whose session is then placed. */
  async function placedDuringTheRun() {
    expect([EN.length, PL.length]).toEqual([4, 5]);
    const view = renderHook(() => ({
      host: useSpeechHost({ voiceFor: voiceForSession, languageFor, answerWaiting: storeAnswerWaiting }),
    }));
    const host = () => view.result.current.host;
    await emitUtterance("cell-a", "u-1", TEXT);
    await settle(() => host().onSpeak("cell-a"));
    expect(played.at(-1)).toBe(`blob:${EN[0]}`);
    language = "pl";
    await settle(() => view.rerender());
    expect(host().unitsFor("cell-a").map((unit) => unit.text)).toEqual(PL);
    return host;
  }

  it("every step lands on the neighbouring sentence of the split the run started with", async () => {
    const host = await placedDuringTheRun();
    await settle(() => host().onNextUnit("cell-a"));
    expect(played.at(-1)).toBe(`blob:${EN[1]}`);
    await settle(() => host().onNextUnit("cell-a"));
    expect(played.at(-1)).toBe(`blob:${EN[2]}`);
    await settle(() => host().onPrevUnit("cell-a"));
    expect(played.at(-1)).toBe(`blob:${EN[1]}`);
  });

  it("the run's readings stay in that split, and a fresh start takes the real one", async () => {
    const host = await placedDuringTheRun();
    const read = () => host().runReadings.unitsFor("cell-a").map((unit) => unit.text);
    expect(read()).toEqual(EN);
    await settle(() => host().onNextUnit("cell-a"));
    expect(read()).toEqual(EN);
    expect(host().runReadings.runRangeFor("cell-a")).toEqual({ from: 0, to: EN.length });

    await settle(() => host().onSpeak("cell-a"));
    expect(played.at(-1)).toBe(`blob:${PL[0]}`);
    expect(read()).toEqual(PL);
    await settle(() => host().onNextUnit("cell-a"));
    expect(played.at(-1)).toBe(`blob:${PL[1]}`);
  });

  it("a page's step stays in its split over a voice change, and its next Play does not", async () => {
    language = "en";
    const result = renderHost();
    await settle(() => result.current.speakDocument({ key: PAGE, text: TEXT }));
    language = "pl";
    await settle(() => result.current.onNextUnit(PAGE));
    expect(played.at(-1)).toBe(`blob:${EN[1]}`);
    await settle(() => result.current.speakDocument({ key: PAGE, text: TEXT }));
    expect(played.at(-1)).toBe(`blob:${PL[0]}`);
  });
});

describe("useSpeechHost restart of the unit that speaks, for a voice picked during the run", () => {
  const EMMA = "en-US-EmmaMultilingualNeural";
  const AVA = "en-US-AvaMultilingualNeural";
  const pick = () => writePreference(preferences.speechVoice, { edge: EMMA });

  it("a speaking run starts its unit again, in the voice in effect now, and goes on in it", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const before = played.length;
    const was = voiceForSession("cell-a");
    expect(voicesRequestedFor(units[1]).at(-1)).toBe(was);

    pick();
    await settle(() => result.current.onRestartUnit("cell-a"));

    expect(played.slice(before)).toEqual([`blob:${units[1]}`]);
    expect(voicesRequestedFor(units[1]).at(-1)).toBe(EMMA);
    expect(result.current.progressFor("cell-a")?.unitIndex).toBe(1);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
    // The same run's part goes on, in the new voice.
    await endCurrentUnit();
    expect(played.at(-1)).toBe(`blob:${units[2]}`);
    expect(voicesRequestedFor(units[2]).at(-1)).toBe(EMMA);
  });

  it("the unit restarted is the one the player is on, ahead of the host's mirror of it", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const before = played.length;
    pick();

    // One turn: the player moves on to the next unit, and the pick lands before
    // the render that mirrors the new playhead into the host's readings.
    await act(async () => {
      elements.at(-1)!.dispatchEvent(new Event("ended"));
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      expect(played.slice(before)).toEqual([`blob:${units[2]}`]);
      expect(result.current.runReadings.progressFor("cell-a")?.unitIndex).toBe(1);
      result.current.onRestartUnit("cell-a");
      await drain();
    });

    expect(played.slice(before)).toEqual([`blob:${units[2]}`, `blob:${units[2]}`]);
    expect(voicesRequestedFor(units[2]).at(-1)).toBe(EMMA);
    expect(voicesRequestedFor(units[1])).not.toContain(EMMA);
    expect(result.current.progressFor("cell-a")?.unitIndex).toBe(2);
  });

  it("a held run stays held, and its resume starts the unit again in that voice", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    await settle(() => result.current.onPause("cell-a"));
    const before = played.length;

    pick();
    await settle(() => result.current.onRestartUnit("cell-a"));
    expect(played).toHaveLength(before);
    expect(result.current.stateFor("cell-a")).toBe("paused");

    await settle(() => result.current.onResume("cell-a"));
    expect(played.slice(before)).toEqual([`blob:${units[1]}`]);
    expect(voicesRequestedFor(units[1]).at(-1)).toBe(EMMA);
    expect(result.current.stateFor("cell-a")).toBe("speaking");

    // Once: the next hold of that run resumes the audio in hand, whatever the voice is by then.
    await settle(() => result.current.onPause("cell-a"));
    writePreference(preferences.speechVoice, { edge: AVA });
    await settle(() => result.current.onResume("cell-a"));
    expect(voicesRequestedFor(units[1]).at(-1)).toBe(EMMA);
  });

  it("a restart owed to a held run is not paid by the run after it", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    await settle(() => result.current.onPause("cell-a"));
    pick();
    await settle(() => result.current.onRestartUnit("cell-a"));
    // A step is a new run, in the voice in effect: nothing is owed to it.
    await settle(() => result.current.onNextUnit("cell-a"));
    expect(voicesRequestedFor(units[2]).at(-1)).toBe(EMMA);
    await settle(() => result.current.onPause("cell-a"));
    writePreference(preferences.speechVoice, { edge: AVA });
    await settle(() => result.current.onResume("cell-a"));
    expect(voicesRequestedFor(units[2]).at(-1)).toBe(EMMA);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
  });

  it("a key with no run starts nothing, and cuts off no other cell's run", async () => {
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await emitUtterance("cell-b", "u-2", response(3, "Other"));
    await settle(() => result.current.onRestartUnit("cell-a"));
    expect(played).toEqual([]);
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const before = played.length;
    pick();
    await settle(() => result.current.onRestartUnit("cell-b"));
    expect(played).toHaveLength(before);
    expect(result.current.speakingSessionId).toBe("cell-a");
    expect(result.current.stateFor("cell-b")).not.toBe("speaking");
  });

  it("the voice the run speaks in already restarts nothing", async () => {
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const made = vi.spyOn(URL, "createObjectURL");
    const before = played.length;
    // A pick of the voice in use: the stored value moves, the resolved voice does not.
    writePreference(preferences.speechVoice, { edge: voiceForSession("cell-a") });
    await settle(() => result.current.onRestartUnit("cell-a"));
    expect(played).toHaveLength(before);
    expect(made).not.toHaveBeenCalled();
  });

  it("a held run picked away and back resumes where it stopped", async () => {
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    const was = voiceForSession("cell-a");
    await settle(() => result.current.onPause("cell-a"));
    pick();
    await settle(() => result.current.onRestartUnit("cell-a"));
    writePreference(preferences.speechVoice, { edge: was });
    await settle(() => result.current.onRestartUnit("cell-a"));
    const made = vi.spyOn(URL, "createObjectURL");

    await settle(() => result.current.onResume("cell-a"));
    // The audio in hand goes on: no unit was loaded again.
    expect(made).not.toHaveBeenCalled();
    expect(result.current.stateFor("cell-a")).toBe("speaking");
  });

  it("a run stalled on its first unit asks for it in the voice picked, and plays it once", async () => {
    const units = unitsOf(response(4));
    const result = renderHost();
    await emitUtterance("cell-a", "u-1", response(4));
    synth.hold(units[1]);
    await settle(() => result.current.onJumpToUnit("cell-a", 1));
    expect(result.current.stateFor("cell-a")).toBe("stalled");
    const before = played.length;

    pick();
    await settle(() => result.current.onRestartUnit("cell-a"));
    expect(voicesRequestedFor(units[1]).at(-1)).toBe(EMMA);
    expect(played).toHaveLength(before);
    expect(result.current.stateFor("cell-a")).toBe("stalled");

    await settle(() => synth.release(units[1]));
    expect(played.slice(before)).toEqual([`blob:${units[1]}`]);
    expect(result.current.stateFor("cell-a")).toBe("speaking");
  });

  describe("on a page, whose cached audio is kept by its text whatever the voice", () => {
    const text = response(4, "Page");
    /** The page cache as it is keyed: by the unit's text alone, the first audio kept. */
    function cachePagesByText() {
      const kept = new Map<string, Promise<ArrayBuffer>>();
      pageCache.pageAudio.mockImplementation((_key, unit, options) => {
        if (!kept.has(unit.text)) kept.set(unit.text, synth.synthesizeSpeech(unit.text, options));
        return kept.get(unit.text)!;
      });
      pageCache.pageUnitState.mockImplementation((_key, unit) => (kept.has(unit.text) ? "ready" : undefined));
    }

    it("a cached unit is not started again: the same audio would play", async () => {
      cachePagesByText();
      const units = unitsOf(text);
      const result = renderHost();
      await settle(() => result.current.speakDocument({ key: PAGE, text, startUnit: 1 }));
      const [before, asked] = [played.length, pageCache.pageAudio.mock.calls.length];
      const made = vi.spyOn(URL, "createObjectURL");

      pick();
      await settle(() => result.current.onRestartUnit(PAGE));
      expect(played).toHaveLength(before);
      expect(made).not.toHaveBeenCalled();
      expect(pageCache.pageAudio.mock.calls).toHaveLength(asked);
      expect(voicesRequestedFor(units[1])).not.toContain(EMMA);

      // Nor by the resume of a held run.
      await settle(() => result.current.onPause(PAGE));
      await settle(() => result.current.onRestartUnit(PAGE));
      await settle(() => result.current.onResume(PAGE));
      expect(made).not.toHaveBeenCalled();
      expect(result.current.speakingSessionId).toBe(PAGE);
    });

    it("a unit the cache does not hold starts again in the voice picked, as a cell's does", async () => {
      const units = unitsOf(text);
      const result = renderHost();
      await settle(() => result.current.speakDocument({ key: PAGE, text, startUnit: 1 }));
      const before = played.length;
      pick();
      await settle(() => result.current.onRestartUnit(PAGE));
      expect(played.slice(before)).toEqual([`blob:${units[1]}`]);
      expect(voicesRequestedFor(units[1]).at(-1)).toBe(EMMA);
    });
  });
});
