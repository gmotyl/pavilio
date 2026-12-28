/**
 * What the speech host has prepared, per utterance id.
 *
 * Preparation is pure and costs no synthesis, but it is asked for on every
 * render of every cell, and its units are handed out by reference: an
 * utterance is prepared once, and every later read — a replay, the scrubber —
 * gets the same units back.
 */
import { isDocSpeechKey } from "./docKey";
import { preparePageText } from "./pageText";
import { prepare } from "./prepare";
import type { PreparedSpeech, SpeechUnit, Utterance } from "./types";
import type { VoiceLanguage } from "./voiceLanguage";

/** Shared, so a cell with nothing in it does not allocate a list per render. */
export const NO_UNITS: readonly SpeechUnit[] = Object.freeze([]);

export interface Preparations {
  /**
   * The utterance's preparation in `language`, kept by id: the first one made
   * is the one every later read gets, whatever the voice does after, for as
   * long as its queue holds the utterance.
   *
   * A `language` of `undefined` — the session is not placed in its project
   * yet — gets a PROVISIONAL preparation, in English: the bar and a run need
   * units now, but it is not kept as the utterance's preparation, so the first
   * read that knows the language prepares it for real. Until then it is
   * reused, so a read per render does not hand out new units each time.
   */
  prepare(utterance: Utterance, language: VoiceLanguage | undefined): PreparedSpeech;
  /**
   * {@link prepare} for a run that starts afresh: its split is the run's from
   * here on. The session may be placed, or a page's voice change, while it is
   * spoken, and another language can cut the text into other units, where the
   * run's range and unit indices would name other sentences.
   */
  prepareRun(utterance: Utterance, language: VoiceLanguage | undefined): PreparedSpeech;
  /** The units the utterance's latest run started with; before any, {@link unitsOf}. */
  runUnitsOf(utteranceId: string): readonly SpeechUnit[];
  /** The real preparation, if there is one; never a provisional one. */
  held(utteranceId: string): PreparedSpeech | undefined;
  /** The units prepared so far: the real ones, else the provisional, else none. */
  unitsOf(utteranceId: string): readonly SpeechUnit[];
  /**
   * Drops both preparations. A run still holding the dropped one keeps its own
   * reference; a later ask simply prepares again.
   */
  forget(utteranceId: string): void;
  /**
   * Drops every preparation whose utterance has left its queue, real and
   * provisional alike: nothing reaches it any more, and a panel left open for
   * days would otherwise keep the text of every answer it was ever sent. Safe
   * for a run or a request already made: each holds its own units.
   */
  dropUnqueued(isQueued: (sessionId: string, id: string) => boolean): void;
}

/** With its session, whose queue says how long it is kept. */
interface Kept {
  readonly sessionId: string;
  readonly prepared: PreparedSpeech;
}

/**
 * A page (`doc:` key) is prepared the one way every page is, through
 * `preparePageText` and its shared result, so the units the bar and
 * play-from-here index are these units.
 */
function prepareFor({ sessionId, text }: Utterance, language: VoiceLanguage): PreparedSpeech {
  return isDocSpeechKey(sessionId)
    ? preparePageText(text, language)
    : prepare(text, { language });
}

export function createPreparations(): Preparations {
  const real = new Map<string, Kept>();
  const provisional = new Map<string, Kept>();
  /** One slot, as there is one run. */
  let run: { readonly id: string; readonly sessionId: string; readonly units: readonly SpeechUnit[] } | null = null;

  const prepare: Preparations["prepare"] = (utterance, language) => {
    const { id, sessionId } = utterance;
    const cached = real.get(id);
    if (cached) return cached.prepared;

    if (language === undefined) {
      const existing = provisional.get(id);
      if (existing) return existing.prepared;
      const made = prepareFor(utterance, "en");
      provisional.set(id, { sessionId, prepared: made });
      return made;
    }

    provisional.delete(id);
    const prepared = prepareFor(utterance, language);
    real.set(id, { sessionId, prepared });
    return prepared;
  };
  const unitsOf: Preparations["unitsOf"] = (utteranceId) =>
    (real.get(utteranceId) ?? provisional.get(utteranceId))?.prepared.units ?? NO_UNITS;

  return {
    prepare,

    prepareRun(utterance, language) {
      const prepared = prepare(utterance, language);
      // Nothing to say starts no run, and leaves the one going on.
      if (prepared.units.length > 0) run = { id: utterance.id, sessionId: utterance.sessionId, units: prepared.units };
      return prepared;
    },

    runUnitsOf: (utteranceId) => (run?.id === utteranceId ? run.units : unitsOf(utteranceId)),

    held: (utteranceId) => real.get(utteranceId)?.prepared,

    unitsOf,

    forget(utteranceId) {
      real.delete(utteranceId);
      provisional.delete(utteranceId);
    },

    dropUnqueued(isQueued) {
      if (run && !isQueued(run.sessionId, run.id)) run = null;
      for (const kept of [real, provisional]) {
        for (const [id, { sessionId }] of [...kept]) {
          if (!isQueued(sessionId, id)) kept.delete(id);
        }
      }
    },
  };
}
