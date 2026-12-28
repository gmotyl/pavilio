import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PlayerSlot } from "./PlayerSlot";
import { usePlayerSlots } from "./playerSlots";

/** The page area a page's player slot is drawn in; null outside the shell. */
const StageContext = createContext<HTMLElement | null>(null);

/** A page's slot is at least this wide, in px: the player on one line, with room for its label. */
const MIN_SLOT = 480;

const NO_ROOM = { "--player-room": "0px" } as CSSProperties;

/**
 * The box around the routed page's scroll area. A page's player stands here,
 * outside what scrolls, so it keeps its place while the page moves under it.
 *
 * Its content reads `--player-room` (set by `SpeechPlayer`), how much of the
 * foot the player covers: the scroll area ends with that much padding, so the
 * last lines scroll clear, and the floating action moves up by it. None while
 * terminals are on the page: they fill it exactly, and padding would make the
 * shell scroll.
 */
export function PageStage({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const terminals = usePlayerSlots().some(
    ({ element }) => element.closest("[data-terminal-area]") && stage?.contains(element),
  );
  return (
    <div ref={setStage} className="relative flex-1 min-h-0" style={terminals ? NO_ROOM : undefined}>
      <StageContext.Provider value={stage}>{children}</StageContext.Provider>
    </div>
  );
}

/**
 * A page's player slot: at the foot of the page area, over the page's own
 * column, which this is rendered in and measured by. Beside a file list the
 * column may be narrower than the player; the slot then reaches past it, within
 * the page area. Without a stage there is no slot, and the page speaks from the
 * window's.
 */
export function PagePlayerSlot({ sourceKey }: { sourceKey: string }) {
  const stage = useContext(StageContext);
  const column = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const page = column.current;
    if (!stage || !page) return;
    const measure = (): void => {
      const own = page.getBoundingClientRect();
      const area = stage.getBoundingClientRect();
      // The part of the column in sight: the page area may scroll sideways.
      const from = Math.max(0, own.left - area.left);
      const to = Math.min(area.width, own.right - area.left);
      const width = Math.min(area.width, Math.max(to - from, MIN_SLOT));
      const left = Math.max(0, Math.min((from + to - width) / 2, area.width - width));
      setSpan((was) => (was.left === left && was.width === width ? was : { left, width }));
    };
    measure();
    // Whatever moves the column sideways changes its width or the page area's, or is a scroll.
    stage.addEventListener("scroll", measure, { capture: true, passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(page);
    observer?.observe(stage);
    return () => {
      stage.removeEventListener("scroll", measure, { capture: true });
      observer?.disconnect();
    };
  }, [stage]);
  return (
    <>
      <div ref={column} />
      {stage &&
        createPortal(
          <div className="absolute bottom-0 z-4" style={span}>
            <PlayerSlot sourceKey={sourceKey} />
          </div>,
          stage,
        )}
    </>
  );
}
