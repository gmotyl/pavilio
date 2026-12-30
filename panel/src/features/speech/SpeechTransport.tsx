import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useSyncExternalStore } from "react";
import { DISC_BUTTON, PRIMARY_BUTTON, UNIT_STEP_BUTTON } from "./rowClasses";
import { segmentStateFor, subscribeUnitCache, unitCacheState, type SegmentState } from "./segmentState";
import type { GridSpeech } from "./types";
import { useUnitSteps, type UnitSpeech } from "./useUnitSteps";

interface TransportSurface {
  /** The host key it acts on: the run's source. */
  speechKey: string;
  /**
   * The voice the units were synthesized in. The cache keys on voice + text,
   * so a unit read under any other voice would always look cold.
   */
  voice: string;
}

/** How play/pause looks: a row button, or the rail's filled disc. */
type PrimaryLook = "button" | "disc";

interface SpeechTransportProps extends TransportSurface {
  speech: UnitSpeech & Pick<GridSpeech, "onPause" | "onResume">;
  /** The run's: a player is up only while there is one. */
  state: "speaking" | "stalled" | "paused";
  /** Every press of play/pause, before it acts. */
  onPress: () => void;
  primary?: PrimaryLook;
}

interface BufferingUnderlineProps extends TransportSurface {
  speech: UnitSpeech;
  /**
   * The unit a press elsewhere would land on — the page's hovered block
   * (`PlayFromHere`). Its block is marked (`data-hint`).
   */
  hintUnit?: number | null;
}

/*
 * The buffering underline: a 4px read-out of the units, no gaps, not a
 * control. Blocks are equal and sit flush so a fully buffered answer reads as
 * one continuous green line.
 *
 * Out of flow, along the bottom edge of the nearest positioned box, the player or a Speech row's
 * underline slot: it sits BENEATH the buttons, as in the mockup, and takes no width from them. The box's own padding (4px+) holds the 4px line, so it never
 * touches a button.
 *
 * ...but not with no units (`data-empty`): no segments, nothing to draw. Gone
 * rather than a bare 4px rail.
 */
const SCRUB =
  "absolute left-0 right-0 bottom-0 flex items-stretch gap-0 h-1 p-0 bg-(--bg-elevated) data-[empty=1]:hidden";

/*
 * One block per speech unit. The axis is UNITS, not seconds: a response is
 * many synthesized files. Colours: ready/played soft green, playing full green,
 * warming red (synthesis in flight), cold dark (nothing requested). No cursor,
 * no outline except the hint, no radius: the blocks are not clickable and must
 * tile flush. The hint (`PlayFromHere`'s hovered block) is an outline, not a
 * border, so the block keeps its width.
 */
const SEG =
  "h-full bg-[#0b0b0d] " +
  "data-[segment=played]:bg-[color-mix(in_srgb,var(--speech-seg)_45%,transparent)] " +
  "data-[segment=ready]:bg-[color-mix(in_srgb,var(--speech-seg)_45%,transparent)] " +
  "data-[segment=warming]:bg-(--red) data-[segment=cold]:bg-[#0b0b0d] data-[segment=playing]:bg-(--speech-seg) " +
  "data-hint:outline data-hint:outline-(--accent) data-hint:outline-offset-1";

/**
 * A monotonic counter, and the whole of the transport's cache snapshot.
 *
 * Not a count of cache mutations: it is bumped inside the per-subscriber
 * callback, so N mounted transports advance it N times per mutation, and one
 * mounting or unmounting changes the step. Monotonic is the only property
 * `useSyncExternalStore` needs — it compares the snapshot with `Object.is` and
 * re-renders when it differs — so the number is deliberately left meaningless
 * beyond "this changed". Do not read it as a statistic.
 *
 * `useSyncExternalStore` compares snapshots by identity and throws "The result
 * of getSnapshot should be cached" — then loops to "Maximum update depth
 * exceeded" — for any snapshot built per call. A collection of segment states
 * is exactly that trap: a fresh array or Map every render. So the store's value
 * is this number, which is referentially stable by construction, and the states
 * themselves are read during render by `unitCacheState` — a Map lookup
 * and a property read, once per unit, cheap enough to pay on every pass.
 *
 * Module-level rather than per-transport because the two functions below are
 * handed to `useSyncExternalStore` directly: a hook argument that changed
 * identity on every render would re-subscribe on every render.
 */
let cacheVersion = 0;

function subscribeCacheVersion(onStoreChange: () => void): () => void {
  // Both caches: a page's units are read from the page audio cache first.
  return subscribeUnitCache(() => {
    cacheVersion += 1;
    onStoreChange();
  });
}

function readCacheVersion(): number {
  return cacheVersion;
}

/**
 * Unit steps around play/pause: the speech player's transport. It knows nothing of arming, the queue or the answer pane.
 *
 * Returns a fragment, not a wrapper: the controls sit directly in the caller's
 * flex row.
 */
export function SpeechTransport({
  speechKey,
  speech,
  voice,
  state,
  onPress,
  primary = "button",
}: SpeechTransportProps) {
  const steps = useUnitSteps(speech, speechKey, voice);
  const paused = state === "paused";
  const label = paused ? "Play" : "Pause";
  const Glyph = paused ? Play : Pause;
  const disc = primary === "disc";
  return (
    <>
      <button
        type="button"
        title="Previous sentence"
        aria-label="Previous sentence"
        data-testid={`speech-player-prev-unit-${speechKey}`}
        className={UNIT_STEP_BUTTON}
        disabled={!steps.canPrevUnit}
        onClick={steps.onPrevUnit}
      >
        <ChevronLeft size={18} />
      </button>

      <button
        type="button"
        title={label}
        aria-label={label}
        data-testid={`speech-player-playpause-${speechKey}`}
        data-speech={state}
        data-icon={paused ? "resume" : "pause"}
        className={disc ? DISC_BUTTON : PRIMARY_BUTTON}
        // The focus may come here from the start just pressed (`useRowFocus`), so
        // a held Enter would pause the run it started.
        onKeyDown={(e) => {
          if (e.repeat && e.key === "Enter") e.preventDefault();
        }}
        onClick={() => {
          onPress();
          if (paused) speech.onResume(speechKey);
          else speech.onPause(speechKey);
        }}
      >
        <Glyph size={disc ? 18 : 16} />
      </button>

      <button
        type="button"
        title={steps.nextUnitLoading ? "Next sentence (still loading)" : "Next sentence"}
        aria-label="Next sentence"
        data-testid={`speech-player-next-unit-${speechKey}`}
        data-loading={steps.nextUnitLoading ? "true" : undefined}
        className={UNIT_STEP_BUTTON}
        disabled={!steps.canNextUnit}
        onClick={steps.onNextUnit}
      >
        <ChevronRight size={18} />
      </button>
    </>
  );
}

/**
 * The buffering underline: N equal blocks, one per unit of the run's part (of
 * the whole answer when nothing runs), coloured by `segmentStateFor` — what is
 * buffered, what plays, what is being synthesized. A read-out, not a control:
 * it takes no pointer input, and assistive tech gets it as one image named by
 * the sentence position, `Sentence 7 of 23`: the playing unit within the part,
 * the part's first unit with no playhead yet, as the unit steps do.
 */
export function BufferingUnderline({
  speechKey,
  speech,
  voice,
  hintUnit = null,
}: BufferingUnderlineProps) {
  // Told, not asked: synthesis goes on through a pause and a stall, while the
  // playhead publishes nothing, and that is when the user watches this hardest.
  // The value is discarded — subscribing IS the point.
  useSyncExternalStore(subscribeCacheVersion, readCacheVersion);
  // External stores, not fields: the playhead moves ~4 times a second, and an
  // unchanged snapshot re-renders nothing.
  const progress = useSyncExternalStore(speech.subscribeProgress, () => speech.progressFor(speechKey));
  const range = useSyncExternalStore(speech.subscribeProgress, () => speech.runRangeFor(speechKey));
  // Apart from `progress`: a finished run has no playhead and still has a timeline.
  const durations = useSyncExternalStore(speech.subscribeProgress, () =>
    speech.unitDurationsFor(speechKey),
  );
  const units = speech.unitsFor(speechKey);
  const { from, to } = range ?? { from: 0, to: units.length };

  const segmentStateAt = (index: number): SegmentState => {
    // Read from the cache rather than tracked: warming fills it from two places
    // and neither reports here.
    const state = segmentStateFor({
      index,
      playingIndex: progress?.unitIndex ?? null,
      // By key: a page's units ask its audio cache first.
      cache: unitCacheState(speechKey, units[index], voice),
    });
    // A measured unit is one whose audio has been in the element: played, this
    // run, whether or not a run is still going. It never overrides the unit
    // that is playing now.
    if (state !== "playing" && durations.has(index)) return "played";
    return state;
  };

  return (
    <div
      className={SCRUB}
      data-testid={`speech-player-scrubber-${speechKey}`}
      data-empty={units.length === 0 ? "1" : undefined}
      // One name for the lot: an item per unit would run to fifteen an answer,
      // and it is no live region, as each change would talk over the voice.
      {...(to > from
        ? { role: "img", "aria-label": `Sentence ${(progress?.unitIndex ?? from) - from + 1} of ${to - from}` }
        : { "aria-hidden": true })}
    >
      {units.slice(from, to).map((_unit, offset) => {
        const index = from + offset;
        return (
          <div
            // Index is the identity here: the block IS unit n of this
            // utterance, and a re-prepare rebuilds the array in place.
            key={index}
            title={`Unit ${offset + 1} of ${to - from}`}
            data-testid={`speech-player-segment-${speechKey}-${index}`}
            data-segment={segmentStateAt(index)}
            data-hint={index === hintUnit ? "1" : undefined}
            className={SEG}
            // Equal blocks: the axis is units, whatever their lengths.
            style={{ width: `${100 / (to - from)}%` }}
          />
        );
      })}
    </div>
  );
}
