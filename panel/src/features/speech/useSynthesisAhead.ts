/**
 * The speech host's wiring for the audio prepared ahead of a click: it tells
 * the machine what the cells hold, and `speechHostSynthesis.ts` decides what is
 * warmed, preloaded, promoted or called off.
 *
 * Effects only, and their order is the order they run in: release, unmount,
 * warming, promotion. The host calls this hook where they stood, before the
 * held-run check and the autoplay effects.
 */
import { useEffect, useRef } from "react";
import { preferences } from "../../preferences/declarations";
import { readPreference } from "../../preferences/store";
import type { Preparations } from "./preparations";
import { partRange } from "./runPart";
import type { SpeechHostStore } from "./speechHostStore";
import type { CellWork } from "./speechHostSynthesis";
import type { Utterance } from "./types";
import type { Channel } from "./useUtteranceChannel";
import type { VoiceLanguage } from "./voiceLanguage";

interface SynthesisAheadInput {
  channel: Channel;
  store: SpeechHostStore;
  preparations: Preparations;
  languageOf: (utterance: Utterance) => VoiceLanguage | undefined;
  /** Times the caller handed in a new `languageFor` port. */
  portChanges: number;
  /** Times the tab came back into view. */
  visibleReturns: number;
  lookedAtSessionId: string | null;
}

export function useSynthesisAhead({
  channel,
  languageOf,
  lookedAtSessionId,
  portChanges,
  preparations,
  store,
  visibleReturns,
}: SynthesisAheadInput): void {
  const { heardFor, queueFor, reconnects, speechModeOf, warmableUtterances } = channel;
  /**
   * Which answers are heard, read through a mirror by the warming effect rather
   * than as its dependency: `heardFor` moves on every `markHeard`, and warming
   * must not re-run for that. What changes after a request is the release
   * effect's business.
   */
  const heardForRef = useRef(heardFor);
  useEffect(() => {
    heardForRef.current = heardFor;
  }, [heardFor]);

  // The release effect: tells the machine what each cell with work out still
  // holds, and it calls off what is no longer wanted. `heardFor` and `queueFor`
  // move with every channel update, `speechModeOf` with every mode change and
  // `warmableUtterances` with every arrival, which is exactly when an answer can
  // have been heard, evicted, disarmed or superseded.
  useEffect(() => {
    // The answer being spoken counts as queued when the cell's bounded history
    // has let go of it: the player still shows, steps and preloads its units.
    // Once its run is over, the next pass drops it.
    const { current: run } = store.facts().run;
    const queuedIn = (sessionId: string): string[] => {
      const { current, previous, pending } = queueFor(sessionId);
      const ids = [...(current ? [current] : []), ...previous, ...pending].map(({ id }) => id);
      return run?.sessionId === sessionId ? [...ids, run.utteranceId] : ids;
    };
    preparations.dropUnqueued((sessionId, id) => queuedIn(sessionId).includes(id));
    // Every session with work out, pages included: one left out reads as empty.
    const cells = new Map<string, CellWork>();
    for (const { sessionId } of store.facts().synthesis.work.values()) {
      cells.set(sessionId, {
        queuedIds: queuedIn(sessionId),
        heardIds: heardFor(sessionId),
        mode: speechModeOf(sessionId),
        newestIds: warmableUtterances
          .filter(({ newest, utterance }) => newest && utterance.sessionId === sessionId)
          .map(({ utterance }) => utterance.id),
      });
    }
    store.dispatch({ type: "workReleased", cells });
  }, [heardFor, preparations, queueFor, speechModeOf, store, warmableUtterances]);

  // A host that unmounts calls off everything it still has out: queued warms
  // and preloads must not go on firing syntheses for a panel nobody is looking
  // at. React's development double mount runs this cleanup and then mounts the
  // SAME instance, store included, again: it warms afresh.
  useEffect(() => () => store.dispatch({ type: "unmounted" }), [store]);

  // The warming effect: every answer the transport can reach is offered to the
  // machine, which warms and preloads what it has not asked for yet.
  //
  // EVERY session is offered, not only the autoplay ones (Greg: "arm all, I
  // will use TTS most of the time"). Without a warm the first click pays for
  // loading the synthesis engine, a DRM token and a fresh WebSocket handshake —
  // seconds of nothing, which reads as a dead button. The cost is one small
  // synthesis per arriving response, and unit 0 is deliberately its heading or
  // first sentence.
  //
  // Each run is also the "next opportunity" for a preload a failed unit
  // stopped: an arrival, a mode change, a catch-up that surfaced something, a
  // realtime reconnect even when it surfaced nothing new (`reconnects`), the
  // tab coming back into view (`visibleReturns` — a socket that stayed OPEN
  // publishes no reconnect frame), or a new `languageFor` port (`portChanges` —
  // it may now place a session it could not, whose answer was left out). Those
  // three are read by nothing in the body: they are listed only so each
  // opportunity re-runs it, and a run that finds nothing new requests nothing.
  useEffect(() => {
    // Read per pass and not subscribed to: a change is no opportunity of its own.
    const part = readPreference(preferences.speechArmPreloadPart);
    const entries = warmableUtterances.flatMap(({ utterance, mode, newest }) => {
      // Left out while the port does not know the language: see `warmingPass`.
      const language = languageOf(utterance);
      if (language === undefined) return [];
      const { id: utteranceId, sessionId, at } = utterance;
      const heard = heardForRef.current(sessionId).has(utteranceId);
      const prepared = preparations.prepare(utterance, language);
      const unitCount = prepared.units.length;
      const preloadRange = partRange(prepared, part);
      return [{ utteranceId, sessionId, at, mode, newest, heard, unitCount, preloadRange }];
    });
    store.dispatch({ type: "warmingPass", entries });
  }, [
    languageOf,
    portChanges,
    preparations,
    reconnects,
    store,
    visibleReturns,
    warmableUtterances,
  ]);

  // The looked-at cell goes first (design D6): on a change of look, and when the
  // warmable answers changed — an arrival in the looked-at cell is preloaded by
  // the pass above and promoted here, so it is not left behind other cells'
  // queued preloads. After the warming effect, so its requests exist.
  useEffect(() => {
    store.dispatch({ type: "cellLookedAt", sessionId: lookedAtSessionId });
  }, [lookedAtSessionId, store, warmableUtterances]);
}
