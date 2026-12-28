import type { SpeechUnit } from "./types";

/**
 * The unit of `shown` that starts where the run's unit `index` starts, or null
 * when none surely does. The two are splits of one text: a run keeps the split
 * it started with, while a session placed in its project, or a page's voice,
 * can change the language, and with it where a long block is cut.
 *
 * A block keeps its place and its source in every language. Inside a block the
 * units before must read the same in both, else the two are cut elsewhere.
 */
export function unitInSplit(
  shown: readonly SpeechUnit[],
  run: readonly SpeechUnit[],
  index: number,
): number | null {
  if (shown === run) return index;
  const unit = run[index];
  if (!unit) return null;
  const inBlock = (other: SpeechUnit | undefined) =>
    other !== undefined && other.block === unit.block && other.source === unit.source;
  const runFirst = run.findIndex(inBlock);
  const shownFirst = shown.findIndex(inBlock);
  if (shownFirst === -1) return null;
  for (let i = runFirst; i < index; i++) {
    if (shown[shownFirst + i - runFirst]?.text !== run[i].text) return null;
  }
  const found = shownFirst + index - runFirst;
  return inBlock(shown[found]) ? found : null;
}
