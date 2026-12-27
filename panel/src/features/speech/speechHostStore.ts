/**
 * The speech-host store: the one holder of the speech-host machine's facts,
 * and the only caller of its `step`.
 *
 * Outside React, because a rule has to see the event before it: a play marks
 * the run it replaces before the new playback stops it, and React state applies
 * later and may run twice.
 *
 * It also runs the synthesis region's effects itself: the abort controller
 * behind each handle, and the request a promotion has to repeat, are kept here.
 */
import {
  type Effect,
  type Event,
  type Facts,
  type HostView,
  initialFacts,
  step,
  view,
} from "./speechHostMachine";
import type { SynthesisEffect } from "./speechHostSynthesis";
import type { SpeechUnit } from "./types";
import { unitAudio } from "./unitAudio";

/** The effects the store does not run itself: every one but synthesis. */
export type HostEffect = Exclude<Effect, SynthesisEffect>;
export type EffectRunner = (effect: HostEffect) => void;

/** What a synthesis request is made of, asked at the moment of the request. */
export interface SynthesisSource {
  /**
   * The voice the click will use: the synthesis cache keys on voice and text,
   * so a request in any other one is a synthesis nobody ever plays.
   */
  voiceFor(sessionId: string): string;
  /** The utterance's prepared units. */
  unitsOf(utteranceId: string): readonly SpeechUnit[];
}

/** One unit's request, as it was made: what a promotion repeats. */
interface UnitRequest {
  readonly sessionId: string;
  readonly unit: SpeechUnit;
  readonly voice: string;
  readonly signal: AbortSignal;
}

export interface SpeechHostStore {
  /**
   * Synchronous: saves the facts, publishes the view if it changed, then runs
   * the effects in list order. An effect may dispatch again; that call completes
   * before the next effect. A synthesis settles on a microtask, never inside.
   */
  dispatch(event: Event): void;
  facts(): Facts;
  /** Hands in what runs the effects and takes the view, replacing the pair before it. */
  connect(run: EffectRunner, onView: (view: HostView) => void): void;
}

function notConnected(): never {
  throw new Error("speech-host store: dispatched before connect");
}

function noSource(): never {
  throw new Error("speech-host store: a synthesis was requested, but the store has no source");
}

/** anytts rejects an aborted caller, queued or in flight, with an `AbortError`. */
function isAbortError(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "AbortError";
}

function request({ sessionId, unit, voice, signal }: UnitRequest, tier: "warm" | "preload") {
  return unitAudio(sessionId, unit, { voice, lang: unit.lang, tier, signal });
}

export function createSpeechHostStore(
  source: SynthesisSource = { voiceFor: noSource, unitsOf: noSource },
): SpeechHostStore {
  let facts = initialFacts;
  let runEffect: EffectRunner = notConnected;
  let publish: (view: HostView) => void = notConnected;

  /** By handle, from its first request until the machine aborts it, settled or not. */
  const controllers = new Map<number, AbortController>();
  /** The preload requests still out, by utterance and unit. */
  const preloads = new Map<string, UnitRequest>();

  function signalOf(handle: number): AbortSignal {
    const controller = controllers.get(handle) ?? new AbortController();
    controllers.set(handle, controller);
    return controller.signal;
  }

  function synthesize(effect: Extract<Effect, { type: "synthesize" }>): void {
    const { handle, tier, sessionId, utteranceId, unit: index } = effect;
    const made: UnitRequest = {
      sessionId,
      unit: source.unitsOf(utteranceId)[index],
      voice: source.voiceFor(sessionId),
      signal: signalOf(handle),
    };
    if (tier === "warm") {
      void request(made, tier)
        .catch(() => {})
        .then(() => dispatch({ type: "warmSettled", sessionId, handle }));
      return;
    }
    const key = `${utteranceId}#${index}`;
    preloads.set(key, made);
    const settled = (result: "landed" | "failed" | "aborted"): void => {
      // A request called off settles late: it must not drop the newer one's record.
      if (preloads.get(key) === made) preloads.delete(key);
      dispatch({ type: "preloadSettled", utteranceId, unit: index, handle, result });
    };
    void request(made, tier).then(
      () => settled("landed"),
      (error: unknown) => settled(isAbortError(error) ? "aborted" : "failed"),
    );
  }

  function run(effect: Effect): void {
    switch (effect.type) {
      case "synthesize":
        synthesize(effect);
        return;
      case "promote": {
        // The original voice and signal, never re-read: another voice would
        // start a second synthesis instead of joining the queued one. The
        // original request owns the failure, so this one's is swallowed.
        const made = preloads.get(`${effect.utteranceId}#${effect.unit}`);
        if (made) request(made, "warm").catch(() => {});
        return;
      }
      case "abort":
        controllers.get(effect.handle)?.abort();
        controllers.delete(effect.handle);
        return;
      default:
        runEffect(effect);
    }
  }

  function dispatch(event: Event): void {
    const before = view(facts);
    const result = step(facts, event);
    facts = result.facts;
    const after = view(facts);
    if (after !== before) publish(after);
    for (const effect of result.effects) run(effect);
  }

  return {
    dispatch,

    facts: () => facts,

    connect(run, onView) {
      runEffect = run;
      publish = onView;
    },
  };
}
