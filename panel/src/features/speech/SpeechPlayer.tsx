/**
 * The speech player: the panel's one transport surface, there while a run
 * exists, playing or paused. `SpeechHostProvider` mounts it once; it portals
 * into the slot of the run's source, so moving between slots never touches the
 * run.
 */
import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";
import { coveredByLayer, usePlayerSlot, usePlayerSlots } from "./playerSlots";
import type { PlayerSourcePort } from "./playerSource";
import { PlayerSourceLabel, usePlayerSource } from "./PlayerSourceLabel";
import type { SpeechHost } from "./speechHostTypes";

/** The gap under the player when no composer lines the bottom edge, in px. */
const WINDOW_GAP = 16;

/** The player's height, border included, in px. */
const PLAYER_HEIGHT = 50;

/**
 * How far above the window's bottom edge the player clears the composers there.
 * Only the cells along the bottom edge count, and of those only an open answer
 * pane has a composer: it reaches from the slot's foot to the pane's. A pane
 * dragged short leaves the player room under its composer.
 */
function composerLift(slots: readonly { element: HTMLElement }[]): number {
  const cells = slots.flatMap(({ element }) => {
    const area = element.closest("[data-terminal-area]");
    const pane = element.closest("[data-answer-pane]");
    return area
      ? [{
          edge: area.getBoundingClientRect().bottom,
          top: element.getBoundingClientRect().bottom,
          foot: pane?.getBoundingClientRect().bottom ?? null,
        }]
      : [];
  });
  // Within a pixel or so: a grid's tracks round apart.
  const bottomEdge = Math.max(...cells.map(({ edge }) => edge)) - 2;
  const composers = cells
    .flatMap(({ edge, top, foot }) => (foot !== null && edge >= bottomEdge ? [{ top, foot }] : []))
    .sort((a, b) => b.foot - a.foot);
  let lift = 0;
  // Lowest first: clearing one composer may raise the player into the next.
  for (const { top, foot } of composers) {
    const playerTop = window.innerHeight - lift - WINDOW_GAP - PLAYER_HEIGHT;
    if (foot > playerTop) lift = Math.max(lift, window.innerHeight - top);
  }
  return lift;
}

function useComposerLift(): number {
  const slots = usePlayerSlots();
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    const measure = (): void => setLift(composerLift(slots));
    measure();
    window.addEventListener("resize", measure);
    // A composer that grows takes its height from the answer body, the box before the slot's own.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    for (const { element } of slots) {
      const anchor = element.parentElement;
      for (const box of [anchor, anchor?.previousElementSibling]) if (box) observer?.observe(box);
    }
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [slots]);
  return lift;
}

/** The bottom-centre of the panel, for a source with no slot on screen. */
function WindowSlot({ overLayer, children }: { overLayer: boolean; children: ReactNode }) {
  const lift = useComposerLift();
  return (
    <div
      data-testid="player-window-slot"
      // Under the phone's sidebars and every dialog; over a fullscreen layer (z-90) while one is open.
      className={`fixed inset-x-0 flex justify-center px-[10px] pointer-events-none ${overLayer ? "z-[91]" : "z-30"}`}
      style={{ bottom: lift + WINDOW_GAP }}
    >
      {children}
    </div>
  );
}

export function SpeechPlayer({ speech, port }: { speech: SpeechHost; port: PlayerSourcePort }) {
  const sourceKey = speech.speakingSessionId ?? speech.pausedSessionId ?? null;
  const registered = usePlayerSlot(sourceKey);
  const layerOpen = useFullscreenLayerActive();
  if (sourceKey === null) return null;

  return registered && !coveredByLayer(layerOpen, registered) ? (
    createPortal(<PlayerBar sourceKey={sourceKey} port={port} inOwnSlot />, registered)
  ) : (
    <WindowSlot overLayer={layerOpen}>
      <PlayerBar sourceKey={sourceKey} port={port} inOwnSlot={false} />
    </WindowSlot>
  );
}

interface PlayerBarProps {
  sourceKey: string;
  port: PlayerSourcePort;
  inOwnSlot: boolean;
}

function PlayerBar({ sourceKey, port, inOwnSlot }: PlayerBarProps) {
  const source = usePlayerSource(sourceKey, port);
  // In its own slot the source is in view, whatever the route is (`/terminals` shows every project).
  const elsewhere = !inOwnSlot && !source.onScreenProject;
  return (
    <div
      role="group"
      aria-label="Speech player"
      data-elsewhere={elsewhere ? "" : undefined}
      className="pointer-events-auto w-full max-w-[540px] overflow-hidden rounded-xl border border-(--border-strong) bg-(--bg-elevated) shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
      data-speech-player={sourceKey}
      style={elsewhere ? { borderColor: source.project?.color ?? "var(--accent)" } : undefined}
    >
      <div className="flex h-12 items-center gap-[2px] px-[6px] py-1">
        <PlayerSourceLabel sourceKey={sourceKey} source={source} openSource={port.openSource} />
      </div>
    </div>
  );
}
