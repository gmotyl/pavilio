import type { PreparedSpeech, Utterance } from "./types";

/** Which part of an answer a run speaks: its Answer body, its 80/20 section, or all of it. */
export type RunPart = "body" | "section" | "whole";

/**
 * A half-open range of units. Both ends are indices into the WHOLE prepared
 * answer, never into the part: the player, the playhead and the synthesis
 * requests all name a unit by that index, so a section run starts at
 * `sectionStart` and not at 0, and nothing may slice the units to a range.
 */
export interface UnitRange {
  readonly from: number;
  readonly to: number;
}

/** Starts a run of one part of a named utterance: at `fromUnit`, else at the part's first unit. */
export type SpeakUtterance = (
  sessionId: string,
  utterance: Utterance,
  part: RunPart,
  fromUnit?: number,
) => void;

/** Half-open unit range; a part the answer lacks resolves to every unit. */
export function partRange({ units, sectionStart }: PreparedSpeech, part: RunPart): UnitRange {
  // 0 is an answer that is only a section: it has no Answer body.
  if (sectionStart === null || sectionStart === 0 || part === "whole") {
    return { from: 0, to: units.length };
  }
  return part === "body"
    ? { from: 0, to: sectionStart }
    : { from: sectionStart, to: units.length };
}
