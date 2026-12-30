/**
 * The shared utility lists of the speech row's and the speech player's
 * controls: every component that puts one there composes these, so each kind of
 * control has one look.
 *
 * Precedence between utilities on one element is carried by selector
 * specificity, not class order: a state variant (`data-[…]:`, `disabled:`)
 * outranks the base, and the hover arm — `[&:hover:not([disabled])]`, three
 * parts — outranks the state colours, so a hovered armed or playing button
 * lifts to the hover ink like any other. Plain `[&:hover]` rather than
 * `hover:`, whose `(hover: hover)` gate would drop the lift after a tap.
 */

/**
 * A phone cell that has never spoken (`data-silent` on the row root, set until
 * the first answer) shows only the mode switch, the launcher strip and the eye.
 * The mode switch stays because it is the only control that arms autoplay for
 * the first answer, and a new cell starts `off`. The starts and answer steps are
 * all disabled at that point, yet their fixed 40-44px buttons claim the line
 * first, and the strip — `min-width: 0` so it scrolls instead of growing the
 * row — is squeezed: the pills you need before a first answer are the ones you
 * cannot see. Hiding them hands the strip the line; the first answer drops
 * the attribute and the full row returns. The row keeps its 56px, so a cell
 * resizes nothing either way. A viewport query, not the bar's container: the
 * squeeze is a phone problem, and a narrow tile on a desktop keeps the row it
 * has always had.
 *
 * Worn by every row child except the mode switch, the launchers and the eye.
 */
export const SILENT_PHONE_HIDDEN = "max-md:group-data-[silent=1]/bar:hidden";

/** 44px squares, or the size their bar sets: 40px on the compact row (see `ROW`) and the player. */
const SQUARE =
  "w-(--speech-btn,2.75rem) h-(--speech-btn,2.75rem) flex-none grid place-items-center border-none rounded-lg cursor-pointer " +
  "transition-[color,background] duration-200 ease-[ease]";

/*
 * Dimmed, but still THERE. 0.32 composited the glyph to `rgb(66,65,68)` over
 * the row's #17171d — 1.76:1, well under the 3:1 WCAG asks of a non-text
 * control — which made "disabled" render as "absent" and falsified the row's
 * own rule, that disabled says *not yet* where hiding said *never*. It was a
 * faint smudge on a monitor and nothing at all on a phone: the transport
 * arrows read as gone on mobile, and at 390x844 they were laid out exactly
 * where the desktop puts them, unclipped, and merely disabled.
 *
 * 0.6 puts the glyph at 3.13:1. The state is still obviously the weaker one —
 * enabled is 6.43:1 — and it keeps its two other signals, no hover response
 * and `cursor: default`. `speechBarDisabledContrast.layout.test.tsx` pins both
 * halves, so a later nudge in either direction has to argue with a number.
 */
const DISABLED = "disabled:opacity-60 disabled:cursor-default";

/** A row button: transparent until hovered, then a white wash over the row's dark ground. */
export const ROW_BUTTON =
  `${SQUARE} ${DISABLED} bg-transparent text-(--text-secondary) ` +
  "[&:hover:not([disabled])]:bg-[rgba(255,255,255,0.06)] " +
  "[&:hover:not([disabled])]:text-(--text-primary)";

/**
 * A start, `Play` or `80/20`: a row button with a filled triangle and, where the
 * row has 410px, its label beside it. Under that it is a square with the
 * triangle alone.
 */
export const START_BUTTON =
  `${ROW_BUTTON} text-[12px] font-semibold tabular-nums [&_svg]:fill-current ` +
  "@min-[410px]:w-auto @min-[410px]:px-[9px] @min-[410px]:grid-flow-col @min-[410px]:gap-1 " +
  `@max-[410px]:[&_span]:hidden ${SILENT_PHONE_HIDDEN}`;

/** `+N`: how many answers wait behind the one the cell is on. */
export const QUEUE_PILL =
  'font-[family-name:"JetBrains_Mono",monospace] text-[12px] px-[7px] py-px rounded-[9px] ' +
  "text-(--text-secondary) whitespace-nowrap flex-none";

/*
 * ◀ ▶ — unit steps, the green pair around play. Disabled keeps the row's one
 * dimming rule (opacity 0.6) and drops to the neutral secondary ink: a button
 * with no neighbour is "nothing there", never an alarm, so it is neither green
 * nor the warming red. Its own hover keeps the green glyph on a green wash.
 *
 * ▶ while the next unit is still synthesizing (`data-loading`): the buffering
 * underline's red, so the user sees the jump is not available yet. Still
 * clickable. Disabled wins (`enabled:`): "nothing there" is never an alarm.
 * The hover ink skips a loading button so the red survives a pointer.
 */
export const UNIT_STEP_BUTTON =
  `${SQUARE} ${DISABLED} bg-transparent text-(--speech-seg) disabled:text-(--text-secondary) ` +
  "[&:hover:not([disabled])]:bg-[color-mix(in_srgb,var(--speech-seg)_14%,transparent)] " +
  "[&:hover:not([disabled]):not([data-loading=true])]:text-(--speech-seg) " +
  "data-[loading=true]:enabled:text-(--red)";

/*
 * A play control borrows the speak button's colour channel wholesale — green
 * for "something here is unheard", red for "blocked on synthesis" — so the bar
 * and the header never disagree about where the audio is.
 *
 * A reply still on its way (`data-pending`), after the user pressed the
 * transport and took the pane's body back to the text. A ring rather than a
 * fill: the fill is already spoken for by the colour channel, and this has to
 * be legible ON TOP of it. Nothing pulses: the colour is the cue.
 */
const PLAY_LOOKS =
  "data-[speech=ready]:text-[#9ece6a] data-[speech=ready]:bg-(--green-dim) " +
  "data-[speech=speaking]:text-[#9ece6a] data-[speech=speaking]:bg-(--green-dim) " +
  "data-[speech=paused]:text-[#9ece6a] data-[speech=paused]:bg-(--green-dim) " +
  "data-[speech=heard]:text-[#9ece6a] data-[speech=heard]:bg-(--green-dim) " +
  "data-[speech=preparing]:text-(--red) data-[speech=preparing]:bg-(--red-dim) " +
  "data-[speech=stalled]:text-(--red) data-[speech=stalled]:bg-(--red-dim) " +
  "data-[pending=1]:[box-shadow:0_0_0_1px_rgba(158,206,106,0.55)]";

/** Play/pause on the floating player and the dock. */
export const PRIMARY_BUTTON = `${ROW_BUTTON} ${PLAY_LOOKS}`;

/**
 * The row's `Play` start, by its look (`PlayStartLook`): green ink while its
 * answer waits unheard with no run yet, red ink while it is synthesized, and the
 * other start's ink otherwise. The ink alone, and the pending ring over it.
 */
export const PLAY_START =
  `${START_BUTTON} data-[look=waiting]:text-[#9ece6a] data-[look=synthesizing]:text-(--red) ` +
  "data-[pending=1]:[box-shadow:0_0_0_1px_rgba(158,206,106,0.55)]";

/*
 * Play/pause on the rail: the row's one filled control. A 36px disc, solid green
 * with a dark, filled glyph; solid red while the run is stalled on synthesis.
 * Its 2px margins set it off the steps. The ring is drawn for the keyboard
 * alone, in the accent, so it shows against either fill.
 */
export const DISC_BUTTON =
  "size-9 mx-0.5 flex-none grid place-items-center border-none rounded-[50%] cursor-pointer " +
  "bg-(--speech-seg) text-[#14180e] [&_svg]:fill-current " +
  "data-[speech=stalled]:bg-(--red) data-[speech=stalled]:text-[#1c0d0d] " +
  "transition-[filter] duration-200 ease-[ease] [&:hover]:brightness-110 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent)";

/*
 * Toggle looks, one per state. `off` dims only the glyph, at the disabled
 * floor's 0.6 (3.13:1) so it reads as "nothing happening here" without reading
 * as unclickable — the button keeps its hover fill and pointer, and a hover
 * lifts the glyph back. `armed` takes the green ink alone: the cell is
 * preloading, not speaking. `autoplay` is the green plus a fill. The eye, while
 * the answer pane is open, wears that pressed state too. The page row's cache
 * toggle borrows two of these: `off` dims like a cell with speech off, `on`
 * takes the armed green ink.
 */
export const SPEECH_MODE_LOOKS =
  "data-[speech-mode=off]:[&_svg]:opacity-60 data-[speech-mode=off]:[&_svg]:transition-opacity " +
  "data-[speech-mode=off]:[&_svg]:duration-200 data-[speech-mode=off]:[&_svg]:ease-[ease] " +
  "data-[speech-mode=off]:[&:hover_svg]:opacity-100 " +
  "data-[speech-mode=armed]:text-[#9ece6a] " +
  "data-[speech-mode=autoplay]:text-[#9ece6a] data-[speech-mode=autoplay]:bg-[rgba(158,206,106,0.16)]";

const PAGE_CACHE_LOOKS =
  "data-[page-cache=off]:[&_svg]:opacity-60 data-[page-cache=off]:[&_svg]:transition-opacity " +
  "data-[page-cache=off]:[&_svg]:duration-200 data-[page-cache=off]:[&_svg]:ease-[ease] " +
  "data-[page-cache=off]:[&:hover_svg]:opacity-100 " +
  "data-[page-cache=on]:text-[#9ece6a]";

export const EYE_OPEN_LOOK = "data-[open=1]:text-[#9ece6a] data-[open=1]:bg-[rgba(158,206,106,0.16)]";

/*
 * The trail — the cell's eye wrapper, the page's clear-cache icon — sits at
 * the row's right edge: it takes the free space as an auto margin. Where the
 * row is full (compact tiles) there is none and this is a no-op. In a row
 * with the player (`data-rail`) it takes none: the player's own auto margins
 * share the free space, so it stands centred in it.
 */
export const TRAIL = "ml-auto group-data-rail/bar:ml-0";

/** The page row's lead (the cache toggle) and trail (the clear-cache icon). */
export const PAGE_LEAD_BUTTON = `${ROW_BUTTON} ${PAGE_CACHE_LOOKS}`;
export const PAGE_TRAIL_BUTTON = `${ROW_BUTTON} ${TRAIL}`;
