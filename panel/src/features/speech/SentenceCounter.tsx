import { useSyncExternalStore } from "react";
import type { UnitSpeech } from "./useUnitSteps";

/**
 * The sentence counter on the rail, `7 / 23`: the playing unit within the run's part, then the
 * part's unit count. It reads the stores the buffering underline reads, so the two agree on the
 * part; with no playhead yet it shows the part's first unit, as the unit steps do.
 *
 * The playing unit is as wide as the total's digits, so a step moves no other control: in `ch`, as
 * the face may lack tabular numerals. A row (the nearest container) under 720px hides the counter:
 * every other control has its room first.
 */
export function SentenceCounter({ speechKey, speech }: { speechKey: string; speech: UnitSpeech }) {
  const progress = useSyncExternalStore(speech.subscribeProgress, () => speech.progressFor(speechKey));
  const range = useSyncExternalStore(speech.subscribeProgress, () => speech.runRangeFor(speechKey));
  const { from, to } = range ?? { from: 0, to: speech.unitsFor(speechKey).length };
  const total = to - from;
  if (total <= 0) return null;
  const playing = (progress?.unitIndex ?? from) - from + 1;
  return (
    <span
      // One name for the pair; announcing each change would talk over the voice.
      role="img"
      aria-label={`Sentence ${playing} of ${total}`}
      data-testid={`speech-player-counter-${speechKey}`}
      className="flex-none whitespace-nowrap px-2 text-[14px] tabular-nums text-(--text-secondary) @max-[720px]:hidden"
    >
      <b className="inline-block text-right font-semibold text-(--text-primary)" style={{ minWidth: `${String(total).length}ch` }}>
        {playing}
      </b>{" "}
      / {total}
    </span>
  );
}
