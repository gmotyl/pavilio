import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { registerPlayerSlot } from "./playerSlots";

/**
 * Whether what is rendered below is on screen. The terminal grid keeps the
 * cells behind a maximised or fullscreen one mounted and only hides them; a
 * slot in such a cell must count as absent, or the player would be invisible
 * while the voice speaks.
 */
export const PlayerSlotOnScreen = createContext(true);

/**
 * A source's place for the speech player: the bottom-centre of the nearest
 * positioned ancestor. Out of flow, so the player coming and going resizes
 * nothing, and transparent to the pointer around the player's own box.
 */
export function PlayerSlot({ sourceKey }: { sourceKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useContext(PlayerSlotOnScreen);
  // A layout effect: a slot moving within one commit never shows the player elsewhere in between.
  useLayoutEffect(() => {
    if (!onScreen || !ref.current) return;
    return registerPlayerSlot(sourceKey, ref.current);
  }, [onScreen, sourceKey]);
  return (
    <div
      ref={ref}
      data-player-slot={sourceKey}
      // Where the focus rests when a player that had it goes (`usePlayerFocus`).
      tabIndex={-1}
      className="@container/player absolute inset-x-0 bottom-0 z-4 flex justify-center px-[min(10px,3%)] pb-[10px] pointer-events-none outline-none"
    />
  );
}
