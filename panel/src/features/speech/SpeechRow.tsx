import { ChevronLeft, ChevronRight, Play, SkipBack, SkipForward } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { RateButton } from "./RateButton";
import { ROW_BUTTON, SECTION_BUTTON, SILENT_PHONE_HIDDEN, UNIT_STEP_BUTTON } from "./rowClasses";
import { SpeechTransport } from "./SpeechTransport";
import type { GridSpeech } from "./types";

/**
 * Steps around play/pause. The unit steps (◀ ▶) walk the units of the playing
 * utterance and exist on a cell and on a page; the answer steps (⏮ ⏭) walk the
 * cell's answer queue — a page has none, so it omits them.
 */
export interface SpeechRowStepControls {
  onPrevious?: () => void;
  onNext?: () => void; // answer steps — cell only
  canPrevious?: boolean;
  canNext?: boolean;
  onPrevUnit: () => void;
  onNextUnit: () => void; // unit steps — cell and page
  canPrevUnit: boolean;
  canNextUnit: boolean;
  /** The next unit is still synthesizing: ▶ turns red (still clickable). */
  nextUnitLoading?: boolean;
}

export interface SpeechRowProps {
  /** The host key the row speaks for — a session id on a cell, a `doc:` key on a page. */
  speechKey: string;
  /**
   * The panel's one speech host. Passed rather than read from context because
   * the cell bar is handed its host as a prop (and its suites mount it bare);
   * a page adapter passes `usePanelSpeech()`.
   */
  speech: GridSpeech;
  /**
   * The voice the key's units were synthesized in. Resolved by the adapter:
   * a cell's voice comes from terminal-side state speech may not import.
   */
  voice: string;
  /** The row's first control: the cell's speech-mode switch, the page's cache toggle. */
  lead: ReactNode;
  /** The row's last control(s): the cell's eye (+ queue pill), the page's clear-cache icon. */
  trail: ReactNode;
  /**
   * The project whose playback speed the row's rate button shows, right after
   * the scrubber. Resolved by the adapter (a cell's comes from terminal-side
   * state); absent — a page outside any project — means no button.
   */
  project?: string;
  /** Between the scrubber and the trail: the cell's launchers, the page's cached share. */
  middleExtra?: ReactNode;
  /** Transport extras: the cell passes previous/next; a page passes none. */
  stepControls?: SpeechRowStepControls;
  /**
   * The "80/20" start, directly after play, which then is the Answer body's
   * start and is named so. Cell only: a page has no parts.
   */
  sectionStart?: { enabled: boolean; onPlay: () => void };
  /** The unit a hovered block would start at (`PlayFromHere`): its segment is outlined. */
  hintUnit?: number | null;
  /**
   * Prefix of the row's own test ids — the root is `<prefix>-<key>`, the answer
   * steps `<prefix>-previous-<key>` / `<prefix>-next-<key>` and the unit steps
   * `<prefix>-prev-unit-<key>` / `<prefix>-next-unit-<key>`. `"speech-bar"`
   * keeps the cell's ids.
   */
  testIdPrefix: string;
  /** Every play/pause press, before its intent resolves — see `SpeechTransport`. */
  onPress?: () => void;
  /** Whether the play button pulses. */
  pulse?: boolean;
  /** Whether a reply is on its way. */
  pending?: boolean;
  /**
   * Whether an answer pane sits under the row (`data-answer-open`): the
   * row drops the hairline against the terminal on it. Cell only.
   */
  answerOpen?: boolean;
  /** The cell has never spoken (state `empty`): `data-silent="1"` on the row root. Cell only. */
  silent?: boolean;
  /** The row's ground: the cell's dark rail over the terminal, or the page's card. Defaults to `cell`. */
  surface?: "cell" | "page";
}

/*
 * Speech control bar — layout A of
 * `projects/pavilio/mockups/2026-09-14-speech-control-bar-options.html`: one
 * 56px rail with 44px tap targets, sitting between the cell header and the
 * xterm.
 *
 * IN FLOW, and that is not a style choice either. `TerminalView` runs
 * `new ResizeObserver(() => inst.fit())` with no coalescing, and `inst.fit()`
 * refreshes the terminal AND sends a PTY resize even when nothing changed. The
 * bar used to float over the xterm to keep that from firing when a control
 * appeared. Its height is now RESERVED FROM MOUNT instead, which cuts the same
 * chain at its first link: the observed box is settled before the cell has
 * spoken, so no arrival can change it. The one remaining trigger is the user's
 * own hide toggle, which `TerminalView` answers with a single deliberate fit.
 *
 * The card chrome goes with the overlay. Nothing sits behind an in-flow row to
 * blur, and a floating panel's radius and drop shadow would draw an edge where
 * there is now a seam. What separates the row from the terminal is ground
 * colour — `--speech-surface`, against the xterm's own #1a1b26 — with
 * one hairline for the seam itself.
 *
 * Tokens are the panel's own (index.css `:root`) rather than the mockup's
 * literals; the one exception is the green, which is the Tokyo-Night #9ece6a
 * the speak control and the activity LED already share.
 *
 * `@container`: the row's compaction keys off THIS box, not the viewport: a
 * tile in a many-column grid is far narrower than the screen and its cell
 * clips (`overflow-hidden`), so a viewport query would leave a 160-400px tile
 * wearing the ~500px desktop row and cut the eye off. Inline-size only: the
 * width never depends on the row's content, which is what makes it safe.
 *
 * `data-[answer-open=1]`: the hairline is the row's seam against the XTERM;
 * the pane is absolutely positioned at the terminal area's `top: 0`, which is
 * that very edge, and it paints the row's own ground. So with the pane open
 * the line is not a seam between two surfaces — it is a break drawn across the
 * middle of one. The COLOUR goes, not the border: `border-bottom: 0` would take
 * a pixel out of the row's height every time the pane opened, and the terminal
 * wrapper under it would change size — the uncoalesced `ResizeObserver` in
 * `TerminalView` answers that with `inst.fit()` and a PTY resize, which is the
 * chain the whole in-flow row exists to avoid. Transparent keeps the box
 * exactly where it was and lets the row's background paint through, because a
 * background fills the border box.
 */
const CELL_ROOT =
  "group/bar flex-none @container bg-(--speech-surface) border-b border-b-(--border-strong) data-[answer-open=1]:border-b-transparent";

/*
 * The document speech bar under a viewer's action row. The cell's dark
 * ground and xterm seam mean nothing on a page, so here the bar is a surface
 * card in the panel's own tokens, and its buttons hover to `--bg-hover`.
 */
const PAGE_ROOT =
  "group/bar flex-none @container bg-(--bg-surface) border border-(--border-subtle) rounded-lg [--speech-btn-hover:var(--bg-hover)]";

/*
 * The cell's nine buttons, with the separators hidden (below 510px) and the
 * underline out of flow: 9 x 44 + 8 gaps x 6 + 16 padding = 460px, so below
 * that the row is compact: 9 x 40 + 8 x 2 + 8 = 384px, and below that 9 x 36 +
 * 8 x 2 + 8 = 348px, so everything stays down to 350px. Below 350px the whole-answer steps (⏮ ⏭) go; the swipe on
 * the answer pane replaces them and the unit steps (◀ ▶) remain.
 */
const ROW = "relative flex items-center gap-1.5 px-2 py-1.5 h-14 @max-[460px]:gap-0.5 @max-[460px]:px-1";

const ANSWER_STEP = `${ROW_BUTTON} @max-[350px]:hidden ${SILENT_PHONE_HIDDEN}`;
const UNIT_STEP = `${UNIT_STEP_BUTTON} ${SILENT_PHONE_HIDDEN}`;

/*
 * The two separators are 1px items that each add a gap: with them and the
 * "80/20" start's play glyph the row's fixed content is about 500px. Below
 * 510px both go, and the buttons' own gaps do the separating (the mockup draws
 * no separators).
 */
const SEP = `w-px h-[22px] flex-none bg-(--border-subtle) @max-[510px]:hidden ${SILENT_PHONE_HIDDEN}`;

/**
 * The one speech row: the root and its flex row, the gesture isolation
 * that keeps a press on the row from reaching a draggable/focusing container,
 * and the transport + scrubber read from the host by `speechKey`.
 *
 * Order inside the row: lead, separator, [⏮ previous answer], [◀ previous
 * unit], play/pause, ["80/20" start], [▶ next unit], [⏭ next answer, separator], scrubber,
 * [rate button], middleExtra, trail. The surfaces are slot-filling
 * adapters — `SpeechControlBar` on a cell, `DocumentSpeechBar` on a page.
 */
export function SpeechRow({
  speechKey,
  speech,
  voice,
  lead,
  trail,
  middleExtra,
  project,
  stepControls,
  sectionStart,
  hintUnit = null,
  testIdPrefix,
  onPress,
  pulse,
  pending,
  answerOpen,
  silent,
  surface = "cell",
}: SpeechRowProps) {
  const state = speech.stateFor(speechKey);
  const units = speech.unitsFor(speechKey);
  // External stores, not fields: the playhead moves ~4 times a second and one
  // host serves the whole panel, so each row takes its own snapshot and an
  // unchanged one re-renders nothing.
  const progress = useSyncExternalStore(speech.subscribeProgress, () =>
    speech.progressFor(speechKey),
  );
  const range = useSyncExternalStore(speech.subscribeProgress, () => speech.runRangeFor(speechKey));
  // Sourced apart from `progress`: a finished run has no playhead and still
  // has a timeline.
  const durations = useSyncExternalStore(speech.subscribeProgress, () =>
    speech.unitDurationsFor(speechKey),
  );

  // Disabled wins: a button with no next unit is never the loading red.
  const loadingNext = !!stepControls?.nextUnitLoading && !!stepControls.canNextUnit;

  return (
    <div
      className={surface === "page" ? PAGE_ROOT : CELL_ROOT}
      data-testid={`${testIdPrefix}-${speechKey}`}
      data-answer-open={answerOpen === undefined ? undefined : answerOpen ? "1" : "0"}
      // Present or absent, never "0": the row keys on presence, and a
      // page row (which never passes it) must not match by accident.
      data-silent={silent ? "1" : undefined}
      // A cell header is `draggable` and a cell root focuses on click, so every
      // gesture that could reach either stops here.
      draggable={false}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className={ROW}>
        {lead}

        <span className={SEP} data-sep="" />

        {stepControls?.onPrevious ? (
          <button
            type="button"
            title="Previous answer"
            aria-label="Previous answer"
            data-testid={`${testIdPrefix}-previous-${speechKey}`}
            className={ANSWER_STEP}
            disabled={!stepControls.canPrevious}
            onClick={stepControls.onPrevious}
          >
            <SkipBack size={16} />
          </button>
        ) : null}

        <SpeechTransport
          id={speechKey}
          state={state}
          units={units}
          durations={durations}
          progress={progress}
          range={range}
          voice={voice}
          playLabel={sectionStart ? "Play answer body" : undefined}
          onPlay={() => speech.onSpeak(speechKey)}
          onPause={() => speech.onPause(speechKey)}
          onResume={() => speech.onResume(speechKey)}
          onPress={onPress}
          pulse={pulse}
          pending={pending}
          hintUnit={hintUnit}
          // ◀ sits before play/pause and ▶, ⏭ after it, so they ride in the
          // transport's slots.
          before={
            stepControls ? (
              <button
                type="button"
                title="Previous unit"
                aria-label="Previous unit"
                data-testid={`${testIdPrefix}-prev-unit-${speechKey}`}
                className={UNIT_STEP}
                disabled={!stepControls.canPrevUnit}
                onClick={stepControls.onPrevUnit}
              >
                <ChevronLeft size={18} />
              </button>
            ) : undefined
          }
          between={
            <>
              {sectionStart ? (
                <button
                  type="button"
                  title="Play 80/20 section"
                  aria-label="Play 80/20 section"
                  data-testid={`${testIdPrefix}-section-${speechKey}`}
                  className={SECTION_BUTTON}
                  disabled={!sectionStart.enabled}
                  onClick={sectionStart.onPlay}
                >
                  <Play size={14} />
                  <span>80/20</span>
                </button>
              ) : null}

              {stepControls ? (
                <>
                  <button
                    type="button"
                    title={loadingNext ? "Next unit (still loading)" : "Next unit"}
                    aria-label="Next unit"
                    data-testid={`${testIdPrefix}-next-unit-${speechKey}`}
                    data-loading={loadingNext ? "true" : undefined}
                    className={UNIT_STEP}
                    disabled={!stepControls.canNextUnit}
                    onClick={stepControls.onNextUnit}
                  >
                    <ChevronRight size={18} />
                  </button>

                  {stepControls.onNext ? (
                    <button
                      type="button"
                      title="Next answer"
                      aria-label="Next answer"
                      data-testid={`${testIdPrefix}-next-${speechKey}`}
                      className={ANSWER_STEP}
                      disabled={!stepControls.canNext}
                      onClick={stepControls.onNext}
                    >
                      <SkipForward size={16} />
                    </button>
                  ) : null}

                  <span className={SEP} data-sep="" />
                </>
              ) : null}
            </>
          }
        />

        {project ? <RateButton project={project} /> : null}

        {middleExtra}

        {trail}
      </div>
    </div>
  );
}

export default SpeechRow;
