import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import PaneResizer from "../shell/PaneResizer";
import { useResizableRow, type RowBounds } from "../shell/useResizableRow";
import { preferences, type ComposerShortcut } from "../../preferences/declarations";
import { usePreference } from "../../preferences/usePreference";
import { alerts } from "../alerts/store";
import {
  armRetryOffer,
  beginRetryTicket,
  clearRetryTicket,
  consumeRetryOffer,
  useRetryOffered,
} from "./answerRetry";
import {
  clearDraft,
  getDraft,
  holdCaret,
  onDraftCleared,
  releaseCaret,
  setDraft,
  takeHeldCaret,
} from "./composerDrafts";
import { imageFromClipboardItems, uploadPastedImage } from "./imagePaste";
import { submitToPty, type SubmitFailure } from "./ptySubmit";
import { projectOfSession } from "./sessionProject";
import { reconnectOnActivate } from "./terminalInstances";
import { dismissAttentionOnArrival } from "./attentionArrival";
import { CommandPicker, type CommandPickerHandle, type PickerKey } from "./CommandPicker";
import type { SkillEntry } from "./commandSource";
import { expandCommand } from "./expandCommand";
import { useTerminalConnection } from "./useTerminalConnection";

/**
 * How far the composer may be dragged, and how far one arrow key moves it.
 *
 * The number is the height of the FIELD's row — the field and the send button
 * beside it. The chip row above it is a row of its own and is not counted: it
 * is always drawn (the `/ skills` chip), it wraps when attachments pile up,
 * and a chip row inside a fixed height could only ever be paid for out of the
 * field.
 *
 * The floor is one line plus the field's own padding and border (34px) plus
 * the row's padding (13px), rounded up — below that the box shows less than
 * what is being typed into it. The ceiling is deliberately short of the pane:
 * the composer eats the answer it is a reply to, and a field taller than the
 * text above it has stopped being a reply to it.
 */
export const ANSWER_COMPOSER_BOUNDS: RowBounds = { min: 48, max: 320, step: 12 };
const BOUNDS = ANSWER_COMPOSER_BOUNDS;

/**
 * The mobile field's height floor and ceiling, in ROWS rather than pixels.
 *
 * There is no drag on a touch viewport — `isMobile` below renders no grip at
 * all — so the field has no stored height to clamp between; what it has
 * instead is a reply that keeps growing while it is typed. The floor is what
 * `rows={MOBILE_COMPOSER_MIN_ROWS}` already draws before a single character
 * has grown into it, so the field never reads as shrinking past its own
 * starting size. The ceiling is short of the pane for the same reason the
 * desktop bound is short of the answer above it: a reply tall enough to fill
 * the screen has stopped being a REPLY, and six rows is where this pane draws
 * that line — past it the field scrolls internally instead of pushing the
 * send button off screen.
 */
const MOBILE_COMPOSER_MIN_ROWS = 2;
const MOBILE_COMPOSER_MAX_ROWS = 6;

/**
 * The desktop row grows with its content up to this many rows of the field
 * (or the dragged height, if that is taller), then the field scrolls.
 */
const DESKTOP_COMPOSER_MAX_ROWS = 10;

/**
 * The line height the cap falls back to when `getComputedStyle` cannot report
 * one in pixels.
 *
 * The field's class writes `leading-[1.5]` (`line-height: 1.5`) —
 * unitless, which is the CSS author's way of saying "1.5 times whatever the
 * font size is" rather than a fixed box. A real browser resolves that to a
 * pixel `getComputedStyle` value; a host with no stylesheet loaded — jsdom in
 * a test, most of all — reports `"normal"` or hands back the bare `"1.5"`
 * with no unit, and either one is the wrong number of pixels to multiply six
 * rows by. This is a plain guess at the field's actual line box (12px type at
 * 1.5) rather than a derivation, so the cap stays a sane height instead of
 * caching a `NaN`.
 */
const FALLBACK_LINE_HEIGHT_PX = 20;

/**
 * What the pane says when the socket refused one half of a submit.
 *
 * Two sentences, because the two failures leave the reply in two different
 * places and the user's next move differs. A refused BODY never left the
 * browser, so the text is still in the field and the whole of the news is that
 * it did not go. A refused RETURN left the body in the TUI's prompt with
 * nobody having pressed Enter on it — the field is legitimately empty, and
 * saying "not sent" there would be a lie that sent the user looking for text
 * that is sitting in the terminal underneath.
 */
const FAILURE_TEXT: Record<SubmitFailure, string> = {
  body: "Not sent — the terminal is not connected. Your reply is still here.",
  return: "Sent but not submitted — the terminal disconnected. The line is in the prompt below.",
};

/**
 * What the pane says while a submit is still in flight.
 *
 * A verdict is no longer always immediate. A refused body now rebuilds the
 * cell's socket and offers the frame to the replacement, and `ptySubmit`
 * bounds that wait at `RECONNECT_WAIT_MS` — three seconds. For those three
 * seconds the reply sits in a full field with nothing visibly happening, and a
 * full field after Enter is precisely what a SWALLOWED keystroke looks like:
 * the user's obvious next move is to press Enter again, which is the double
 * send this would rather not invite.
 *
 * So the wait is named, and it takes the same row the verdict will. That row
 * is the same fact at an earlier moment — this submit's standing — and a
 * second surface saying "sending" one line above where "not sent" appears
 * would be two places to look for one answer.
 */
const PENDING_TEXT = "Sending… waiting for the terminal.";

/**
 * What the retry writes, and the whole of what it writes.
 *
 * Spelled out here rather than imported from `ptySubmit` because it is NOT
 * that module's return: the retry does not go through `submitToPty` at all
 * (see {@link AnswerComposer}), so borrowing the constant would imply a
 * relationship between the two writes that deliberately does not exist.
 */
const RETRY_RETURN = "\r";

/**
 * The `/token` that starts at `at` in `text` — the slash and every
 * non-whitespace character after it — or null when there is no slash there any
 * more. The picker's query is this token minus its slash, and a pick replaces
 * exactly this token.
 */
function slashToken(text: string, at: number): string | null {
  if (text[at] !== "/") return null;
  return /^\/\S*/.exec(text.slice(at))?.[0] ?? null;
}

/**
 * Where a single `/` was just typed at a word start, or null when the change
 * from `before` to `after` is anything else.
 *
 * Only a one-character insertion counts — a keystroke, not a paste — and only
 * when the slash has the draft's start or whitespace before it: `cd /tmp`
 * opening the picker is the accepted cost, `see src/` must not. Typing `/` over
 * a selection replaces it, so the length does not grow by one and it stays text.
 *
 * The slash must also have whitespace or the draft's end after it: in
 * `fix /note` the picker would read `note` as its query and a pick would
 * replace the user's own word.
 */
function slashTypedAt(before: string, after: string, caret: number): number | null {
  const at = caret - 1;
  if (after.length !== before.length + 1 || at < 0 || after[at] !== "/") return null;
  if (after.slice(0, at) + after.slice(caret) !== before) return null;
  if (caret < after.length && !/\s/.test(after[caret])) return null;
  return at === 0 || /\s/.test(after[at - 1]) ? at : null;
}

/** The file a path ends in — the chip's whole text. */
function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/**
 * Whether a composer field inside `within` holds the keyboard — the reply being
 * typed there is the user's, and the pane's root focus and the terminal's own
 * focus-on-visible both yield to it (see the focus-and-caret effect in
 * {@link AnswerComposer}).
 */
export function composerFieldHasFocus(within: Element | null): boolean {
  const active = document.activeElement;
  return (
    within !== null &&
    active instanceof HTMLTextAreaElement &&
    active.hasAttribute("data-composer-field") &&
    within.contains(active)
  );
}

export interface AnswerComposerProps {
  sessionId: string;
  /**
   * The cell's own PTY write — `TerminalView`'s `send`, read off the live
   * instance at call time, the same one the bar's launcher pills use.
   *
   * The raw write, not a wrapped one: a submit is TWO writes now (see
   * `ptySubmit`), and anything the pane wants to do once per submit belongs in
   * {@link onSubmitted} rather than on a write it would then see twice.
   *
   * It reports whether the frame reached an OPEN socket, and this field is the
   * reason that boolean exists: a reply cleared on the strength of a write
   * that was silently dropped is a reply the user cannot get back.
   */
  send: (data: string) => boolean;
  /**
   * Desktop only: the tallest the field's row may GROW to, in px — the pane's
   * applied height minus its other rows and the body's floor. Without it a long
   * reply in a short pane pushes the key hint and drag row out of the pane and
   * over the terminal. Never below the stored height (the pane's floor already
   * reserves that). Absent: no limit beyond the ten-row cap.
   */
  maxRowHeight?: number;
  /**
   * A draft has just gone out. Raised at the moment the body is written, and
   * only then — the pane hands its body over to the waiting state here,
   * because it is the pane that knows which answer the draft was a reply to.
   *
   * Not raised at all for a submit the socket refused, and raised late rather
   * than early for one that had to queue behind another: a submit is written
   * when its turn comes, and the wait is about the write.
   *
   * `generation` is this send's retry ticket, passed through so the pane's push
   * into that ticket can be recognised as stale — a submit written after the
   * reconnect wait may be reporting for a draft the user has already replaced.
   * Absent on the retry press, which has no live ticket left to write into.
   */
  onSubmitted: (generation?: number) => void;
}

const MONO = 'font-[family-name:"JetBrains_Mono",monospace]';

/*
 * A drag handle as its own 7px row — the composer's, between the chip row and
 * the field, and the pane's, at its foot — rather than a rail floating on an
 * edge, where it would sit on the last pixels of whatever row ended up beneath
 * it. Positioned, because the `PaneResizer` inside is absolutely placed. Both
 * wear the same bar: the same gesture in the same place on a different box.
 */
export const GRIP_ROW =
  "relative flex-none h-[7px] grid place-items-center cursor-ns-resize bg-(--speech-surface)";
export const GRIP_BAR = "block w-[34px] h-[2px] rounded-[1px] bg-(--border-strong)";

/*
 * The chip row: its own row between the grip and the field's row, OUTSIDE the
 * height the grip drags — inside it the always-drawn `/ skills` chip was paid
 * for out of the field. It carries the composer's seam with the body above.
 * The chip's own 4px margin plus the field row's 3px top padding is the settled
 * mockup's 7px between the chips and the field.
 */
const CHIP_ROW = "flex-none pt-[8px] px-[12px] pb-0 bg-(--speech-surface) border-t border-t-(--border-subtle)";

/** The command picker floats over the answer from here. */
const CHIPS = "flex-none relative flex flex-wrap gap-[4px]";

/*
 * What every chip in the row shares. A thumb, not a pointer: on a phone each
 * chip — `/ skills`, each quick reply, each attachment — is a 32px touch target
 * on its own, not only when a taller neighbour stretches its line.
 */
const CHIP =
  "inline-flex items-center gap-[5px] mb-[4px] border text-[11px] overflow-hidden whitespace-nowrap " +
  "text-ellipsis max-md:min-h-[32px]";

/*
 * The `/ skills` chip and the quick replies are controls, not files: the neutral
 * pill, never the attachment's blue.
 */
const PILL =
  "flex-none py-[2px] px-[9px] rounded-[999px] bg-(--bg-elevated) border-(--border-default) " +
  "text-(--text-secondary) cursor-pointer";

/** The `/ skills` chip: the picker's visible door, the accent only on the slash. */
const COMMAND_CHIP =
  `${CHIP} ${PILL} max-w-full [&:hover]:border-(--accent) [&:hover]:text-(--text-primary) ` +
  "aria-expanded:border-(--accent) aria-expanded:text-(--text-primary)";

/*
 * A quick reply: capped in width so a 24-character label cannot widen the
 * row; the label inside carries the ellipsis (a flex container's bare text is
 * an anonymous item `text-overflow` never reaches). Down socket: the press
 * would send nowhere, so the chip says so.
 */
const SHORTCUT_CHIP =
  `${CHIP} ${PILL} max-w-[14em] [&:hover:not(:disabled)]:border-(--accent) ` +
  "[&:hover:not(:disabled)]:text-(--text-primary) disabled:opacity-45 disabled:cursor-not-allowed " +
  "max-md:py-[4px] max-md:px-[12px]";

const SHORTCUT_LABEL = "min-w-0 overflow-hidden whitespace-nowrap text-ellipsis";

/** An attached image, above the field: a textarea holds text, not elements. */
const ATTACHMENT_CHIP =
  `${CHIP} max-w-full pt-[2px] pr-[7px] pb-[2px] pl-[5px] rounded-[4px] bg-[rgba(96,165,250,0.14)] ` +
  "border-[rgba(96,165,250,0.3)] text-[#60a5fa]";

/*
 * The reply row. It paints the speech ground, not the well: the well is the
 * field's, so the send button beside it reads as part of the surface rather
 * than of the input. `items-end` parks the 34px button on the field's bottom
 * edge however tall the field has been dragged; `flex-none`, so a long answer
 * above never squeezes it.
 */
const COMPOSER_ROW = "flex-none flex items-end gap-[8px] pt-[3px] px-[12px] pb-[10px] bg-(--speech-surface)";

/*
 * The field's column — it takes the row's width and leaves the send button its
 * 34px. Stretched, because the row aligns its items to the bottom and this one
 * must still fill the height the grip dragged.
 */
const WELL = "flex-auto min-w-0 self-stretch flex flex-col min-h-0";

/*
 * The third ground: what YOU type is neither what the agent said nor what the
 * shell printed, so the well is darker than both the speech surface and the
 * xterm. `resize-none` because the grip IS the resize handle.
 */
const FIELD =
  `flex-auto w-full min-h-0 resize-none [outline:none] py-[7px] px-[9px] rounded-[6px] bg-[#101014] ` +
  `border border-(--border-default) ${MONO} text-[12px] leading-[1.5] ` +
  "text-[color:var(--text-primary,#c0caf5)] focus:border-(--border-strong) placeholder:text-(--text-muted)";

/*
 * The one control that survives the mobile collapse: on a phone there is no
 * Shift+Enter to explain and no grip to drag. `flex-none` keeps it square.
 */
const SEND =
  "flex-none w-[34px] h-[34px] grid place-items-center border-none rounded-[6px] bg-(--accent-dim) " +
  "text-(--accent) cursor-pointer [&:hover]:bg-[rgba(229,168,75,0.24)]";

/*
 * The strip under the field: the submit's standing, the retry offer and the
 * key hint share its furniture — the speech ground, a 13px gutter, small
 * monospace — so each reads as part of the composer rather than of the answer
 * above. The ground and gutter are the ROW's: the pane behind it is transparent
 * when the body fades, and a gutter made of a child's margin would show the
 * terminal through it.
 */
const STRIP = `flex-none pt-0 px-[13px] pb-[7px] bg-(--speech-surface) ${MONO}`;

/*
 * A refused submit, in `--red` on the ink and nothing else — the row lasts
 * only until the user types again. While a send is still in flight
 * (`data-state=pending`), `--text-secondary`: red would lie about a submit that
 * has not failed, and tertiary on this ground is 3.36:1, under AA's 4.5:1 for
 * 10px text; secondary is 6.43:1 (`AnswerComposer.reconnect.test.tsx`).
 */
const SEND_STATUS = `${STRIP} text-[10px] tracking-[0.02em] text-(--red) data-[state=pending]:text-(--text-secondary)`;

/*
 * A row of one, so the button keeps its own width instead of the pane's: a
 * click target the width of the pane for an action taken exactly once.
 */
const RETRY_ROW = "flex-none flex pt-0 px-[13px] pb-[7px] bg-(--speech-surface)";

/*
 * The accent, not `--red`: nothing has failed — it wears what the send button
 * wears. The speech ground stays under the tint so the contrast it is measured
 * on is its own, not borrowed from the row.
 */
const RETRY =
  `flex-none py-[3px] px-[9px] border-none rounded-[5px] ${MONO} text-[10px] tracking-[0.02em] ` +
  "text-(--accent) cursor-pointer " +
  "[background:linear-gradient(var(--accent-dim),var(--accent-dim)),var(--speech-surface)] " +
  "[&:hover]:[background:linear-gradient(rgba(229,168,75,0.24),rgba(229,168,75,0.24)),var(--speech-surface)]";

/** What the keys do, in the pane's dimmest ink. Desktop only. */
const HINT = `${STRIP} text-[9.5px] tracking-[0.04em] text-(--text-muted)`;

/**
 * The text field at the foot of the answer pane: a reply typed where the answer
 * is read, written straight to the cell's PTY.
 *
 * ## Why Enter sends and Shift+Enter does not
 *
 * The field is a reply to an agent, not a document: the overwhelmingly common
 * case is one line and a return, which is why Enter is the send key and carries
 * the `\r` the TUI submits on. Shift+Enter is left entirely alone — no
 * `preventDefault`, no handler — so the textarea's OWN newline insertion does
 * the multi-line case, caret position and undo stack included. A handler that
 * spliced a `\n` in by hand would have to reimplement both and would still lose
 * the browser's undo.
 *
 * An empty field swallows the Enter rather than sending a bare return: a return
 * with nothing in front of it reaches the agent as a prompt containing nothing,
 * which is the one thing a stray keystroke must not be able to do. Whitespace
 * counts as empty for the same reason — but what is SENT is never trimmed: the
 * text is the user's, and leading indentation in a pasted snippet is theirs too.
 *
 * While the command picker is open Enter is the picker's and never a send: it
 * inserts the highlighted skill, or closes the picker when nothing matches (a
 * literal `/clear`), and the NEXT Enter sends. A send that went out mid-search
 * would carry a half-typed query to the agent as if it were the reply.

 * ## Why the return is not part of the text that is sent
 *
 * `submitToPty` writes the body, and then the `\r` on a turn of its own. The
 * composer used to send `` `${text}\r` `` as one write, which is one websocket
 * frame and one `pty.write` — and a TUI with bracketed paste enabled reads a
 * burst like that as a PASTE, trailing return included. The reply landed in the
 * prompt and sat there unsubmitted, which is the bug the split fixes; the whole
 * of the reasoning is on `ptySubmit`.
 *
 * ## Why a pasted image goes the same way the terminal's does
 *
 * `imageFromClipboardItems` + `uploadPastedImage` are the terminal's own paste
 * pair, and the composer is their second caller rather than a second
 * implementation: the same POST, naming the same session, because the server
 * chowns the saved file to the OS user behind that session before the CLI can
 * read it. What differs is only where the path lands — spliced into the field
 * at the caret instead of written into the pty — and that it is spliced at all:
 * a path appended to the end would be in the wrong place in every reply that
 * says anything after "look at".
 *
 * The trailing space is the terminal handler's too (`terminal.paste(path + " ")`),
 * and for the same reason: the next word the user types must not run into the
 * filename.
 *
 * A failed upload says so. The terminal's handler can afford its silence — the
 * user is watching a pty that visibly did not change — but here the field would
 * simply sit there, and a paste that quietly did nothing is indistinguishable
 * from a clipboard that held nothing. `alerts.error` is the panel's own way of
 * saying it, the one the file explorer's failed moves already use.
 *
 * ## Why a refused send keeps the text
 *
 * The cell's `send` says whether the frame reached an OPEN socket. It used to
 * say nothing: a socket that was not OPEN took the guard, the write was
 * dropped in silence, `submitToPty` scheduled the return anyway and this field
 * cleared — so a reply typed while the socket was down was simply gone, with
 * no error and no way back to it. That is the bug Greg hit in use, and the
 * answer is the honest refusal rather than a queue: the text stays here, the
 * pane says it did not go, and the user resends it when the cell is back.
 *
 * Nothing is retried LATER. `reconnectOnActivate` already repairs a dead
 * socket the moment the user goes near the cell (ADR 0010), so the resend
 * costs a second keypress — whereas a reply flushed on some future reconnect
 * would arrive at whatever the agent had moved on to, answering a prompt that
 * is no longer on screen. What `ptySubmit` does offer is narrower: the socket
 * is rebuilt and the same frame offered to it once, inside this gesture.
 *
 * ## Why the draft is consumed by DELIVERY and not by pressing Enter
 *
 * That retry is why. The field used to be emptied before the submit and
 * refilled from `onFailed`, which was fair while a refusal was reported
 * synchronously — the clear and the restore happened in the same frame and
 * neither was ever seen. The reconnect made that callback up to three seconds
 * late, and the shortcut became two bugs at once.
 *
 * For those three seconds the user had an empty box, no failure notice and no
 * sign a send was in flight: the pane had thrown their reply away and said
 * nothing, which is the exact outcome this whole file exists to prevent. And
 * anyone who used the wait to type a NEW reply had it overwritten when the
 * late restore ran — the composer destroying text the user could see.
 *
 * So the draft is kept until the frame is DELIVERED, which is what the design
 * said all along: `onDelivered` is where the clear belongs, because it is the
 * first moment the reply exists anywhere but here. On a live socket that
 * callback runs inside the same event handler the Enter did, so nothing about
 * the ordinary send feels any slower; only the reconnect path lags, and
 * lagging is the truth there.
 *
 * The clear is CONDITIONAL, for the case above: it happens only if the field
 * still holds exactly the text that was submitted. A user who typed on during
 * the wait has a reply of their own in there, and a delivery three seconds
 * later has no claim on it — the frame that went was the old text, so the new
 * text is an unsent draft like any other. Compared with the alternatives —
 * clearing unconditionally (destroys it), or locking the field for the
 * duration (takes the box away for three seconds over a send that usually
 * succeeds) — leaving a moved-on field alone is the only option that never
 * loses a character.
 *
 * A refused RETURN still clears, because the body reached the prompt: the
 * clear happened at delivery, one turn earlier, and putting the text back now
 * would give the user two copies of one reply.
 *
 * The notice is a row of the pane, not a toast, and it carries `role="alert"`.
 * A refusal is about the text still in this field, so it belongs beside the
 * field; and it is the one thing here a sighted user learns from a colour, so
 * it has to be announced rather than merely drawn. It clears on the next
 * keystroke and on the next submit, because either one means the user has
 * already read it and moved.
 *
 * ## Why Escape is not handled here
 *
 * Nothing in the pane closes on Escape: only the eye and Alt+Shift+O do, so
 * the field lets the key go like any other.
 *
 * The one exception is the command picker. While it is open the field takes
 * Escape first, closes the picker, and stops the key there; once the picker
 * is closed Escape passes untouched again.
 *
 * ## Why the text is mirrored into a module store
 *
 * `useState` is the field's value, but it is not where the draft LIVES. The
 * pane is mounted only while it is open, so every close destroys this
 * component — and a reply is typically written in the middle of reading, with
 * a glance back at the terminal underneath. `composerDrafts` outlives the
 * mount, so the field is seeded from it and every change is written back to
 * it. The only thing that clears it is the send that consumed it: closing the
 * pane, a new answer arriving and unmounting all leave it exactly where it was.
 *
 * The seed is read once, as the initial state, because a cell's `sessionId` is
 * fixed for the life of its pane — a composer never changes which agent it is
 * replying to.
 *
 * ## Why there is a send button as well as a key
 *
 * `submit` is one function and both controls call it, so the button is not a
 * second path to the PTY — it is the same one with a pointer on it. It earns
 * its place on a phone, where Enter is the only key there is and a hint line
 * naming Shift+Enter would be describing a keyboard that is not there: the
 * hint and the grip drop on a touch viewport, and the button is what is left.
 *
 * ## Why the pasted-image chip is beside the field and not inside it
 *
 * design.md draws the chip INSIDE the well with the path still under it as
 * editable text. A `<textarea>` holds text, not elements, so that drawing
 * cannot be built as drawn without giving up the editing — and the editing is
 * the shipped behaviour Greg tested by hand and asked to keep (the path is
 * spliced at the caret; typing over it points the reply somewhere else). So
 * the chip stands above the field instead, and it is DERIVED from the text
 * rather than kept beside it: `pasted` records what the uploads put there, and
 * a chip is drawn only while its path is still in the reply. Edit the path
 * away and the chip goes with it, because there is no longer an attachment of
 * that name to name.
 *
 * ## Why the height is the row hook's and not a CSS constant
 *
 * `useResizableRow(answerComposerHeight, BOUNDS, project)` with a `PaneResizer`
 * on the `top` edge: dragging upward grows the field into the answer above it,
 * which is the only direction there is room in. The hook reports `isMobile` but
 * applies nothing — the consumer decides — and here that decision is the whole
 * of the mobile case: no grip (an 8px rail under the thumb that is scrolling
 * the pane), no hint, no STORED height at all — instead the field grows itself
 * from `scrollHeight`, up to six rows, and the mechanism for that is the
 * `useLayoutEffect` above this component.
 *
 * ## Why the height's scope is looked up rather than passed in
 *
 * The height is remembered per PROJECT, and this component is handed a
 * `sessionId` and nothing else — as is the pane above it, and the four
 * surfaces above that. `projectOfSession` reads the tab's own session list,
 * which is where `LauncherPills` already gets the project for its
 * `pavilio-session-start` argument and for the same reason; the whole of the
 * reasoning — including what happens when the list cannot name one, which is
 * that the field opens at its declared height and stores nothing until it can
 * — is on that function.
 */
export function AnswerComposer({ sessionId, send, onSubmitted, maxRowHeight }: AnswerComposerProps) {
  // Seeded from the store, not from `""`: this mount may be the second one for
  // a pane the user closed mid-sentence.
  const [text, setText] = useState(() => getDraft(sessionId));
  /**
   * Every path this composer's own pastes have put in the field. NOT the list
   * of chips — see the note on the component: a chip is shown only while the
   * path it names is still in the text, so this is the raw record and the text
   * is what decides.
   */
  const [pasted, setPasted] = useState<readonly string[]>([]);
  /**
   * The half of the last submit the socket refused, or null when the last
   * submit went. Not a count and not a history: a second refusal replaces the
   * first, because what the user needs to know is the state of the reply that
   * is in front of them now.
   */
  const [failure, setFailure] = useState<SubmitFailure | null>(null);
  /**
   * How many submits made from this field are still unsettled.
   *
   * A COUNT and not a boolean, and the boolean it replaces carried a comment
   * saying "at most one submit can be unsettled here at a time" that was
   * simply untrue. {@link submit} has no guard: a second Enter on a socket
   * that is flapping enqueues a second submit inside `ptySubmit`'s per-session
   * queue, and the two are then unsettled together. With a boolean, the FIRST
   * one to settle cleared it — so the second spent its whole three-second
   * reconnect wait with no row at all, which is an empty box and a send that
   * visibly did nothing: the exact symptom this row was added to remove.
   *
   * Nothing else needed to change with it. Each submit raises exactly one of
   * `onDelivered`/`onFailed` ({@link SubmitReport}), so every increment has
   * exactly one decrement, and a refused RETURN — the one case that raises
   * both — is raised for a submit whose delivery already decremented.
   *
   * {@link failure} stays a single value rather than a history for its own
   * reason: what the user needs is the standing of the reply in front of them,
   * not a log. A count is not a history; it is how many answers are still
   * owed.
   *
   * On a live socket this is raised and lowered inside one event handler, so
   * it is batched away and the user never sees it. It becomes visible exactly
   * where it is needed: a submit queued behind another, and the three-second
   * reconnect wait.
   */
  const [unsettled, setUnsettled] = useState(0);
  const pending = unsettled > 0;
  /**
   * Whether the store is offering this session its one manual Return.
   *
   * Read from a module store and not from state on purpose: the offer is made
   * two seconds after a submit, by a timer this component does not own, and it
   * has to survive the terminal-view remount that every layout change causes.
   * The whole of the reasoning — and why the ticket is not folded into
   * `answerWaiting` — is on `answerRetry`.
   */
  const retryOffered = useRetryOffered(sessionId);
  /** The quick replies the chip row carries, in the order Settings lists them. */
  const [shortcuts] = usePreference(preferences.composerShortcuts);
  /**
   * The shortcut chips are disabled while the socket is down: a one-press reply
   * the user cannot see go is a reply that may land after they have moved on.
   * `unattached` (no pooled instance in this browser) is not "down" — the
   * write is still attempted, exactly as the send button attempts it.
   */
  const offline = useTerminalConnection(sessionId) === "disconnected";
  /** The mobile auto-grow effect's own handle on the field — see below. */
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  /**
   * Where the command picker's `/token` starts in the draft, or null while the
   * picker is closed.
   *
   * A typed `/` opens the picker wherever it lands at a word start (see
   * `slashTypedAt`), and the `/ skills` chip puts its `/` at the caret, or
   * opens on the `/token` already under it (see `openPickerFromChip`), so it
   * can be anywhere in the draft. The query, the close rule and the insertion
   * below all read the token from this one position.
   *
   * The picker is open only while a `/token` is still at this position AND the
   * caret is inside it (see `onChange`). That is the close rule the trimmed
   * filter needs: `filterSkills` would still match `/pavilio-question ` and
   * keep an entry highlighted, so a space typed after the token must close the
   * picker, or the Enter meant to send would pick instead.
   */
  const [pickerAt, setPickerAt] = useState<number | null>(null);
  /** The highlighted option's element id — the field's `aria-activedescendant`. */
  const [activeOption, setActiveOption] = useState<string | null>(null);
  const pickerRef = useRef<CommandPickerHandle | null>(null);
  /** The field's column; a press outside it and the chip row closes the picker. */
  const wellRef = useRef<HTMLDivElement | null>(null);
  /** The chip row, which the picker floats over — see `wellRef`. */
  const chipRowRef = useRef<HTMLDivElement | null>(null);
  /** Where the caret goes once a pick's text has been committed to the field. */
  const pendingCaret = useRef<number | null>(null);
  /**
   * Bumped with every `pendingCaret` write, and what the effect that applies it
   * is keyed on. Not `text`: picking the command already typed in full leaves
   * the text unchanged, so an effect keyed on it would never run, the caret
   * would stay pending, and the next keystroke's render would snap the caret
   * back behind the token.
   */
  const [caretRequest, setCaretRequest] = useState(0);
  const placeCaret = (at: number): void => {
    pendingCaret.current = at;
    setCaretRequest((n) => n + 1);
  };
  /**
   * The skill names a `/<name>` is expanded for at send (D7) — in place,
   * wherever the `/` starts the draft or follows whitespace.
   *
   * The picker's list is gone by the time the user sends — it unmounts on the
   * pick — and `submit` must not wait on a fetch of its own: a send is timed
   * by `submitToPty` and the retry ticket, and an await in front of it would
   * move every one of those clocks. So the names are kept here, refreshed by a
   * one-shot load when the composer mounts and again whenever the picker's
   * own open loads the list, and a picked name is added the moment it is
   * picked (it is known by construction).
   *
   * Every load MERGES into the set rather than replacing it. The loads race —
   * the mount's own fetch can answer after the picker's, or fail while the
   * picker's succeeds — and a replace would let a late or partial answer drop
   * a name the user has just picked, sending `/<name>` verbatim. The cost is
   * that a skill deleted while this composer is mounted is still expanded,
   * to a path that is no longer there; the next mount starts empty again.
   *
   * Accepted degradation: a skill added to the workspace since the last load,
   * typed by hand without opening the picker, is sent verbatim — the same
   * text the user sees in the field, which the agent may still act on.
   * A ref, not state: it is read only at send and never drawn.
   */
  const knownSkills = useRef<Set<string>>(new Set());
  const learnSkills = useCallback((skills: readonly SkillEntry[]): void => {
    for (const skill of skills) knownSkills.current.add(skill.name);
  }, []);
  const pickerToken = pickerAt === null ? null : slashToken(text, pickerAt);
  const pickerOpen = pickerToken !== null;
  const pickerId = `command-picker-${sessionId}`;
  const { height, isMobile, handleProps } = useResizableRow(
    preferences.answerComposerHeight,
    BOUNDS,
    // The scope: a cell's reply box is as tall as the project's work wants it,
    // and a session id would be forgotten the next time the agent restarted.
    projectOfSession(sessionId),
  );

  /**
   * The mobile field grows with the reply instead of the pane scrolling to
   * keep it in view.
   *
   * Desktop's height is the grip's (`handleProps` / `PaneResizer` above), and
   * this effect leaves it alone entirely — on `isMobile === false` it returns
   * before reading or writing anything, so `style.height` is never touched by
   * it and the field goes on filling the row the desktop layout gives it.
   *
   * On mobile there is no grip to ask, so the field measures itself.
   * `"auto"` first, because `scrollHeight` on a field already sized to its
   * own last measurement reports THAT height back, never a smaller one — a
   * shrinking reply (an edit, or the clear on send) would otherwise only
   * ever grow. Collapsing first is what lets the field shrink as well as
   * grow, and it is why sending returns the field to its minimum with no
   * special case for it: the text clears, this effect reruns on the
   * now-empty value, and an empty field's natural `scrollHeight` is
   * `MOBILE_COMPOSER_MIN_ROWS` worth — the same floor `rows` already draws
   * it at before a single character has grown into it.
   *
   * `useLayoutEffect` rather than `useEffect`: the measurement has to run
   * against the DOM the keystroke that changed `text` just committed, and
   * before the browser paints — a plain effect would let a grown line flash
   * at the OLD height for a frame first.
   */
  useLayoutEffect(() => {
    if (!isMobile) return;
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = "auto";
    const parsedLineHeight = Number.parseFloat(getComputedStyle(field).lineHeight);
    const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : FALLBACK_LINE_HEIGHT_PX;
    field.style.height = `${Math.min(field.scrollHeight, MOBILE_COMPOSER_MAX_ROWS * lineHeight)}px`;
  }, [text, isMobile]);

  /**
   * The desktop row grows with the reply from the grip's height (its floor)
   * up to `max(that height, 10 rows)`; past that the field scrolls.
   *
   * The field is `flex: 1 1 auto` in a well stretched to the row, so while
   * stretched its `scrollHeight` is at least the row-derived height — reading
   * it then feeds the row's height back into itself and the row could only
   * ever grow. So, like the mobile path, the field is collapsed to its
   * collapsed size (`flex: none; height: 0px`) for the measurement and then
   * restored; `scrollHeight` is then content + the field's padding. The rest
   * of the row's chrome — the field's border and the row's own padding and
   * border — comes from computed styles, not an estimate. The row's height is
   * written straight to the DOM (no state, no extra render per keystroke);
   * React's `style` prop keeps the stored `height` and rewrites it only when
   * that changes, which reruns this effect anyway. A cleared field measures
   * small again, so sending lands back on the dragged height.
   */
  useLayoutEffect(() => {
    if (isMobile) return;
    const field = fieldRef.current;
    const row = field?.closest<HTMLElement>('[data-pane-row="composer"]');
    if (!field || !row) return;
    const px = (value: string | undefined): number => {
      const parsed = Number.parseFloat(value ?? "");
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const prevFlex = field.style.flex;
    const prevHeight = field.style.height;
    const prevScrollTop = field.scrollTop;
    // Collapsed to 0px, not `auto`: `auto` keeps the `rows={2}` box, a few px
    // taller than the declared default, which would lift an empty row above it.
    field.style.flex = "none";
    field.style.height = "0px";
    const natural = field.scrollHeight;
    field.style.flex = prevFlex;
    field.style.height = prevHeight;
    field.scrollTop = prevScrollTop;
    const fieldStyle = getComputedStyle(field);
    const rowStyle = getComputedStyle(row);
    const parsedLineHeight = Number.parseFloat(fieldStyle.lineHeight);
    const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : FALLBACK_LINE_HEIGHT_PX;
    const fieldPadding = px(fieldStyle.paddingTop) + px(fieldStyle.paddingBottom);
    const outer =
      px(fieldStyle.borderTopWidth) +
      px(fieldStyle.borderBottomWidth) +
      px(rowStyle.paddingTop) +
      px(rowStyle.paddingBottom) +
      px(rowStyle.borderTopWidth) +
      px(rowStyle.borderBottomWidth);
    const rowsCap = DESKTOP_COMPOSER_MAX_ROWS * lineHeight + fieldPadding + outer;
    const cap = Math.max(height, Math.min(rowsCap, maxRowHeight ?? Number.POSITIVE_INFINITY));
    const wanted = Math.min(Math.max(height, natural + outer), cap);
    row.style.height = `${wanted}px`;
  }, [text, isMobile, height, maxRowHeight]);

  /**
   * A pick's caret, applied after React has written the new value — setting
   * the selection before that would be undone by the value write moving the
   * caret to the end. The pick keeps focus in the field (the options take no
   * focus on press), so only the selection needs placing.
   */
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    const field = fieldRef.current;
    if (caret === null || !field) return;
    pendingCaret.current = null;
    field.setSelectionRange(caret, caret);
  }, [caretRequest]);

  /**
   * Focus and caret across a rebuilt cell — see `composerDrafts`.
   *
   * On mount: a caret held for this session means the composer this one
   * replaces was taken down while the user was typing in it, so this one takes
   * focus and the selection back, clamped to the restored text. With nothing
   * held (the eye, an auto-open on an arrival) nothing is focused — the field
   * still has no autofocus.
   *
   * On unmount: if the field holds focus, its selection is held for the next
   * mount. A LAYOUT effect on purpose: React runs layout cleanups before it
   * removes the host nodes, so here the field is still attached, still
   * `document.activeElement` and its selection still readable. A passive
   * cleanup runs after the removal, when focus is already on `<body>`.
   *
   * The removal may or may not blur the field: Chrome moves focus to `<body>`
   * without a blur event, other engines and jsdom may fire one. Either way it
   * comes after the hold is recorded, and React does not deliver an event on
   * a node already detached from its root, so `onBlur` never sees it.
   *
   * The hold is dropped again at the end of this task: the rebuilt composer
   * mounts in the same commit and has taken it by then. One nobody took — the
   * composer gone from the rebuilt pane, the pane closed from the
   * keyboard or with the speech row — must not focus a field opened later.
   *
   * Taking focus here counts as the user's own: `onFocus` runs and may repair
   * the socket, which is fine — the user was already in this field.
   */
  useLayoutEffect(() => {
    const field = fieldRef.current;
    const held = takeHeldCaret(sessionId);
    if (field && held) {
      const length = field.value.length;
      field.focus({ preventScroll: true });
      field.setSelectionRange(
        Math.min(held.start, length),
        Math.min(held.end, length),
        held.direction,
      );
    }
    return () => {
      if (!field || document.activeElement !== field) return;
      holdCaret(sessionId, {
        start: field.selectionStart,
        end: field.selectionEnd,
        direction: field.selectionDirection,
      });
      setTimeout(() => releaseCaret(sessionId), 0);
    };
  }, [sessionId]);

  /**
   * A spent draft empties whichever composer is mounted for the session — see
   * `onDraftCleared`. A layout effect so the subscription is in place in the
   * same commit as the mount, before any delivery can land.
   */
  useLayoutEffect(
    () =>
      onDraftCleared(sessionId, () => {
        setText("");
        setPasted([]);
      }),
    [sessionId],
  );

  /**
   * The composer's own load of the known skill names — see `knownSkills`.
   * Once per mount (the pane mounts the composer per open), silent on failure:
   * an empty set only means a hand-typed `/name` is sent as typed.
   */
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/skills");
        if (!res?.ok) return;
        const data: unknown = await res.json();
        if (live && Array.isArray(data)) learnSkills(data as SkillEntry[]);
      } catch {
        // The picker's load, or the next mount, will fill it in.
      }
    })();
    return () => {
      live = false;
    };
  }, [learnSkills]);

  /**
   * A press anywhere outside the field and the chip row (the picker is drawn
   * inside the chip row) closes the picker — the send button, the answer
   * above, another cell.
   *
   * Not `blur`: on a touch viewport a tap on an option can blur the field
   * before its click lands, and a picker closed by that blur would unmount the
   * very option being tapped. A press is decided by WHERE it lands, which an
   * option inside the chip row never fails. Tabbing away leaves the picker up; it
   * takes keys only through the field, so it holds nothing hostage meanwhile.
   */
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target instanceof Node ? e.target : null;
      if (target && (wellRef.current?.contains(target) || chipRowRef.current?.contains(target))) {
        return;
      }
      setPickerAt(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [pickerOpen]);

  /**
   * The picked entry's short form replaces the `/token` the user was filtering
   * with, and the caret is left right after it, because most skills take an
   * argument (D3). No trailing space: the spec puts the caret "immediately
   * after" `/<name>`, and the user's own space is what closes the token.
   *
   * The expansion to the portable instruction is NOT here: it happens on the
   * way out, at send (D7, Task 11). The field shows what the user picked.
   */
  const pick = (name: string): void => {
    if (pickerAt === null) return;
    // The store, not `text`: the same "now" the paste splice reads.
    const base = getDraft(sessionId);
    const token = slashToken(base, pickerAt) ?? "";
    const short = `/${name}`;
    knownSkills.current.add(name);
    const next = `${base.slice(0, pickerAt)}${short}${base.slice(pickerAt + token.length)}`;
    placeCaret(pickerAt + short.length);
    setDraft(sessionId, next);
    setText(next);
    setPickerAt(null);
    setActiveOption(null);
  };

  /** Close the picker, keeping the draft — Escape, or an Enter with nothing to pick. */
  const closePicker = (): void => {
    setPickerAt(null);
    setActiveOption(null);
  };

  /**
   * The `/ skills` chip: the same picker a typed `/` opens, reached by click.
   *
   * The `/` goes in AT THE CARET and the picker is opened on it, so the
   * query, the close rule and the pick all work exactly as for a typed slash
   * (see `pickerAt`). The caret and not the start because `expandCommand`
   * expands a known `/<name>` wherever it forms a token, in place (design F7):
   * `do some stuff use /pavilio-note` is sent as the sentence it reads as.
   *
   * For the `/` to be a token it needs whitespace (or the draft's start)
   * before it, so a space goes in first after a non-whitespace character;
   * and a space follows it when text follows, or the `/token` would swallow
   * that text as its query. The caret is left right after the slash.
   *
   * When the caret is already on a `/token` — inside it or at its end — no
   * second slash goes in: the picker opens on that token, the caret at its
   * end, so it is the query and a pick replaces it.
   *
   * The chip's mousedown is prevented, so the field keeps the focus (and its
   * caret); the `focus()` below is for a field that was not focused to begin
   * with, where the caret is wherever the field last had it.
   */
  const openPickerFromChip = (): void => {
    const field = fieldRef.current;
    field?.focus();
    if (pickerOpen) return;
    const base = getDraft(sessionId);
    const caret = Math.min(field?.selectionStart ?? base.length, base.length);
    // Where the whitespace-delimited word the caret is in (or at the end of) starts.
    const wordStart = base.slice(0, caret).search(/\S*$/);
    const existing = slashToken(base, wordStart);
    if (existing !== null && caret > wordStart) {
      placeCaret(wordStart + existing.length);
      setPickerAt(wordStart);
      setActiveOption(null);
      setFailure(null);
      return;
    }
    const before = base.slice(0, caret);
    const after = base.slice(caret);
    const lead = before === "" || /\s$/.test(before) ? "" : " ";
    const trail = after === "" || /^\s/.test(after) ? "" : " ";
    const at = before.length + lead.length;
    const next = `${before}${lead}/${trail}${after}`;
    placeCaret(at + 1);
    setDraft(sessionId, next);
    setText(next);
    setPickerAt(at);
    setActiveOption(null);
    setFailure(null);
  };

  /**
   * The draft this submit was made of is on the far side now, so spend it —
   * unless the field has moved on.
   *
   * The guard is the edit-during-wait case. A delivery can be up to three
   * seconds after the Enter that asked for it (the reconnect retry), and the
   * field stayed live and editable across that wait on purpose. If what is in
   * it now is no longer what went, it is a reply of the user's own that no
   * frame has been written for, and emptying it would be the composer
   * destroying text the user is looking at.
   *
   * The store is what "now" is read from rather than a `setText` updater's
   * `prev`: every keystroke writes it, so it holds the same characters the
   * field does, and an updater that read state to decide a side effect would
   * be doing it inside a function React double-invokes under StrictMode.
   */
  const consumeDraft = (submitted: string): void => {
    if (getDraft(sessionId) !== submitted) return;
    // The one thing that consumes a draft. Nothing else in this file — or in
    // the pane above it — calls `clearDraft`.
    // `clearDraft` empties the field through the subscription below — this
    // composer's if it is still mounted, or the one a rebuild put in its place.
    clearDraft(sessionId);
  };

  /** The one way out of this field, whichever control asked for it. */
  const submit = (): void => {
    if (text.trim() === "") return;
    // The reply this submit is made of, captured because the field it came
    // from goes on being editable while the submit is in flight — this string
    // is what was actually written, and what the clear below is conditional on.
    const reply = text;
    // What the PTY is given: every known `/<name>` at a word boundary (start
    // of the draft or after whitespace) is replaced in place with the portable
    // instruction (D7, D16), anything else goes exactly as typed. Only the
    // WRITE changes — the field, the draft store and `consumeDraft`'s
    // comparison all keep `reply`, so the user's text is never rewritten.
    const outgoing = expandCommand(reply, knownSkills.current);
    // The draft is spent by DELIVERY — see `consumeDraft` and the note on this
    // component — and a shortcut, which goes through the same write, spends none.
    writeToPty(outgoing, () => consumeDraft(reply));
  };

  /**
   * The write both a submit and a shortcut chip make: `body`, then its
   * submitting return, through `submitToPty`, with the retry ticket, the
   * in-flight count and the refusal notice every send carries. `onSpent` runs
   * where the body is delivered — the submit spends its draft there; a
   * shortcut has no draft to spend.
   */
  const writeToPty = (outgoing: string, onSpent?: () => void): void => {
    // The last submit's verdict is spent the moment a new one is made, and
    // this one has no verdict yet.
    setFailure(null);
    // One more answer owed. Raised with an updater rather than from `pending`,
    // because a settle that lands between this render and this call would
    // otherwise be written back out of existence.
    setUnsettled((n) => n + 1);
    // This send's recovery ticket, opened BEFORE the write because the reports
    // it is armed and cleared by are raised from inside it. Opening it takes
    // any offer standing for the PREVIOUS send off the screen, which is the
    // point: a Return written for a draft two sends ago is a keypress the user
    // did not ask for.
    //
    // The generation is captured in this closure and carried into every
    // callback below, so a report that arrives after the user has sent again
    // is recognisably stale and arms nothing. Reading the session's current
    // generation inside the callbacks instead would be reading whatever the
    // LATEST send put there, which is the one thing the number exists to tell
    // apart.
    const generation = beginRetryTicket(sessionId);
    // Nothing is cleared here. The draft is spent by DELIVERY, in the callback
    // below — see the note on this component: a clear made on the strength of
    // an Enter is a clear made before anything is known, and the verdict can
    // now be three seconds away.
    //
    // The body now, its submitting return on a later turn — never one write.
    submitToPty(sessionId, send, outgoing, {
      // The waiting state means "the agent is working on what I just said", so
      // the pane is handed over where the body is actually WRITTEN and nowhere
      // else. This used to be decided here, from a flag the failure callback
      // cleared, on the reasoning that a refusal is reported synchronously —
      // and that is true only of a submit `submitToPty` writes inline. A
      // submit made while this session already has one in flight is enqueued
      // and written a gap later, so the flag was still saying "delivered" when
      // it was read, and a reply the socket went on to refuse put the pane
      // into a wait for an answer to something the agent had never been told.
      onDelivered: () => {
        setUnsettled((n) => n - 1);
        // The frame is on the socket, which is the first moment this reply
        // exists anywhere but in this browser — so this is the moment it stops
        // being a draft.
        onSpent?.();
        // With this send's generation, so a report that has been overtaken —
        // three seconds in the reconnect wait is long enough for the user to
        // press Enter again — cannot write its baseline into the ticket the
        // newer send opened. The same number every other callback here carries.
        onSubmitted(generation);
      },
      // The submitting `\r` reached an OPEN socket and the line was RUN. Not
      // `onDelivered`: a delivered BODY is still sitting in the prompt with
      // nobody having pressed Enter on it, and a clock started there would be
      // measuring a keypress that had not been made yet. This is the only
      // report that means "the agent was asked", which is what makes two
      // seconds of silence after it worth offering a recovery for.
      onReturnDelivered: () => {
        armRetryOffer(sessionId, generation);
      },
      onFailed: (stage) => {
        // Either half refused ends the ticket, and for the same reason on both:
        // there is nothing a second Return could recover. A refused BODY never
        // left the browser, so there is no line in the prompt to run; a refused
        // RETURN is already on screen in words, and offering to re-press a key
        // whose refusal the user is reading would be the panel arguing with
        // itself.
        clearRetryTicket(sessionId, generation);
        // A refused RETURN comes after a delivery that already lowered this,
        // which is why the decrement is here rather than shared: each submit
        // raises exactly one of these two callbacks, and the return's refusal
        // is raised on the same report object as its own body's delivery was.
        if (stage === "body") setUnsettled((n) => n - 1);
        setFailure(stage);
        // Nothing to put back on EITHER half now. A refused body never cleared
        // the field in the first place, so the reply is simply still there,
        // still in the store, and still an unsent draft — which is also why a
        // user who typed on during the wait keeps what they typed. A refused
        // return comes after a delivery that already spent the draft, and the
        // text it is about is in the TUI's prompt: restoring it here would
        // give the user two copies of one reply.
      },
    });
    // A refused RETURN is deliberately not undone here either. It arrives
    // after the handover above — the return is written a turn later — and that
    // is fair: the reply IS on the far side, it simply has not been run, so
    // the wait is about something the agent can still be given with one
    // keypress in the terminal, and the notice says exactly that.
  };

  /**
   * A shortcut chip: its text, then Enter, through the same write the send
   * button makes — and nothing else.
   *
   * The text goes VERBATIM: a shortcut that reads `/pavilio-grill` is a
   * literal reply, never a skill to expand (`expandCommand` is the draft's
   * business only). The draft is neither read nor spent, so a half-written
   * reply survives the press; an open picker is left open for the same
   * reason, because it is about that draft and the draft has not changed.
   * The chip's mousedown is prevented, so the field keeps the focus.
   */
  const sendShortcut = (shortcut: ComposerShortcut): void => {
    if (offline) return;
    writeToPty(shortcut.text);
  };

  /**
   * The offer, spent: one bare Return into the same PTY, and nothing else.
   *
   * ## Why the consume comes first
   *
   * `consumeRetryOffer` is synchronous and the write is not guaranteed to be
   * anything in particular, so ordering them this way is what makes "one
   * Return" a fact rather than a hope about the event loop. Two activations in
   * one frame — a double click, a keyboard activation racing a pointer one —
   * would otherwise both find an offer standing and both write, which is
   * precisely the double submit this control is supposed to be the safe
   * alternative to. Only a `true` leads to a write, and the `false` the second
   * activation gets is the store saying the ticket is already spent.
   *
   * ## Why this is not a `submitToPty` call
   *
   * `submitToPty` writes a BODY and then the return that runs it, and there is
   * no body to write here: the draft is already on the far side, sitting in
   * the TUI's prompt with nobody having pressed Enter on it. Handing the reply
   * to that path again would put a second copy of it in the prompt — the
   * duplicate reply this whole feature exists to make unnecessary — and would
   * open a second retry ticket for a send that was never made. What is missing
   * is one keypress, so one keypress is what is written, through the cell's
   * own `send` and on its own frame.
   *
   * Spent means spent. A refused write does not hand the ticket back and
   * nothing here schedules another attempt: the user gets the composer's
   * existing `return`-stage text, which already says exactly where their reply
   * is and what has not happened to it.
   */
  const retryEnter = (): void => {
    // Before the write, and before anything else that could be observed.
    if (!consumeRetryOffer(sessionId)) return;
    // This is a new attempt and its verdict is not in yet, so the previous
    // one's notice goes — the same rule a fresh submit follows.
    setFailure(null);
    if (!send(RETRY_RETURN)) {
      // The same refusal the submitting return reports, because it IS the same
      // failure: the body is in the prompt and the key that runs it did not
      // land. One text for one situation.
      setFailure("return");
      return;
    }
    // The reply is owed an answer again — the Return has just been pressed on
    // it a second time — so the pane goes back to waiting for one. The wait is
    // all that restarts: no draft is consumed here, because the delivery that
    // opened this ticket consumed it a moment after the Enter that made it.
    //
    // No generation: `consumeRetryOffer` above took the ticket, so the pane's
    // push into it finds nothing and there is no live state for a stamp to
    // protect.
    onSubmitted();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // While the picker is open it takes Escape, Enter, Tab and the arrows AHEAD of
    // everything below, and gives them back the moment it closes (D3). Never
    // during IME composition: an Enter or Escape there belongs to the input
    // method (committing or cancelling the candidate), not to the list.
    if (pickerOpen && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      if (e.key === "Escape") {
        // The picker only. `stopPropagation` keeps the key from the pane's
        // root, which would otherwise close the whole pane on it; the draft
        // keeps its `/`, so a slash meant literally survives.
        e.preventDefault();
        e.stopPropagation();
        closePicker();
        return;
      }
      // Enter is always the picker's: it picks the highlighted entry, or —
      // with nothing to pick, e.g. `/clear` — closes the picker and keeps the
      // draft, so a second Enter is the send. Tab picks too, but only when
      // there is something to pick; otherwise it stays the browser's focus
      // move. Shift+Tab is never the picker's.
      const owned =
        (e.key === "Enter" && !e.shiftKey) ||
        (e.key === "Tab" && !e.shiftKey) ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown";
      if (owned && pickerRef.current?.handleKey(e.key as PickerKey)) {
        e.preventDefault();
        return;
      }
    }
    // Shift+Enter is the textarea's own business, and so is every other key.
    if (e.key !== "Enter" || e.shiftKey) return;
    // An Enter that commits an IME candidate is the input method's, not a
    // send — and not ours to preventDefault either. Safari reports it as key
    // "Enter" with keyCode 229 and may not set `isComposing`, hence both.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Enter never types in this field, empty or not: a newline that appeared
    // when the send was swallowed would leave the next line indented by a
    // keystroke the user meant as "send".
    e.preventDefault();
    submit();
  };

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
    const image = imageFromClipboardItems(e.clipboardData?.items);
    // No image in the clipboard: the textarea's own paste is exactly right,
    // so there is nothing to prevent and nothing to upload.
    if (!image) return;
    e.preventDefault();
    // Read off the event's target NOW: the upload is a round trip, and by the
    // time it answers `currentTarget` is null and the selection may have moved.
    // `preventDefault` above suppressed the native insertion, so nothing moves
    // the caret on its own — but the user is free to keep typing, and does.
    const from = e.currentTarget.selectionStart;
    const to = e.currentTarget.selectionEnd;
    void uploadPastedImage(image, sessionId).then((path) => {
      if (path === null) {
        alerts.error("Could not save the pasted image");
        return;
      }
      // Spliced into the field as it is NOW, not as it was when the paste was
      // made: the upload is a round trip and the user keeps typing across it,
      // so `text` — captured when this handler ran — is the wrong string.
      //
      // The store is what "now" is read from, rather than a `setText` updater's
      // `prev`. Every keystroke writes it (see `onChange`), so it holds the
      // same characters the field does, and reading it keeps both writes out
      // here where they are plain statements. An updater that called `setDraft`
      // would be a side effect inside a function React requires to be pure and
      // double-invokes under StrictMode.
      const base = getDraft(sessionId);
      const next = `${base.slice(0, from)}${path} ${base.slice(to)}`;
      setDraft(sessionId, next);
      setText(next);
      setPasted((prev) => (prev.includes(path) ? prev : [...prev, path]));
    });
  };

  /**
   * The chips to draw: a pasted path is an attachment for exactly as long as
   * it is still in the reply.
   */
  const attachments = pasted.filter((path) => text.includes(path));

  return (
    <>
      {/* The grip is its own 7px row now, between the chip row and the field,
          rather than a rail floating on the composer's top edge. Desktop only,
          and gated HERE as well as inside the primitive: the row has a height
          of its own, so a mobile pane that rendered it would keep the 7px the
          hidden rail no longer fills. */}
      {isMobile ? null : (
        <div className={GRIP_ROW} data-pane-row="grip">
          <span className={GRIP_BAR} aria-hidden />
          <PaneResizer name="composer" edge="top" label="Resize the composer" {...handleProps} />
        </div>
      )}
      {/* The chip row is a row of its own, ABOVE the height the grip drags
          rather than inside it: it is always drawn now, and inside a fixed
          height it squeezed the field below one line (see BOUNDS). On a touch
          viewport — where there is no hint line — the `/ skills` chip is the
          only thing that teaches the picker (D18). */}
      <div className={CHIP_ROW} data-pane-row="chips" ref={chipRowRef}>
        <div className={CHIPS}>
          {/* Mounted per open, so each open refetches the skills — see
              `CommandPicker`. Floated above the chip row, over the answer, so
              nothing in the pane moves when it appears (D1). */}
          {pickerOpen ? (
            <CommandPicker
              ref={pickerRef}
              id={pickerId}
              query={pickerToken.slice(1)}
              onPick={pick}
              onClose={closePicker}
              onActiveChange={setActiveOption}
              onSkillsLoaded={learnSkills}
            />
          ) : null}
          <button
            type="button"
            className={COMMAND_CHIP}
            data-testid={`answer-pane-skills-chip-${sessionId}`}
            title="Run one of the workspace's skills"
            aria-haspopup="listbox"
            aria-expanded={pickerOpen}
            aria-controls={pickerOpen ? pickerId : undefined}
            // Keep the focus (and the caret) in the field.
            onMouseDown={(e) => e.preventDefault()}
            onClick={openPickerFromChip}
          >
            <b className={`text-(--accent) ${MONO} font-semibold`}>/</b> skills
          </button>
          {/* The quick replies, in list order, between the picker's door and
              the attachments. Named by the label the chip shows; the tooltip
              says the whole label and exactly what goes. */}
          {shortcuts.map((shortcut, index) => (
            <button
              key={`${index}-${shortcut.label}`}
              type="button"
              className={SHORTCUT_CHIP}
              data-testid={`answer-pane-shortcut-${index}-${sessionId}`}
              title={`${shortcut.label} — sends “${shortcut.text}”`}
              disabled={offline}
              // Keep the focus (and the caret) in the field.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => sendShortcut(shortcut)}
            >
              <span className={SHORTCUT_LABEL}>{shortcut.label}</span>
            </button>
          ))}
          {attachments.map((path, index) => (
              <span
                key={path}
                className={ATTACHMENT_CHIP}
                data-testid={`answer-pane-attachment-${sessionId}-${index}`}
                // The path is the chip's tooltip and the field's text; the
                // basename is all the chip itself says.
                title={path}
              >
                <svg
                  width="10"
                  height="10"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <path d="m21 15-5-5L5 21" />
                </svg>
                {basename(path)}
              </span>
            ))}
        </div>
      </div>
      <div
        className={COMPOSER_ROW}
        data-pane-row="composer"
        // The row's height on desktop. On a touch viewport the stored number is
        // not applied at all: the field is one row and the viewport lays the
        // pane out.
        style={isMobile ? undefined : { height: `${height}px` }}
      >
        <div className={WELL} ref={wellRef}>
          <textarea
            ref={fieldRef}
            className={FIELD}
            data-composer-field=""
            data-testid={`answer-pane-composer-${sessionId}`}
            aria-label="Reply to this cell"
            placeholder="Reply to the terminal…"
            rows={isMobile ? MOBILE_COMPOSER_MIN_ROWS : 2}
            value={text}
            // The field stays a textbox for assistive tech and points at the
            // picker's listbox while it is open: focus never leaves the field,
            // so `aria-activedescendant` is how the highlighted entry is read.
            aria-autocomplete="list"
            aria-controls={pickerOpen ? pickerId : undefined}
            aria-activedescendant={pickerOpen ? (activeOption ?? undefined) : undefined}
            onChange={(e) => {
              const next = e.target.value;
              // A keystroke places its own caret; one still pending from a pick
              // must never be applied on top of it.
              pendingCaret.current = null;
              // The picker opens on a single typed `/` that lands at a word
              // start — the draft's start or right after whitespace — anywhere
              // in the text, and is anchored there. A `/` inside a word stays
              // text (`see src/` is a path, not a command), so does one typed
              // right before a word (a pick would replace that word), and a
              // paste — any change of more than one character — never opens
              // it. Once open it stays open only while its `/token` survives
              // with the caret inside it; a space after the token, deleting
              // the slash, or moving past it closes it.
              if (pickerAt === null) {
                const at = slashTypedAt(text, next, e.target.selectionStart);
                if (at !== null) setPickerAt(at);
              } else {
                const token = slashToken(next, pickerAt);
                const caret = e.target.selectionStart;
                if (token === null || caret <= pickerAt || caret > pickerAt + token.length) {
                  setPickerAt(null);
                  setActiveOption(null);
                }
              }
              // Every keystroke goes to both: the state the field renders from,
              // and the store it will be rebuilt from after the pane is closed.
              setDraft(sessionId, next);
              setText(next);
              // Typing is the user having read the refusal and moved on; a
              // notice that outlived the reply it was about would go on
              // claiming the next one failed too.
              setFailure(null);
            }}
            onKeyDown={onKeyDown}
            // The caret can leave the `/token` without a keystroke that edits
            // the text — Home, ArrowLeft, a click elsewhere in the draft — and
            // `onChange` never sees that. `onSelect` fires on every caret move,
            // so the same "caret inside the token" rule closes the picker here.
            onSelect={(e) => {
              if (pickerAt === null) return;
              const field = e.currentTarget;
              const token = slashToken(field.value, pickerAt);
              const caret = field.selectionStart;
              if (token === null || caret <= pickerAt || caret > pickerAt + token.length) {
                setPickerAt(null);
                setActiveOption(null);
              }
            }}
            // Arriving at the cell, in the plainest form the panel has: the
            // user is not merely looking at the answer, they are typing a reply
            // to it. The rule itself — why only `attention` is cleared, and why
            // the state is read imperatively rather than subscribed to — is
            // `attentionArrival`, shared with every transport control.
            //
            // `onFocus` rather than the first keystroke: the reply is being
            // written from the moment the caret is here, and a notice the user
            // is demonstrably answering has already served its purpose. Focus
            // repeats freely while a reply is written, which is the case that
            // rule's `attention`-only guard exists for.
            //
            // The same reasoning, one step further, is why the SOCKET is
            // repaired here too. The caret landing in this field is the user
            // saying they are about to send something, and that — not the
            // Enter at the end of it — is the moment to reopen a dead socket:
            // a reconnect started while the reply is still being typed has the
            // whole draft's worth of time to finish, so the send finds a live
            // socket and the refusal path above is never reached. ADR 0010 is
            // what permits it: activation IS the consent, exactly as a click
            // on the disconnected badge is, and `reconnectOnActivate` carries
            // the guards — a healthy session, an exited one and a second focus
            // during the handshake all fall straight back out of it, which is
            // why a focus that repeats per keystroke-pause costs nothing.
            //
            // It is safe here only because this field has NO autofocus: a
            // focus event is always a real user action, so the pane opening
            // itself on an arriving answer never reaches this. Adding
            // `autoFocus` would turn an answer LANDING into a reconnect, which
            // is the "reopened unasked" case the living terminal forbids —
            // `AnswerComposer.send.test.tsx` ("focus repair") guards that.
            onFocus={() => {
              dismissAttentionOnArrival(sessionId);
              reconnectOnActivate(sessionId);
            }}
            // Leaving the field: a rebuild after this has no caret to give
            // back. Defensive — a hold is only written during unmount, and the
            // removal delivers no blur (see the focus-and-caret effect above),
            // so this never drops a hold a rebuild is about to reclaim.
            onBlur={() => releaseCaret(sessionId)}
            onPaste={onPaste}
          />
        </div>
        {/* The same `submit` Enter runs — not a second path to the PTY. On a
            phone it is the ONLY one: there is no Shift+Enter to explain, so the
            hint goes and the button carries the whole action. */}
        <button
          type="button"
          className={SEND}
          data-testid={`answer-pane-send-${sessionId}`}
          aria-label="Send to terminal"
          onClick={submit}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden
          >
            <path d="M4 12h15M13 6l6 6-6 6" />
          </svg>
        </button>
      </div>
      {/* This submit's standing: in flight, or refused. In the pane rather
          than in a toast that floats over the corner of the window, because it
          is about the text in the field above it. On every viewport, unlike
          the hint — a phone is exactly where a socket drops, and there is no
          second place there to notice it.

          ONE row for both, in one place: "sending" and "not sent" are the same
          question answered at two moments, and a pending line above a failure
          line would leave the user reading two notices about one Enter. It is
          taken down on either outcome, because both settle it — and while more
          than one submit is unsettled it stays up until the LAST of them
          settles, which is what the count behind `pending` is for.

          The verdict is announced and the wait is not: `role="alert"` is
          assertive and interrupts, which is right for news the user cannot see
          any other way — the colour is all a sighted user gets — and wrong for
          a progress note that will be replaced within three seconds. The wait
          gets `role="status"`, the polite half of the same pair.

          The `key` is what makes that pair take effect. A live region's
          politeness is computed when the region is ATTACHED, so a role swapped
          on a node that stayed in the document is not reliably re-evaluated —
          and one row for two states is exactly such a node: React would reuse
          it, and the assertive verdict would most likely be announced
          politely. A key that changes with the state makes React unmount the
          old region and attach a new one with the role it is meant to have.
          Same position, same class, same testid — one element in the layout,
          two regions over its life. */}
      {failure === null && !pending ? null : (
        <div
          key={failure === null ? "pending" : "failed"}
          className={SEND_STATUS}
          data-pane-row="send-status"
          data-testid={`answer-pane-send-failed-${sessionId}`}
          data-state={failure === null ? "pending" : "failed"}
          role={failure === null ? "status" : "alert"}
        >
          {failure === null ? PENDING_TEXT : FAILURE_TEXT[failure]}
        </div>
      )}
      {/* The one manual Return, offered two seconds after a submit whose own
          Return reached the socket and produced nothing at all. It sits in the
          composer's status row — beside the failure/pending notice above, not
          inside it — because the two say different things: that row is about a
          submit the SOCKET refused, and this button is about a submit the
          socket accepted and the agent never reacted to.

          Rendered from the store and not from any pane state, so it is
          independent of whether the answer-waiting body is on screen. That
          body ends on an idle transition, and idle is exactly the state this
          offer is made in — a control tied to it would vanish at the moment it
          became useful.

          Its accessible name is the text on it. The send button next to the
          field carries an `aria-label` because it is an arrow glyph with no
          words in it; this one has words, and an `aria-label` repeating them
          would only be a second copy to keep in step. */}
      {retryOffered ? (
        // The row carries the ground and the gutter, so no part of the strip
        // is transparent when the body fades — see `RETRY_ROW`.
        <div className={RETRY_ROW} data-pane-row="retry">
          <button
            type="button"
            className={RETRY}
            data-testid={`answer-pane-retry-enter-${sessionId}`}
            onClick={retryEnter}
          >
            Retry Enter
          </button>
        </div>
      ) : null}
      {/* Desktop only: two of the three keys it names do not exist on a phone.
          The fourth fact is the picker's, and it is the half of teaching the
          picker that outlasts the boot legend; on a phone the `/ skills` chip
          carries it alone (D18). */}
      {isMobile ? null : (
        <div className={HINT} data-pane-row="hint" data-testid={`answer-pane-hint-${sessionId}`}>
          ENTER SENDS · SHIFT+ENTER NEWLINE · ESC CLOSES THE ANSWER ·{" "}
          <span className="text-(--accent)">/ FOR SKILLS</span>
        </div>
      )}
    </>
  );
}

export default AnswerComposer;
