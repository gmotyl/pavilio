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
   * is the one every later read gets, whatever the voice does after.
   *
   * A `language` of `undefined` — the session is not placed in its project
   * yet — gets a PROVISIONAL preparation, in English: the bar and a run need
   * units now, but it is not kept as the utterance's preparation, so the first
   * read that knows the language prepares it for real. Until then it is
   * reused, so a read per render does not hand out new units each time.
   */
  prepare(utterance: Utterance, language: VoiceLanguage | undefined): PreparedSpeech;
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
   * Drops the provisional preparations whose utterance has left its queue:
   * nothing reaches them any more, and a session killed before it was ever
   * placed would otherwise keep them for the page's lifetime.
   */
  dropProvisional(isQueued: (sessionId: string, id: string) => boolean): void;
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
  const real = new Map<string, PreparedSpeech>();
  const provisional = new Map<string, { sessionId: string; prepared: PreparedSpeech }>();

  return {
    prepare(utterance, language) {
      const { id, sessionId } = utterance;
      const cached = real.get(id);
      if (cached) return cached;

      if (language === undefined) {
        const existing = provisional.get(id);
        if (existing) return existing.prepared;
        const made = prepareFor(utterance, "en");
        provisional.set(id, { sessionId, prepared: made });
        return made;
      }

      provisional.delete(id);
      const prepared = prepareFor(utterance, language);
      real.set(id, prepared);
      return prepared;
    },

    held: (utteranceId) => real.get(utteranceId),

    unitsOf: (utteranceId) =>
      (real.get(utteranceId) ?? provisional.get(utteranceId)?.prepared)?.units ?? NO_UNITS,

    forget(utteranceId) {
      real.delete(utteranceId);
      provisional.delete(utteranceId);
    },

    dropProvisional(isQueued) {
      for (const [id, { sessionId }] of [...provisional]) {
        if (!isQueued(sessionId, id)) provisional.delete(id);
      }
    },
  };
}
