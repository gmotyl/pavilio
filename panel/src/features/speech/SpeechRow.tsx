import type { ReactNode, RefObject } from "react";
import { useRowFocus } from "./usePlayerFocus";

export interface SpeechRowProps {
  /** The host key the row speaks for — a session id on a cell, a `doc:` key on a page. */
  speechKey: string;
  /** The row's first control: the cell's speech-mode switch, the page's cache toggle. */
  lead: ReactNode;
  /** After the lead: the cell's answer steps and starts. */
  children?: ReactNode;
  /** Before the trail: the cell's launchers and the speech player, the page's cached share. */
  middleExtra?: ReactNode;
  /** The row's last control(s): the cell's eye (+ queue pill), the page's clear-cache icon. */
  trail: ReactNode;
  /** The root's test id is `<prefix>-<key>`. */
  testIdPrefix: string;
  /**
   * Whether an answer pane sits under the row (`data-answer-open`): the
   * row drops the hairline against the terminal on it. Cell only.
   */
  answerOpen?: boolean;
  /** The cell has never spoken (state `empty`): `data-silent="1"` on the row root. Cell only. */
  silent?: boolean;
  /**
   * The buffering underline of the player the row holds: drawn as the row's bottom edge, and
   * `data-rail` on the root while it is. Absent with no player in the row.
   */
  underline?: ReactNode;
  /** The row's root, for the page's adapter to measure. */
  rowRef?: RefObject<HTMLDivElement | null>;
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
 * wearing the full-size desktop row and cut the eye off. Inline-size only: the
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
 *
 * `data-rail`: the same, for the same reason, while the row holds the player in
 * its rail form. The buffering underline is then the row's bottom edge, 4px over
 * the hairline's place and the full width of the row: out of flow (`UNDERLINE`),
 * so the row is 56px with it and without.
 */
const ROOT =
  "group/bar relative flex-none @container bg-(--speech-surface) border-b border-b-(--border-strong) data-[answer-open=1]:border-b-transparent data-rail:border-b-transparent";

/** Over the hairline: the root's padding box ends 1px above its bottom edge. */
const UNDERLINE = "absolute inset-x-0 -bottom-px h-1";

/*
 * The cell's six buttons fit at every width, so no width hides one: below 410px
 * they are 40px with a 2px gap, 6 x 40 + 5 x 2 + 8 = 258px in all. Only a silent
 * cell on a phone hides its steps and starts (`SILENT_PHONE_HIDDEN`).
 */
const ROW =
  "relative flex items-center gap-1.5 px-2 py-1.5 h-14 @max-[410px]:gap-0.5 @max-[410px]:px-1 @max-[410px]:[--speech-btn:40px]";

/**
 * The one speech row: the root and its flex row, and the gesture isolation that
 * keeps a press on the row from reaching a draggable/focusing container. The
 * surfaces are slot-filling adapters — `SpeechControlBar` on a cell,
 * `DocumentSpeechBar` on a page. No transport is the row's own: it is on the
 * speech player, which a speaking cell with room has among its slots (`CellPlayer`).
 */
export function SpeechRow({
  speechKey,
  lead,
  children,
  middleExtra,
  trail,
  testIdPrefix,
  answerOpen,
  silent,
  underline,
  rowRef,
}: SpeechRowProps) {
  const root = useRowFocus(speechKey, `${testIdPrefix}-eye-${speechKey}`);
  return (
    <div
      ref={(node) => {
        root.current = node;
        if (rowRef) rowRef.current = node;
      }}
      className={ROOT}
      data-testid={`${testIdPrefix}-${speechKey}`}
      data-answer-open={answerOpen === undefined ? undefined : answerOpen ? "1" : "0"}
      // Present or absent, never "0": the row keys on presence, and a
      // page row (which never passes it) must not match by accident.
      data-silent={silent ? "1" : undefined}
      data-rail={underline ? "" : undefined}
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

        {children}

        {middleExtra}

        {trail}
      </div>
      {underline ? <div className={UNDERLINE}>{underline}</div> : null}
    </div>
  );
}

export default SpeechRow;
