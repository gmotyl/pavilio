import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PlayerSlot } from "./PlayerSlot";
import { usePlayerSlots } from "./playerSlots";

/** The page area a page's player slot is drawn in; null outside the shell. */
const StageContext = createContext<HTMLElement | null>(null);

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
 * column, which this is rendered in and measured by. Without a stage there is
 * no slot, and the page speaks from the window's.
 */
export function PagePlayerSlot({ sourceKey }: { sourceKey: string }) {
  const stage = useContext(StageContext);
  const column = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const page = column.current;
    if (!stage || !page) return;
    const measure = (): void => {
      const { left, width } = page.getBoundingClientRect();
      setSpan({ left: left - stage.getBoundingClientRect().left, width });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // Whatever moves the column sideways changes its width or the page area's.
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    observer.observe(stage);
    return () => observer.disconnect();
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
