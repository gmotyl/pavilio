/**
 * Hardware media keys, the lock screen and the notification shade, wired to the
 * panel's one playback.
 *
 * ## One target, because there is only one of everything
 *
 * The panel has exactly one `<audio>` element, and `navigator.mediaSession` is
 * one state machine per document. That settles what looks like a preference and
 * is not: **the transport acts on the playback, never on the focused cell.**
 *
 * The OS picks which action to send from `mediaSession.playbackState` — while
 * something is playing it sends `pause` and never `play` — so "start the cell I
 * just focused" is not expressible on that button at all. Rather than have the
 * hardware keys mean one thing and the panel's own controls another, every
 * surface drives the same target:
 *
 * - the run that is currently playing (or the one being held);
 * - or, when nothing is active, the **idle target** (`idleTransportTarget.ts`):
 *   the autoplay cell owed the oldest unheard answer, else the cell that spoke
 *   last.
 *
 * Hearing a *different* cell stays a click on that cell's speak control — the
 * barge-in path that has always existed. Focus is not an input to this hook,
 * and that absence is the design rather than an omission.
 *
 * ## Why the handlers are bound once
 *
 * Action handlers are document-global. Re-binding them on every render would be
 * harmless but pointless churn, and binding them inside a dependency-laden
 * effect invites a stale closure the day a dependency is forgotten. So they are
 * bound once and read the target through a ref, which is refreshed after every
 * render — a key press is a user gesture and can never land between a render
 * and its effects.
 */
import { useEffect, useRef } from "react";
import { idleTransportTarget } from "./idleTransportTarget";
import type { GridSpeech } from "./types";

/** What the OS transport needs to know about the panel's one playback. */
export interface MediaSessionTransportTarget {
  /** The cell the player is running, whether it is making sound or held. */
  speakingSessionId: string | null;
  /**
   * The cell whose run is suspended. Still the speaking session too — a pause
   * suspends the element rather than ending the ladder — so the two can never
   * name different cells, and `transportTarget()` reading this *second* lands
   * on the same one either way.
   *
   * Where the order is load-bearing is `play`, which reads this first on
   * purpose: a held run has to resume rather than restart.
   */
  pausedSessionId: string | null;
  /**
   * Every cell in autoplay in this browser. With no run to act on, the one of
   * them owed the oldest unheard answer is the transport's idle target.
   */
  autoplaySessionIds: readonly string[];
  /**
   * Arrival order of the unheard answer a cell would play, `null` when it has
   * none. What ranks the autoplay cells for {@link idleTransportTarget}.
   */
  oldestUnheardArrival: (sessionId: string) => number | null;
  /** The cell that spoke last, the idle target when no autoplay cell is owed anything. */
  lastSpokenSessionId: string | null;
  /** The cell the transport last stepped through, until a run starts — the idle target's first pick. */
  steppedSessionId?: string | null;
  /** False for a session the panel knows has closed, so the idle target skips it. */
  isSessionOpen?: (sessionId: string) => boolean;
  /** Called without a part here: a press on the OS transport starts the Answer body. */
  onSpeak: GridSpeech["onSpeak"];
  onPause: (sessionId: string) => void;
  onResume: (sessionId: string) => void;
  onNext: (sessionId: string) => void;
  onPrevious: (sessionId: string) => void;
  /** Move the run back `seconds`, underflowing into earlier units. */
  onSeekBackward: (seconds: number) => void;
}

/**
 * Told that a person — not autoplay, not the host — just worked the transport
 * on a cell.
 *
 * Injected rather than imported, and that is deliberate. What the panel does
 * with it today is clear that cell's attention LED
 * (`features/terminal/attentionArrival`), which reads the terminal's activity
 * channel and writes to the terminal's socket. `features/speech` knows nothing
 * about either and must not start to: the arrow between the two features points
 * terminal → speech throughout, and `terminalInstances.ts` imports
 * {@link speechTransportKeyFor} from `./useSpeechKeys`, so a speech hook that
 * reached back would close a real import cycle through the panel's heaviest
 * module. `SpeechHostProvider` is the one place that already knows both sides,
 * and it is where this comes from.
 *
 * Required rather than optional, on purpose: an arrival with a no-op default is
 * a wiring bug that compiles, mounts and stays green — the same failure
 * `GridSpeech` was made a required prop to remove.
 */
export type TransportArrival = (sessionId: string) => void;

/**
 * How far one `seekbackward` goes.
 *
 * The Media Session spec lets the OS suggest its own `seekOffset` on the
 * action's details; this ignores it on purpose, so the step is the panel's own
 * and is the same distance on every OS that sends the action.
 *
 * Ten seconds because this is the "say that again" key, not a scrub: it has to
 * carry back over a sentence that was missed without leaving the paragraph it
 * was in, and the units are packed to roughly a paragraph. Going further back
 * than that is the bar's job — a segment click or a drag — not this key's.
 *
 * The media session is its only production caller today. `useSpeechKeys` binds
 * toggle, previous and next and deliberately leaves seek-backward off the
 * keyboard so a TUI keeps the chord, and the bar has no seek button.
 */
export const TRANSPORT_SEEK_SECONDS = 10;

/** Everything this hook binds — and so everything it must release. */
const TRANSPORT_ACTIONS: readonly MediaSessionAction[] = [
  "play",
  "pause",
  "nexttrack",
  "previoustrack",
  "seekbackward",
];

/**
 * The Media Session API, where there is one.
 *
 * Absent in jsdom, in older browsers, and in any non-secure context — and the
 * panel is served over plain HTTP on a LAN often enough that this is a live
 * case, not a theoretical one. Typed as possibly-undefined against a lib.dom
 * that promises it is always there.
 *
 * No `typeof navigator` guard, deliberately: the panel is a plain Vite SPA with
 * no server render, and both callers are effect bodies, which do not run
 * outside a browser even where one exists. A guard here would be a branch no
 * test could honestly reach.
 */
function mediaSessionOrNull(): MediaSession | null {
  return (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession ?? null;
}

/**
 * Mount once, with the host. See `SpeechHostProvider`.
 *
 * Returns nothing: every effect it has is on `navigator.mediaSession` and on
 * the host it was handed.
 */
export function useMediaSessionTransport(
  target: MediaSessionTransportTarget,
  onArrival: TransportArrival,
): void {
  const targetRef = useRef(target);
  // Through a ref for the same reason the target is: the handlers are bound
  // once, so a handler that closed over the first `onArrival` would go on
  // calling it after the panel had been handed a different one.
  const arrivalRef = useRef(onArrival);

  useEffect(() => {
    targetRef.current = target;
    arrivalRef.current = onArrival;
  });

  useEffect(() => {
    const session = mediaSessionOrNull();
    if (!session) return;

    /**
     * The cell every action lands on: the run first, the idle target only when
     * there is no run to act on.
     */
    const transportTarget = (): string | null => {
      const current = targetRef.current;
      return current.speakingSessionId ?? current.pausedSessionId ?? idleTransportTarget(current);
    };

    const bind = (action: MediaSessionAction, handler: (() => void) | null): void => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // A browser that does not know an action throws `NotSupportedError`
        // rather than ignoring it, and one unsupported action must not cost the
        // other four.
      }
    };

    // Somebody used a hardware key, a lock screen or the notification shade,
    // which is a person operating this cell's transport — {@link TransportArrival}
    // is raised for the session the action resolved to, never for a session the
    // host started reading on its own. It is raised INSIDE each branch rather
    // than once at the top because the resolution is what names the cell: at the
    // top there is no session yet, only three candidates.
    bind("play", () => {
      const current = targetRef.current;
      // A held run continues from where it was suspended. Restarting it — which
      // is what `onSpeak` would do — is the one thing the user pressing play on
      // a paused answer cannot have meant.
      if (current.pausedSessionId) {
        arrivalRef.current(current.pausedSessionId);
        current.onResume(current.pausedSessionId);
        return;
      }
      // Nothing is playing, so the OS is willing to send `play` at all. The
      // idle target is the panel's standing answer to "what did you want to
      // hear?": the answer autoplay has owed longest, else the last voice.
      const idle = idleTransportTarget(current);
      if (idle) {
        arrivalRef.current(idle);
        current.onSpeak(idle);
      }
    });

    bind("pause", () => {
      const current = targetRef.current;
      // The cell that is speaking, whichever one that is and whatever has focus.
      //
      // An arrival too. This is the one surface where the platform splits the
      // play/pause button into two actions; every other transport in the panel
      // is a single control whose meaning depends on where the run is, and they
      // all dismiss either way. Leaving it off here would make the lock screen
      // the only place where holding an answer left the LED burning.
      if (current.speakingSessionId) {
        arrivalRef.current(current.speakingSessionId);
        current.onPause(current.speakingSessionId);
      }
    });

    bind("nexttrack", () => {
      const sessionId = transportTarget();
      if (sessionId) targetRef.current.onNext(sessionId);
    });

    bind("previoustrack", () => {
      const sessionId = transportTarget();
      if (sessionId) targetRef.current.onPrevious(sessionId);
    });

    bind("seekbackward", () => {
      targetRef.current.onSeekBackward(TRANSPORT_SEEK_SECONDS);
    });

    return () => {
      // The handlers outlive this hook otherwise: they sit on the document's
      // media session, holding closures over a host that has gone.
      for (const action of TRANSPORT_ACTIONS) bind(action, null);
      session.playbackState = "none";
    };
  }, []);

  const { speakingSessionId, pausedSessionId } = target;

  useEffect(() => {
    const session = mediaSessionOrNull();
    if (!session) return;

    // This is what decides which key the OS sends, so it is not decoration: a
    // `playbackState` stuck on "playing" means the hardware button sends
    // `pause` forever and the panel can never be started from it.
    session.playbackState = pausedSessionId
      ? "paused"
      : speakingSessionId
        ? "playing"
        : "none";
  }, [pausedSessionId, speakingSessionId]);
}

export default useMediaSessionTransport;
