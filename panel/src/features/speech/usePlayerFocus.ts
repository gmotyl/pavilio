import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { playerSlotOf } from "./playerSlots";

/**
 * The focus was on Stop when its player went, and the voice may go on: between
 * two runs the player is gone for a commit or two. Until the voice's end.
 */
let onStop = false;

/**
 * The control the focus goes on to, by test id, within the commit that takes a
 * player or a row away; for a row's, only in the row's own cell.
 */
let onControl: { testId: string; cell?: Element } | null = null;

/** The voice fell silent: the next player is not this one's successor. */
export function forgetStopFocus(): void {
  onStop = false;
}

/** The focus is nowhere the user put it: dropped, or at rest on a slot. */
const adrift = (): boolean =>
  document.activeElement === document.body || document.activeElement?.hasAttribute("data-player-slot") === true;

/** That control within `root`, which has just mounted. */
function successor(root: HTMLElement | null): HTMLElement | null {
  if (!root || !onControl) return null;
  if (onControl.cell && !onControl.cell.contains(root)) return null;
  return root.querySelector(`[data-testid=${JSON.stringify(onControl.testId)}]`);
}

/**
 * Keeps the keyboard in place when a player goes, which would drop the focus
 * to `body`. A player that only changes its place or form keeps it on the same
 * control. A Stop that moves the voice to another source keeps it on the new
 * player's Stop. With no player left it rests on the slot of `place`, where the
 * player stood: Tab goes on from there, and a second Enter presses nothing.
 */
export function usePlayerFocus(place: string): {
  box: RefObject<HTMLDivElement | null>;
  stop: RefObject<HTMLButtonElement | null>;
} {
  const box = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const placeRef = useRef(place);
  useEffect(() => {
    placeRef.current = place;
  }, [place]);
  useLayoutEffect(() => {
    const player = box.current;
    const button = stop.current;
    if (adrift()) (successor(player) ?? (onStop ? button : null))?.focus({ preventScroll: true });
    onStop = false;
    // The clean-up runs while the focus is still inside.
    return () => {
      if (!player?.contains(document.activeElement)) return;
      onStop = document.activeElement === button;
      const testId = document.activeElement?.getAttribute("data-testid");
      onControl = testId ? { testId } : null;
      // Once the commit is done, unless a new player took it.
      queueMicrotask(() => {
        onControl = null;
        if (document.activeElement === document.body) {
          playerSlotOf(placeRef.current)?.focus({ preventScroll: true });
        }
      });
    };
  }, []);
  return { box, stop };
}

/**
 * Keeps the keyboard in place when the dock takes the place of a Speech row, and
 * when the row comes back: the eye, which is on both, keeps the focus, and any
 * other control of the row hands it to the player's play/pause. A row that goes
 * with its cell hands it to nothing. The ref is for the row's root, in the
 * component that goes with it.
 */
export function useRowFocus(speechKey: string, eyeTestId: string): RefObject<HTMLDivElement | null> {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = row.current;
    if (adrift()) successor(root)?.focus({ preventScroll: true });
    return () => {
      const focused = document.activeElement;
      const cell = root?.closest("[data-terminal-view]");
      if (!cell || !root?.contains(focused)) return;
      const onEye = focused?.getAttribute("data-testid") === eyeTestId;
      // A player on the row, whose clean-up is after this one, names its own control instead.
      onControl = { testId: onEye ? eyeTestId : `speech-player-playpause-${speechKey}`, cell };
      queueMicrotask(() => {
        onControl = null;
      });
    };
  }, [speechKey, eyeTestId]);
  return row;
}
