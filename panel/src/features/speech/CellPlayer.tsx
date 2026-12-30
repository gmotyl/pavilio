/**
 * The speech player in a terminal cell. From 768px up it stands in the Speech
 * row of the run's own cell, in flow; where that row is too narrow or hidden it
 * is the dock (`PlayerDock`), as in any visible cell below 768px. A page's row
 * carries its player by the same width; too narrow, the player floats (`SpeechPlayer`).
 */
import { useContext, useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useIsMobile } from "../shell/useIsMobile";
import { usePlayerDocked } from "./PlayerDock";
import { PlayerContext, playerSourceKey, usePlayerParts, type Player } from "./playerParts";
import { registerPlayerSlot, useUncoveredSlot } from "./playerSlots";

/**
 * The narrowest cell with the player in its row, in px: the row's own controls
 * and the player's six. `CellPlayer.layout.test.tsx` holds the row to it.
 */
export const ROW_PLAYER_MIN_WIDTH = 600;

/** Tells `report` whether the element is under {@link ROW_PLAYER_MIN_WIDTH}, now and at every resize; returns the stop. */
function watchNarrow(element: HTMLElement, report: (narrow: boolean) => void): () => void {
  const measure = (): void => {
    const { width } = element.getBoundingClientRect();
    // No width is a cell or row not laid out, not a narrow one.
    report(width > 0 && width < ROW_PLAYER_MIN_WIDTH);
  };
  measure();
  if (typeof ResizeObserver === "undefined") return () => {};
  // At once: a frame with the player cut off would be painted otherwise.
  const observer = new ResizeObserver(() => flushSync(measure));
  observer.observe(element);
  return () => observer.disconnect();
}

/** Whether the cell is narrow. Its own width, which no form of the player changes. */
function useNarrowCell(cell: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => (cell.current ? watchNarrow(cell.current, setNarrow) : undefined), [cell]);
  return narrow;
}

/** A page's Speech row with room for the player is a slot of its own, beside the page's (`PagePlayerSlot`). */
const pageRowKey = (pageKey: string): string => `row:${pageKey}`;

/** Offers the page's Speech row to the player while the row is wide enough. The ref is for the row's root. */
export function usePageRow(pageKey: string, row: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    let withdraw: (() => void) | null = null;
    const stop = watchNarrow(element, (narrow) => {
      if (narrow === (withdraw === null)) return;
      withdraw?.();
      withdraw = narrow ? null : registerPlayerSlot(pageRowKey(pageKey), element);
    });
    return () => {
      stop();
      withdraw?.();
    };
  }, [pageKey, row]);
}

/**
 * Whether the page's Speech row is the player's place: from 768px up, on screen and wide enough.
 * The row and the floating `SpeechPlayer` both go by this one reading, so the player is in one
 * place in every commit.
 */
export function usePlayerOnPageRow(pageKey: string | null): boolean {
  const row = useUncoveredSlot(pageKey && pageRowKey(pageKey));
  return !useIsMobile() && row !== null;
}

export type CellPlayerForm = "row" | "dock";

/** The form of the player in this cell; null while it has none. */
export function useCellPlayer(cell: RefObject<HTMLElement | null>, rowShown: boolean): CellPlayerForm | null {
  const player = useContext(PlayerContext);
  // The slot `SpeechPlayer` goes by too, so the player is in one place in every commit.
  const slot = useUncoveredSlot(player && playerSourceKey(player));
  const phone = useIsMobile();
  const phoneDock = usePlayerDocked();
  const narrow = useNarrowCell(cell);
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setElement(cell.current), [cell]);
  if (phone) return phoneDock ? "dock" : null;
  if (!slot || !element?.contains(slot)) return null;
  return rowShown && !narrow ? "row" : "dock";
}

/** The player in its source's Speech row. The cell or page names the source and the pill by the eye the count, so it does neither. */
export function RowPlayer({ sourceKey }: { sourceKey: string }) {
  const player = useContext(PlayerContext);
  return player && <RowBar player={player} cellId={sourceKey} />;
}

function RowBar({ player, cellId }: { player: Player; cellId: string }) {
  const { box, controls, ends, underline } = usePlayerParts(player, cellId, { inView: true, place: cellId });
  return (
    <div
      {...box}
      // As tall as the row's buttons: 36px ones over the underline's 4px.
      className="relative flex h-11 flex-none items-center gap-[2px] overflow-hidden rounded-lg border border-(--border-strong) bg-[rgba(255,255,255,0.04)] px-1 pb-[5px] pt-px [--speech-btn:36px]"
    >
      {controls}
      <span role="separator" aria-orientation="vertical" className="mx-1 h-5 w-px flex-none bg-(--border-strong)" />
      {ends}
      {underline}
    </div>
  );
}
