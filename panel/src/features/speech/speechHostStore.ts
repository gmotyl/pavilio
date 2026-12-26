/**
 * The speech-host store: the one holder of the speech-host machine's facts,
 * and the only caller of its `step`.
 *
 * Outside React, because a rule has to see the event before it: a play marks
 * the run it replaces before the new playback stops it, and React state applies
 * later and may run twice.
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

export type EffectRunner = (effect: Effect) => void;

export interface SpeechHostStore {
  /**
   * Synchronous: saves the facts, publishes the view if it changed, then runs
   * the effects in list order. An effect may dispatch again; that call completes
   * before the next effect.
   */
  dispatch(event: Event): void;
  facts(): Facts;
  /** Hands in what runs the effects and takes the view, replacing the pair before it. */
  connect(run: EffectRunner, onView: (view: HostView) => void): void;
}

function notConnected(): never {
  throw new Error("speech-host store: dispatched before connect");
}

export function createSpeechHostStore(): SpeechHostStore {
  let facts = initialFacts;
  let runEffect: EffectRunner = notConnected;
  let publish: (view: HostView) => void = notConnected;

  return {
    dispatch(event) {
      const before = view(facts);
      const result = step(facts, event);
      facts = result.facts;
      const after = view(facts);
      if (after !== before) publish(after);
      for (const effect of result.effects) runEffect(effect);
    },

    facts: () => facts,

    connect(run, onView) {
      runEffect = run;
      publish = onView;
    },
  };
}
