import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useSyncExternalStore } from "react";
import { PRIMARY_BUTTON, UNIT_STEP_BUTTON } from "./rowClasses";
import { segmentStateFor, subscribeUnitCache, unitCacheState, type SegmentState } from "./segmentState";
import type { CellSpeechState, GridSpeech } from "./types";
import { useUnitSteps, type UnitSpeech } from "./useUnitSteps";

interface TransportSurface {
  /** The host key it acts on: the run's source on the player, the page's own key on its row. */
  speechKey: string;
  /**
   * The voice the units were synthesized in. The cache keys on voice + text,
   * so a unit read under any other voice would always look cold.
   */
  voice: string;
  /** Prefix of the test ids: `<prefix>-playpause-<key>`, `<prefix>-segment-<key>-<n>`. */
  testIdPrefix: string;
}

export interface SpeechTransportProps extends TransportSurface {
  speech: UnitSpeech & Pick<GridSpeech, "onSpeak" | "onPause" | "onResume">;
  state: CellSpeechState;
  /** Names play/pause; omitted, the label is the state's own. */
  label?: string;
  /** Every press of play/pause, before its intent resolves. */
  onPress?: () => void;
}

export interface BufferingUnderlineProps extends TransportSurface {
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
 * Out of flow, along the bottom edge of the nearest positioned box (the player,
 * the page's row): it sits BENEATH the buttons, as in the mockup, and takes no
 * width from them. The box's own padding (4px+) holds the 4px line, so it never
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

/** Per state, because two states raising the same intent still differ in why. */
const PLAY_PAUSE_LABEL: Record<CellSpeechState, string> = {
  empty: "Nothing to speak yet",
  preparing: "Preparing the audio…",
  ready: "Speak the last response",
  speaking: "Pause speaking",
  stalled: "Pause — waiting for the voice",
  paused: "Resume speaking",
  heard: "Replay the last response",
};

/** What a click on the play/pause control does, independently of the colour. */
function transportIntent(state: CellSpeechState): "speak" | "pause" | "resume" | "none" {
  if (state === "speaking" || state === "stalled") return "pause";
  if (state === "paused") return "resume";
  if (state === "empty" || state === "preparing") return "none";
  return "speak";
}

/**
 * Unit steps around play/pause: the speech player's transport, and the page
 * row's. It knows nothing of arming, the queue or the answer pane.
 *
 * Returns a fragment, not a wrapper: the controls sit directly in the caller's
 * flex row.
 */
export function SpeechTransport({
  speechKey,
  speech,
  voice,
  testIdPrefix,
  state,
  label = PLAY_PAUSE_LABEL[state],
  onPress,
}: SpeechTransportProps) {
  const steps = useUnitSteps(speech, speechKey, voice);
  const intent = transportIntent(state);
  return (
    <>
      <button
        type="button"
        title="Previous sentence"
        aria-label="Previous sentence"
        data-testid={`${testIdPrefix}-prev-unit-${speechKey}`}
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
        data-testid={`${testIdPrefix}-playpause-${speechKey}`}
        data-speech={state}
        data-icon={intent}
        className={PRIMARY_BUTTON}
        // Genuinely `disabled` only with nothing under the cursor: no press can
        // put anything there. `preparing` keeps `aria-disabled` alone, because
        // the audio IS on its way and the button stays reachable while it lands.
        disabled={state === "empty"}
        aria-disabled={intent === "none" || undefined}
        onClick={() => {
          onPress?.();
          if (intent === "pause") speech.onPause(speechKey);
          else if (intent === "resume") speech.onResume(speechKey);
          else if (intent === "speak") speech.onSpeak(speechKey);
        }}
      >
        {intent === "pause" ? <Pause size={16} /> : <Play size={16} />}
      </button>

      <button
        type="button"
        title={steps.nextUnitLoading ? "Next sentence (still loading)" : "Next sentence"}
        aria-label="Next sentence"
        data-testid={`${testIdPrefix}-next-unit-${speechKey}`}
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
 * it takes no pointer input and is hidden from assistive tech.
 */
export function BufferingUnderline({
  speechKey,
  speech,
  voice,
  testIdPrefix,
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
      data-testid={`${testIdPrefix}-scrubber-${speechKey}`}
      data-empty={units.length === 0 ? "1" : undefined}
      // Announcing it would mean one item per unit, and an answer runs to
      // fifteen of them.
      aria-hidden="true"
    >
      {units.slice(from, to).map((_unit, offset) => {
        const index = from + offset;
        return (
          <div
            // Index is the identity here: the block IS unit n of this
            // utterance, and a re-prepare rebuilds the array in place.
            key={index}
            title={`Unit ${offset + 1} of ${to - from}`}
            data-testid={`${testIdPrefix}-segment-${speechKey}-${index}`}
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
