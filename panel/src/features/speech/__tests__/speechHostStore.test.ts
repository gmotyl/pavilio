/**
 * The speech-host store: the order in which it saves facts, publishes the view
 * and runs effects. What the effects are is the machine's business; the store
 * is driven here through the real one, with a runner that only records.
 */
import { render, renderHook } from "@testing-library/react";
import { createElement, useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  emitUtterance,
  endRun,
  languageFor,
  pageCacheMock,
  played,
  resetSpeechHarness,
  response,
  selectSynth,
  settle,
  synthMock,
  tieredSynth,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../pageCache", () => pageCacheMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { DEFAULT_SPEECH_VOICE } from "../voices";
import { useSpeechHost, type SpeechHost, type SpeechRunEvent } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";
import type { Effect, Event, HostView } from "../speechHostMachine";
import { createSpeechHostStore, type SpeechHostStore } from "../speechHostStore";

const playRequested = (sessionId: string, utteranceId: string): Event => ({
  type: "playRequested",
  sessionId,
  utteranceId,
  part: "whole",
  range: { from: 0, to: 2 },
  fromUnit: 0,
});

/** A store whose effects and views land in one log; `onEffect` runs inside each effect. */
function connected(onEffect: (effect: Effect, store: SpeechHostStore) => void = () => {}): {
  store: SpeechHostStore;
  log: string[];
  views: HostView[];
} {
  const store = createSpeechHostStore();
  const log: string[] = [];
  const views: HostView[] = [];
  store.connect(
    (effect) => {
      log.push(effect.type);
      onEffect(effect, store);
      log.push(`${effect.type} done`);
    },
    (view) => {
      log.push("view");
      views.push(view);
    },
  );
  return { store, log, views };
}

describe("speech-host store", () => {
  it("facts are saved before the first effect runs", () => {
    const seen: (string | undefined)[] = [];
    const { store } = connected((_effect, { facts }) => {
      seen.push(facts().run.current?.utteranceId);
    });
    store.dispatch(playRequested("cell-a", "a-1"));
    // A barge-in: the old run is replaced before the new playback stops it.
    store.dispatch(playRequested("cell-b", "b-1"));
    expect(seen).toEqual(["a-1", "a-1", "b-1", "b-1"]);
  });

  it("effects run in the order the machine returned them", () => {
    const { store, log } = connected();
    store.dispatch(playRequested("cell-a", "a-1"));
    expect(log).toEqual([
      "view",
      "notifyRun",
      "notifyRun done",
      "startPlayback",
      "startPlayback done",
    ]);
  });

  it("a nested dispatch completes before the next effect", () => {
    let nested = false;
    const { store, log } = connected((effect, { dispatch }) => {
      if (effect.type !== "notifyRun" || nested) return;
      nested = true;
      dispatch({ type: "stopRequested", sessionId: "cell-a", onlyOwnRun: true });
    });
    store.dispatch(playRequested("cell-a", "a-1"));
    expect(log).toEqual([
      "view",
      "notifyRun",
      "stopPlayback",
      "stopPlayback done",
      "notifyRun done",
      "startPlayback",
      "startPlayback done",
    ]);
    expect(store.facts().run.current?.outcome).toBe("stopped");
  });

  it("the view is published only when it changed", () => {
    const { store, views } = connected();
    store.dispatch(playRequested("cell-a", "a-1"));
    expect(views).toEqual([store.facts().view]);

    store.dispatch(playRequested("cell-a", "a-2"));
    store.dispatch({ type: "stopRequested", sessionId: "cell-a", onlyOwnRun: false });
    expect(views).toHaveLength(1);

    store.dispatch({ type: "runSettled", runId: store.facts().run.lastRunId });
    expect(views).toHaveLength(2);
    expect(views[1]).toBe(store.facts().view);
  });

  it("connecting again replaces the runner: an effect runs once, on the newest", () => {
    const { store, log } = connected();
    const newest: string[] = [];
    store.connect(
      (effect) => newest.push(effect.type),
      () => newest.push("view"),
    );
    store.dispatch(playRequested("cell-a", "a-1"));
    expect(log).toEqual([]);
    expect(newest).toEqual(["view", "notifyRun", "startPlayback"]);
  });
});

describe("the store on the synthesizer", () => {
  beforeEach(() => {
    resetSpeechHarness();
    selectSynth("tiered");
  });
  afterEach(() => void vi.restoreAllMocks());

  const UNITS = ["zero", "one", "two"];
  const pass: Event = {
    type: "warmingPass",
    entries: [
      {
        utteranceId: "a-1", sessionId: "cell-a", at: 1, mode: "armed", newest: true, heard: false,
        unitCount: 3, preloadRange: { from: 0, to: 3 },
      },
    ],
  };
  const look: Event = { type: "cellLookedAt", sessionId: "cell-a" };

  /** A store with `a-1` warming and preloading, every unit held open. */
  function requesting() {
    for (const text of UNITS) tieredSynth.hold(text);
    const calls = vi.spyOn(tieredSynth, "synthesizeSpeech");
    const speaker = { voice: "voice-old" };
    const store = createSpeechHostStore({
      voiceFor: () => speaker.voice,
      unitsOf: () => UNITS.map((text) => ({ text, chars: text.length, source: text, lang: "pl" as const })),
    });
    const views: HostView[] = [];
    store.connect(
      (effect) => {
        throw new Error(`the host was handed ${effect.type}`);
      },
      (view) => views.push(view),
    );
    store.dispatch(pass);
    const signalOf = (call: number): AbortSignal => {
      const signal = calls.mock.calls[call]?.[1]?.signal;
      if (!signal) throw new Error(`call ${call} carries no signal`);
      return signal;
    };
    return { store, calls, speaker, signalOf, views };
  }

  it("a request takes the voice of the moment, the unit's language, its tier and its handle's signal", () => {
    const { store, calls, speaker, signalOf } = requesting();
    speaker.voice = "voice-new";
    store.dispatch({ type: "pageWarmRequested", utteranceId: "a-2", sessionId: "cell-b", unit: 1, unitCount: 3 });
    expect(calls.mock.calls).toEqual([
      ["zero", { voice: "voice-old", lang: "pl", tier: "warm", signal: signalOf(0) }],
      ["one", { voice: "voice-old", lang: "pl", tier: "preload", signal: signalOf(1) }],
      ["two", { voice: "voice-old", lang: "pl", tier: "preload", signal: signalOf(1) }],
      ["one", { voice: "voice-new", lang: "pl", tier: "warm", signal: signalOf(3) }],
    ]);
    expect(new Set([0, 1, 3].map(signalOf)).size).toBe(3);
  });

  it("a promotion repeats the original voice and language", () => {
    const { store, calls, speaker, signalOf } = requesting();
    speaker.voice = "voice-new";
    store.dispatch(look);
    expect(calls.mock.calls.slice(3)).toEqual([
      ["one", { voice: "voice-old", lang: "pl", tier: "warm", signal: signalOf(1) }],
      ["two", { voice: "voice-old", lang: "pl", tier: "warm", signal: signalOf(1) }],
    ]);
    expect(calls.mock.calls[3][1]?.signal).toBe(signalOf(1));
  });

  it("aborting a handle aborts its signal and settles as aborted", async () => {
    const { store, calls, signalOf, views } = requesting();
    const cells = new Map([
      ["cell-a", { queuedIds: ["a-1"], heardIds: new Set<string>(), mode: "off" as const, newestIds: ["a-1"] }],
    ]);
    store.dispatch({ type: "workReleased", cells });
    expect([signalOf(0).aborted, signalOf(1).aborted]).toEqual([false, true]);
    // Requested again at once: the old requests settle late, and leave the new
    // ones promotable, in the voice they were asked for.
    store.dispatch(pass);
    await drain();
    expect(store.facts().synthesis.failed.size).toBe(0);
    store.dispatch(look);
    expect(calls.mock.calls.slice(5).map(([text, options]) => [text, options?.tier])).toEqual([
      ["one", "warm"],
      ["two", "warm"],
    ]);
    expect(calls.mock.calls[5][1]?.signal).toBe(signalOf(3));

    // The warm's own abort ends the preparing state.
    store.dispatch({ type: "workReleased", cells: new Map() });
    expect([signalOf(0).aborted, signalOf(3).aborted]).toEqual([true, true]);
    await drain();
    expect(views.at(-1)?.preparingSessionIds.size).toBe(0);
  });

  it("a rejected request settles as failed", async () => {
    const { store, signalOf, views } = requesting();
    tieredSynth.fail("one");
    await drain();
    expect([...store.facts().synthesis.failed]).toEqual(["a-1"]);
    expect([signalOf(0).aborted, signalOf(1).aborted]).toEqual([false, true]);

    // A failed warm is not a cell left red.
    expect(views.at(-1)?.preparingSessionIds.has("cell-a")).toBe(true);
    tieredSynth.fail("zero");
    await drain();
    expect(views.at(-1)?.preparingSessionIds.size).toBe(0);
  });
});

describe("the host on the store", () => {
  beforeEach(resetSpeechHarness);

  it("a development double mount plays through the same store, each effect once", async () => {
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
    await emitUtterance("cell-a", "a-1", response(3));
    await settle(() => result.current.onSpeak("cell-a"));
    expect(events).toEqual([{ type: "start", sessionId: "cell-a" }]);
    expect(result.current.lastSpokenSessionId).toBe("cell-a");

    await endRun();
    expect(played).toHaveLength(unitsOf(response(3)).length);
    expect(result.current.stateFor("cell-a")).toBe("heard");
    expect(events).toEqual([{ type: "start", sessionId: "cell-a" }, { type: "end" }]);
  });

  const useHost = (): SpeechHost =>
    useSpeechHost({ voiceFor: () => DEFAULT_SPEECH_VOICE, languageFor, answerWaiting: storeAnswerWaiting });

  it("is connected before a child's mount effect dispatches", () => {
    // Children's effects run before the host's own, so only an insertion effect connects in time.
    const seen: SpeechHost["steppedSessionId"][] = [];
    function Child({ host }: { host: SpeechHost }) {
      useLayoutEffect(() => host.onNext("cell-a"), []);
      return null;
    }
    function Host() {
      const host = useHost();
      seen.push(host.steppedSessionId);
      return createElement(Child, { host });
    }
    render(createElement(Host));
    expect(seen.at(-1)).toBe("cell-a");
  });

  it("a forward step makes its cell the stepped one", async () => {
    const { result } = renderHook(useHost);
    await emitUtterance("cell-a", "a-1", response(1));
    await emitUtterance("cell-b", "b-1", response(1));
    await settle(() => result.current.onPrevious("cell-b"));
    expect(result.current.steppedSessionId).toBe("cell-b");
    await settle(() => result.current.onNext("cell-a"));
    expect(result.current.steppedSessionId).toBe("cell-a");
  });

  it("an answer queued behind a live run loses its preloads to a newer one", async () => {
    selectSynth("tiered");
    const { result } = renderHook(useHost);
    await settle(() => result.current.cycleSpeechMode("cell-a")); // armed
    await emitUtterance("cell-a", "a-1", response(3, "Alpha"));
    await settle(() => result.current.onSpeak("cell-a"));
    const [warm, held] = unitsOf(response(3, "Bravo"));
    for (const text of [warm, held]) tieredSynth.hold(text);
    await emitUtterance("cell-a", "a-2", response(3, "Bravo"));
    const preload = tieredSynth.callsFor(held)[0];
    expect([preload.tier, preload.signal?.aborted]).toEqual(["preload", false]);

    // Still the next one the transport reaches, so its warm stays.
    await emitUtterance("cell-a", "a-3", response(3, "Charlie"));
    expect(preload.signal?.aborted).toBe(true);
    expect(tieredSynth.callsFor(warm)[0].signal?.aborted).toBe(false);
  });

  it("an arrival in a cell leaves a page's warm running", async () => {
    selectSynth("tiered");
    const text = response(3, "Page");
    const [first] = unitsOf(text);
    tieredSynth.hold(first);
    const { result } = renderHook(useHost);
    await settle(() => result.current.speakDocument({ key: "doc:notes/a.md", text }));
    await emitUtterance("cell-a", "a-1", response(1));
    expect(tieredSynth.callsFor(first).find(({ tier }) => tier === "warm")?.signal?.aborted).toBe(false);
  });

  it("a request takes the voice of the port handed in last", async () => {
    selectSynth("tiered");
    const { rerender } = renderHook(
      ({ voice }) =>
        useSpeechHost({ voiceFor: () => voice, languageFor, answerWaiting: storeAnswerWaiting }),
      { initialProps: { voice: "voice-old" } },
    );
    rerender({ voice: "voice-new" });
    await emitUtterance("cell-a", "a-1", response(1));
    const [only] = unitsOf(response(1));
    expect(tieredSynth.callsFor(only).map(({ voice }) => voice)).toEqual(["voice-new"]);
  });

  it("an arrival in the looked-at cell is preloaded, then promoted, with no new look", async () => {
    selectSynth("tiered");
    const { result } = renderHook(() =>
      useSpeechHost({
        voiceFor: () => DEFAULT_SPEECH_VOICE,
        languageFor,
        answerWaiting: storeAnswerWaiting,
        lookedAtSessionId: "cell-a",
      }),
    );
    await settle(() => result.current.cycleSpeechMode("cell-a")); // armed
    const [, second] = unitsOf(response(2));
    tieredSynth.hold(second);
    await emitUtterance("cell-a", "a-1", response(2));
    expect(tieredSynth.callsFor(second).map(({ tier }) => tier)).toEqual(["preload", "warm"]);
  });

  it("stopping a page aborts its warm, and the next play warms afresh", async () => {
    selectSynth("tiered");
    const text = response(3, "Page");
    const [first] = unitsOf(text);
    tieredSynth.hold(first);
    const { result } = renderHook(useHost);
    const warms = () => tieredSynth.callsFor(first).filter(({ tier }) => tier === "warm");
    const page = { key: "doc:notes/a.md", text };
    await settle(() => result.current.speakDocument(page));
    await settle(() => result.current.stopDocument(page.key));
    expect(warms().map(({ signal }) => signal?.aborted)).toEqual([true]);
    await settle(() => result.current.speakDocument(page));
    expect(warms().map(({ signal }) => signal?.aborted)).toEqual([true, false]);
  });
});
