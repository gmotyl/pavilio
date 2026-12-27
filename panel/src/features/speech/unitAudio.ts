/**
 * One unit's audio for a speech key: a page's (`doc:` key) through the page
 * audio cache, which answers from disk and synthesizes only a miss; an
 * answer's straight from the synthesizer, so answers never touch the page
 * cache. The options — voice, tier, signal — reach `synthesizeSpeech` as they
 * are either way, so a page unit's synthesis queues, promotes and fails
 * exactly as an answer unit's does.
 */
import { isDocSpeechKey } from "./docKey";
import { pageAudio, pageUnitState } from "./pageCache";
import { synthesizeSpeech, type SpeechSynthesisOptions } from "./synth";
import type { SpeechUnit } from "./types";

export function unitAudio(
  key: string,
  unit: SpeechUnit,
  options: SpeechSynthesisOptions,
): Promise<ArrayBuffer> {
  return isDocSpeechKey(key) ? pageAudio(key, unit, options) : synthesizeSpeech(unit.text, options);
}

/**
 * Whether the unit plays the same audio whatever the voice and its language are
 * now: a page unit whose bytes are in this tab's hand, which are played as they
 * are until the page's cache is cleared. A unit the server only lists is not
 * enough: its fetch may fail and have it made again in the voice of now, or
 * bring audio another tab uploaded.
 */
export function outlivesVoice(key: string, unit: SpeechUnit): boolean {
  return isDocSpeechKey(key) && pageUnitState(key, unit) === "ready";
}
