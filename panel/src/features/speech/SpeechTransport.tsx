import { Pause, Play } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { PRIMARY_BUTTON, SILENT_PHONE_HIDDEN } from "./rowClasses";
import { segmentStateFor, subscribeUnitCache, unitCacheState, type SegmentState } from "./segmentState";
import type { UnitRange } from "./runPart";
import type { CellSpeechState, SpeechUnit } from "./types";
import type { SpeechProgress } from "./useSpeechPlayer";

export interface SpeechTransportProps {
  /**
   * The suffix of every `data-testid` the transport renders — the session id
   * on a cell, the doc key on a page. Not a label: besides tests, only the
   * segment states read it, to ask a page's units of its audio cache.
   */
  id: string;
  /** The run's state for this key, from the host's `stateFor`. */
  state: CellSpeechState;
  /** The units of the utterance under the cursor. */
  units: readonly SpeechUnit[];
  /** Measured unit lengths in seconds, from the host's `unitDurationsFor`. */
  durations: ReadonlyMap<number, number>;
  /** The playhead, from the host's `progressFor`; `null` when nothing plays. */
  progress: SpeechProgress | null;
  /** The units the run speaks — one underline block each; every unit when null. */
  range: UnitRange | null;
  /**
   * The voice the units were synthesized in. The cache keys on voice + text,
   * so a segment read under any other voice would always look cold.
   */
  voice: string;
  /** Names the button while a press would start a run; omitted, the label is the state's own. */
  playLabel?: string;
  /** A press of play/pause while the run is not playing and not paused. */
  onPlay: () => void;
  onPause: () => void;
  onResume: () => void;
  /**
   * Every press of play/pause, BEFORE the intent is resolved — including a
   * press that resolves to nothing. The cell bar hangs its send-wait and
   * attention bookkeeping here; a surface without either omits it.
   */
  onPress?: () => void;
  /** Whether the play button pulses (`data-pulse`). Defaults to off. */
  pulse?: boolean;
  /** Whether a reply is on its way (`data-pending`). Defaults to off. */
  pending?: boolean;
  /** Rendered just before the play/pause button — the row's ◀. */
  before?: ReactNode;
  /**
   * Rendered between the play/pause button and the underline. The cell bar puts
   * its `next` control and a separator here, so the row's DOM order — and the
   * layout and tests keyed on it — is unchanged by the extraction.
   */
  between?: ReactNode;
  /**
   * The unit a press elsewhere would land on — the page's hovered block
   * (`PlayFromHere`). Its block is marked (`data-hint`). Omitted, nothing is
   * marked.
   */
  hintUnit?: number | null;
}

const PRIMARY = `${PRIMARY_BUTTON} ${SILENT_PHONE_HIDDEN}`;

/*
 * The buffering underline: a 4px read-out of the units, no gaps, not a
 * control. Blocks are equal and sit flush so a fully buffered answer reads as
 * one continuous green line.
 *
 * Out of flow, along the row's bottom edge: the underline sits BENEATH the
 * buttons, as in the mockup, and takes no width from them. Inline it was a
 * 60px-minimum flex item, which put the row's fixed content at ~410px and
 * clipped the eye off a 360px phone. The row's own padding (6px+) is deeper
 * than the 4px line, so it never touches a button.
 *
 * ...but not before the key has spoken (`data-empty`): no units, no segments,
 * nothing to draw — and the launcher pills share the line. Gone rather than a
 * bare 4px rail. The row is a fixed 56px either way.
 */
const SCRUB =
  "absolute left-0 right-0 bottom-0 flex items-stretch gap-0 h-1 p-0 bg-(--bg-elevated) data-[empty=1]:hidden " +
  SILENT_PHONE_HIDDEN;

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
 * The transport proper: the play/pause button and the buffering underline,
 * shared by the cell's {@link SpeechControlBar} and the document speech bar.
 * It knows nothing of arming, the queue, the answer pane or launchers — those
 * are the cell bar's, which passes what it needs in through the props and the
 * `between` slot.
 *
 * Returns a fragment, not a wrapper: the two controls sit directly in the
 * host's flex row, which is what the row's layout expects.
 *
 * The underline is a read-out, not a control: N equal blocks, one per unit
 * of the run's part (of the whole answer when nothing runs),
 * coloured by `segmentStateFor` (what is buffered, what plays, what is being
 * synthesized). It takes no pointer input and is hidden from assistive tech.
 */
export function SpeechTransport({
  id,
  state,
  units,
  durations,
  progress,
  range,
  voice,
  playLabel,
  onPlay,
  onPause,
  onResume,
  onPress,
  pulse = false,
  pending = false,
  before,
  between,
  hintUnit = null,
}: SpeechTransportProps) {
  // Told, not asked. The transport reads the cache during render, and progress
  // was its only other re-render trigger — which bounds staleness to ~250ms
  // while playing and to nothing at all while paused or stalled, because
  // neither publishes. `cascadeWarm` checks `run.active`, which a pause does
  // not clear, so warming continues while the bar is frozen: a user who pauses
  // to read the screen would watch a bar that has stopped telling the truth,
  // and a stall is when they are watching it hardest. The value is discarded —
  // subscribing IS the point, and the states are read below.
  useSyncExternalStore(subscribeCacheVersion, readCacheVersion);

  const intent = transportIntent(state);
  const label = (intent === "speak" && playLabel) || PLAY_PAUSE_LABEL[state];
  const { from, to } = range ?? { from: 0, to: units.length };

  /** Nothing under the cursor yet — see the play button's `disabled`. */
  const silent = state === "empty";

  const segmentStateAt = (index: number): SegmentState => {
    // Read from the cache rather than tracked, because the warming cascade
    // fills it from two places (the host's arrival warm and the player's
    // ladder) and neither reports to the bar. The playhead-vs-cache rule itself
    // lives in `segmentStateFor`.
    const state = segmentStateFor({
      index,
      playingIndex: progress?.unitIndex ?? null,
      // Keyed by `id`: a page's units ask its audio cache first.
      cache: unitCacheState(id, units[index], voice),
    });
    // A measured unit is one whose audio has been in the element: played, this
    // run, whether or not a run is still going. Only the bar has `durations`,
    // so this stays here; it never overrides the unit that is playing now.
    if (state !== "playing" && durations.has(index)) return "played";
    return state;
  };

  return (
    <>
      {before}

      <button
        type="button"
        title={label}
        aria-label={label}
        data-testid={`speech-bar-playpause-${id}`}
        data-speech={state}
        data-icon={intent}
        // Told by the host — see `data-pulse` on the cell bar for why the bar
        // caps what the header does not.
        data-pulse={pulse ? "1" : "0"}
        data-pending={pending ? "1" : "0"}
        className={PRIMARY}
        // Genuinely `disabled` when nothing has ever been under the cursor, and
        // only then. `empty` is not "on its way" — no press can put anything
        // there — so the control is taken out of the tab order too, rather than
        // being offered to a keyboard user as something to land on and fail to
        // work.
        //
        // `preparing` keeps `aria-disabled` alone: the audio IS on its way, so
        // the button is announced as not-yet-live without being made
        // unreachable while it lands. That is the whole difference between the
        // two, and it is why this is a `state` test and not an `intent` one —
        // both raise intent `none`.
        disabled={silent}
        aria-disabled={intent === "none" || undefined}
        onClick={() => {
          // Above the intent branch, so the host hears a press whatever it
          // resolves to — pause and nothing included.
          onPress?.();
          if (intent === "pause") onPause();
          else if (intent === "resume") onResume();
          else if (intent === "speak") onPlay();
        }}
      >
        {intent === "pause" ? <Pause size={16} /> : <Play size={16} />}
      </button>

      {between}

      <div
        className={SCRUB}
        data-testid={`speech-bar-scrubber-${id}`}
        // Nothing to draw, so nothing to keep the rail for. The strip is
        // `flex: 1` and carries a `min-width` wide enough to be a scrubber; on
        // a silent key it has no segments, and holding that width would be a
        // blank gap taking the space anything beside it is for. `SCRUB`
        // collapses it on this attribute.
        data-empty={silent ? "1" : undefined}
        // A visual read-out, hidden from assistive tech: announcing it would
        // mean one item per unit, and an answer runs to fifteen of them.
        aria-hidden="true"
      >
        {units.slice(from, to).map((_unit, offset) => {
          const index = from + offset;
          const segment = segmentStateAt(index);

          return (
            <div
              // Index is the identity here: the block IS unit n of this
              // utterance, and a re-prepare rebuilds the array in place.
              key={index}
              // No `role`, no `tabIndex`, no `aria-label`, no handlers: this is
              // a graphic, not a control. `title` stays as a hover tooltip; an
              // `aria-hidden` subtree never announces it.
              title={`Unit ${offset + 1} of ${to - from}`}
              data-testid={`speech-bar-segment-${id}-${index}`}
              data-segment={segment}
              data-hint={index === hintUnit ? "1" : undefined}
              className={SEG}
              // Equal blocks: the axis is units, whatever their lengths.
              style={{ width: `${100 / (to - from)}%` }}
            />
          );
        })}
      </div>
    </>
  );
}

export default SpeechTransport;
