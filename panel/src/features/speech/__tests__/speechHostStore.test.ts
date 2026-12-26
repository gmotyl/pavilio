/**
 * The speech-host store: the order in which it saves facts, publishes the view
 * and runs effects. What the effects are is the machine's business; the store
 * is driven here through the real one, with a runner that only records.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endRun,
  languageFor,
  played,
  resetSpeechHarness,
  response,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { DEFAULT_SPEECH_VOICE } from "../voices";
import { useSpeechHost, type SpeechRunEvent } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";
import type { Effect, Event, HostView } from "../speechHostMachine";
import { createSpeechHostStore, type SpeechHostStore } from "../speechHostStore";

const playRequested = (sessionId: string, utteranceId: string): Event => ({
  type: "playRequested",
  sessionId,
  utteranceId,
  unitCount: 2,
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
});
