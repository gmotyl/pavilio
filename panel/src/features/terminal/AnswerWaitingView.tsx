/**
 * The answer pane's body while the cell is waiting for its agent — and, when
 * the user has stepped back to re-read, the same wave moved out of the body
 * onto a control.
 *
 * It replaces the text rather than sitting over it, because what it is there
 * to prevent is the previous answer being read as the reply — and a
 * translucent layer over the old answer is exactly that with extra steps.
 *
 * `role="status"` and a real sentence: the state has to be legible to a screen
 * reader without the decoration, which is what lets the wave be purely
 * decorative — `aria-hidden` on its outermost node, no role, no name, no text.
 *
 * ## Why crests rather than a spinner
 *
 * The wave is the scrubber's segments in another shape: same count-per-unit
 * idea, same `--speech-seg`, while there is nothing yet to draw segments for. A
 * spinner would have been a second visual language for "the speech surface is
 * busy" on the one surface that already has one. The crests' heights are
 * declared per crest (see `CREST`), so the shape survives
 * `prefers-reduced-motion` turning the movement off.
 *
 * ## Why the wave moves rather than disappearing
 *
 * Stepping back through the transport holds the answer on screen for as long as
 * the user wants it, and the agent may well still be working. If the wave
 * simply went away there, the pane would stop reporting the one thing it is for
 * — so it shrinks to {@link AnswerWaitingNext} instead: the same crests, still
 * animated, on a button that gives the body back. The fact is never hidden,
 * only made smaller and given a way out.
 */

/**
 * How many crests the row draws. `CREST` declares a height for each one by
 * `:nth-child`, so this number and that run of variants are the same fact
 * written twice — `AnswerPane.surface.layout.test.tsx` measures the crests and
 * refuses a row that is not symmetric about its middle.
 */
const CRESTS = 5;

/*
 * The halo: the ground the wave sits on, not a thing of its own. A closest-side
 * wash in the segment colour, so the state reads as a soft patch of light in a
 * dark body rather than five bars floating in an empty pane. It does NOT move —
 * the movement is the wave's, and a breathing halo under it would be the same
 * beat drawn twice. Brighter while the button carrying it (`group/next`, see
 * `WAITING_NEXT`) is hovered or focused; plain `[:hover]`, not `hover:`, whose
 * `(hover: hover)` gate would drop it after a tap.
 */
const HALO =
  "grid place-items-center w-[132px] h-[48px] rounded-[999px] " +
  "bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--speech-seg)_12%,transparent),transparent)] " +
  "group-[:hover]/next:bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--speech-seg)_22%,transparent),transparent)] " +
  "group-focus-visible/next:bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--speech-seg)_22%,transparent),transparent)]";

/*
 * The wave, laid out the way the scrubber lays out its segments — a flex row
 * sitting on its bottom edge, a few px apart.
 */
const WAVE = "flex items-end gap-[3px] h-[28px]";

/*
 * One crest. The heights and the stagger are per crest, symmetric about the
 * middle one, so the wave rises through the row and falls back rather than
 * scrolling off one end; the keyframes only take a crest DOWN from its declared
 * height, so a stopped wave still draws the shape. The delays apply only while
 * the wave moves; reduced motion stops it and leaves the shape.
 */
const CREST =
  "w-[4px] rounded-[2px] bg-(--speech-seg) origin-bottom animate-wave-crest motion-reduce:animate-none " +
  "[&:nth-child(1)]:h-[9px] [&:nth-child(2)]:h-[16px] [&:nth-child(3)]:h-[24px] " +
  "[&:nth-child(4)]:h-[16px] [&:nth-child(5)]:h-[9px] " +
  "motion-safe:[&:nth-child(1)]:[animation-delay:0ms] motion-safe:[&:nth-child(2)]:[animation-delay:140ms] " +
  "motion-safe:[&:nth-child(3)]:[animation-delay:280ms] motion-safe:[&:nth-child(4)]:[animation-delay:420ms] " +
  "motion-safe:[&:nth-child(5)]:[animation-delay:560ms]";

/*
 * The body while a reply is pending: it replaces the text and spans the body's
 * whole grid row. The label is `--text-secondary` rather than the box's own
 * `--text-muted`: muted is the pane's dimmest ink, picked for furniture beside
 * text, and here there is no text for it to sit beside.
 */
const WAITING =
  "col-span-full flex flex-col items-center justify-center gap-[14px] min-h-[96px] text-(--text-muted) text-[12px]";

/*
 * How many answers have never been played: dimmer and smaller than the label,
 * the second thing the state says rather than a badge competing with the
 * first. `--speech-seg` in the ink ties it to the crests above it.
 */
const WAITING_COUNT =
  "text-[color:color-mix(in_srgb,var(--speech-seg)_75%,var(--text-muted))] text-[11px] tabular-nums tracking-[0.02em]";

/*
 * The wave with the body taken away: a bare, borderless control spanning the
 * body's grid row above the answer it is holding — everything that says "this
 * is live" is already inside it, and a chrome box around the crests would read
 * as a second thing.
 */
const WAITING_NEXT =
  "group/next col-span-full flex justify-center pt-[2px] pb-[6px] px-0 border-none bg-transparent cursor-pointer";

/**
 * The ornament, and the whole of the ornament: the halo, the row and the
 * crests, under one `aria-hidden`. Shared by the two surfaces below, so the
 * wave on the control is the wave the body draws rather than a second copy of
 * it that can drift.
 */
function Wave({ sessionId }: { sessionId: string }) {
  return (
    <div
      className={HALO}
      data-testid={`answer-pane-wave-${sessionId}`}
      aria-hidden="true"
    >
      <div className={WAVE}>
        {Array.from({ length: CRESTS }, (_, crest) => (
          <span className={CREST} key={crest} />
        ))}
      </div>
    </div>
  );
}

export interface AnswerWaitingProps {
  sessionId: string;
  /**
   * How many answers arrived after the last one the cell played and have not
   * themselves been played. Zero shows nothing: a pip reading "0" says there
   * is a backlog and then says the backlog is empty.
   */
  notPlayed: number;
}

export function AnswerWaiting({ sessionId, notPlayed }: AnswerWaitingProps) {
  return (
    <div
      className={WAITING}
      data-testid={`answer-pane-waiting-${sessionId}`}
      role="status"
    >
      <Wave sessionId={sessionId} />
      {/*
        It names the AGENT, not a reply. The state has three triggers — a
        composer send, a launcher press, and the session going busy on its own
        — and only the first of them is a reply to anybody: an agent that went
        to work by itself is answering no one, and pressing `start` asked no
        question. "Waiting for a reply" was honest for one trigger in three.
      */}
      <span className="text-(--text-secondary)">Waiting for agent</span>
      {/*
        In TEXT, inside the status region — never as a number painted onto the
        ornament. The wave is `aria-hidden`, so a count drawn there would exist
        for sighted readers alone; here it is read out with the state's own
        name, which is what makes a backlog something a screen reader user can
        act on rather than something they are never told about.
      */}
      {notPlayed > 0 ? (
        <span
          className={WAITING_COUNT}
          data-testid={`answer-pane-waiting-count-${sessionId}`}
        >
          {notPlayed} {notPlayed === 1 ? "answer" : "answers"} not played
        </span>
      ) : null}
    </div>
  );
}

export interface AnswerWaitingNextProps {
  sessionId: string;
  /** Release the hold: the body goes back to the agent, and the wave with it. */
  onActivate: () => void;
}

/**
 * The wave with the body taken away from it: a button carrying the same
 * animation, rendered beside the answer the user is holding on screen.
 *
 * A real button with a real name, unlike the ornament it contains. The
 * scrubber's segments are `aria-hidden` because they duplicate a function the
 * transport already exposes; this one exposes a function nothing else does from
 * here — the way out of a hold, on the surface the hold is visible on — so it
 * takes a tab stop and announces itself like any other control.
 */
export function AnswerWaitingNext({ sessionId, onActivate }: AnswerWaitingNextProps) {
  return (
    <button
      type="button"
      className={WAITING_NEXT}
      data-testid={`answer-pane-waiting-next-${sessionId}`}
      title="Next answer"
      aria-label="Next answer"
      onClick={onActivate}
    >
      <Wave sessionId={sessionId} />
    </button>
  );
}
