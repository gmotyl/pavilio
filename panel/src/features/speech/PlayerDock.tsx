/**
 * The speech player as a dock. Below 768px it takes the place of the visible
 * cell's Speech row, whatever the source is, and on a page with no cell the
 * foot of the page area. Wider, it takes the place of the speaking cell's row
 * where the player does not fit in it (`CellPlayer`).
 */
import { useContext, type ReactNode } from "react";
import { useFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";
import { useIsMobile } from "../shell/useIsMobile";
import { PlayerContext, playerSourceKey, usePlayerParts, type Player } from "./playerParts";
import { PlayerSlotOnScreen } from "./PlayerSlot";
import { usePlayerSlots } from "./playerSlots";

/**
 * How far the dock reaches below the Speech row's box, in px: the source line
 * (38) and the controls (48) against the row's 56. It lies over the terminal's
 * first lines rather than taking height, which would resize the terminal; an
 * open answer pane starts below it.
 */
export const DOCK_OVERHANG = 30;

/** Whether the player is a phone's dock here: a narrow viewport, a run, and a cell on screen. */
export function usePlayerDocked(): boolean {
  const player = useContext(PlayerContext);
  const onScreen = useContext(PlayerSlotOnScreen);
  const narrow = useIsMobile();
  return narrow && onScreen && player !== null && playerSourceKey(player) !== null;
}

interface PlayerDockProps {
  /** The cell the dock stands in; none at the foot of a page. */
  cellId?: string;
  /** The cell's eye: the row it is on is not there while the dock is. */
  eye?: ReactNode;
}

export function PlayerDock(props: PlayerDockProps) {
  const player = useContext(PlayerContext);
  const sourceKey = player && playerSourceKey(player);
  return sourceKey ? <Dock {...props} player={player} sourceKey={sourceKey} /> : null;
}

/*
 * The controls' line. In a cell too narrow for seven 40px buttons (a tile of a
 * dense grid) they give up the gaps and shrink evenly.
 */
const CONTROLS =
  "flex h-12 items-center gap-[2px] px-1 pt-[2px] pb-[6px] [--speech-btn:40px] " +
  "@max-[302px]/dock:gap-0 @max-[302px]/dock:[--speech-btn:min(40px,calc((100cqw-8px)/7))]";

function Dock({ cellId, eye, player, sourceKey }: PlayerDockProps & { player: Player; sourceKey: string }) {
  const { box, label, queue, controls, ends, underline } = usePlayerParts(player, sourceKey, {
    inView: sourceKey === cellId,
    place: cellId ?? sourceKey,
  });
  return (
    <div
      {...box}
      className="@container/dock relative border-b border-(--border-strong) bg-(--bg-elevated)"
      // As on the row: a press here is not a press on the cell.
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex h-[38px] items-center justify-between gap-1 pt-1 px-[6px] [&>:first-child]:h-[34px]">
        {label}
        {queue}
      </div>
      <div className={CONTROLS}>
        {controls}
        <span className="flex-1" />
        {ends}
        {eye}
      </div>
      {underline}
    </div>
  );
}

/** The dock in a cell: the box of the row it replaces, or no box where the row is hidden. */
export function CellDock({ rowHidden = false, ...props }: PlayerDockProps & { rowHidden?: boolean }) {
  return (
    // Over the answer pane (4), under the boot legend (6).
    <div className={`relative z-5 flex-none ${rowHidden ? "h-0" : "h-14 box-content border-b border-transparent"}`}>
      <div className="absolute inset-x-0 top-0">
        <PlayerDock {...props} />
      </div>
    </div>
  );
}

/** The dock at the foot of the page area, in flow: the page ends above it. */
export function PageDock() {
  const docked = usePlayerDocked();
  const cellOnScreen = usePlayerSlots().some(({ element }) => element.closest("[data-terminal-area]"));
  // A fullscreen mockup covers the shell; the voice still needs its transport.
  const layerOpen = useFullscreenLayerActive();
  if (!docked || cellOnScreen) return null;
  return (
    <div className={`flex-none border-t border-(--border-strong) ${layerOpen ? "relative z-[91]" : ""}`}>
      <PlayerDock />
    </div>
  );
}
