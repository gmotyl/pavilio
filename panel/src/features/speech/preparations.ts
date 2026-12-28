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
  /** The real preparation, if there is one; never a provisional one. */
  held(utteranceId: string): PreparedSpeech | undefined;
  /** The utterance itself, for as long as a preparation of it is kept. */
  utteranceOf(utteranceId: string): Utterance | undefined;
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

/** With its utterance, whose session's queue says how long it is kept. */
interface Kept {
  readonly utterance: Utterance;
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

  return {
    prepare(utterance, language) {
      const { id } = utterance;
      const cached = real.get(id);
      if (cached) return cached.prepared;

      if (language === undefined) {
        const existing = provisional.get(id);
        if (existing) return existing.prepared;
        const made = prepareFor(utterance, "en");
        provisional.set(id, { utterance, prepared: made });
        return made;
      }

      provisional.delete(id);
      const prepared = prepareFor(utterance, language);
      real.set(id, { utterance, prepared });
      return prepared;
    },

    held: (utteranceId) => real.get(utteranceId)?.prepared,

    utteranceOf: (utteranceId) =>
      (real.get(utteranceId) ?? provisional.get(utteranceId))?.utterance,

    unitsOf: (utteranceId) =>
      (real.get(utteranceId) ?? provisional.get(utteranceId))?.prepared.units ?? NO_UNITS,

    forget(utteranceId) {
      real.delete(utteranceId);
      provisional.delete(utteranceId);
    },

    dropUnqueued(isQueued) {
      for (const kept of [real, provisional]) {
        for (const [id, { utterance }] of [...kept]) {
          if (!isQueued(utterance.sessionId, id)) kept.delete(id);
        }
      }
    },
  };
}
