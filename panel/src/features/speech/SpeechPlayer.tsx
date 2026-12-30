/**
 * The speech player: the panel's one transport surface, there while a run
 * exists, playing or paused. This is its floating form, from 768px up: at the
 * foot of the page that speaks, or of the window for a source that is not on
 * screen. A terminal cell on screen has the player on its Speech row instead
 * (`CellPlayer`), as has a page whose row is wide enough, and below 768px it is
 * a dock (`PlayerDock`). It only shows
 * the run, so moving between places never touches it. `SpeechHostProvider`
 * mounts this once.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";
import { useIsMobile } from "../shell/useIsMobile";
import { usePlayerOnPageRow } from "./CellPlayer";
import { playerSourceKey, usePlayerParts, type Player } from "./playerParts";
import { usePlayerSlots, useUncoveredSlot } from "./playerSlots";

/** The gap under the player when no composer lines the bottom edge, in px. */
const WINDOW_GAP = 16;

/** The height of the player on one line, border included, in px: its form in the window slot. */
const PLAYER_HEIGHT = 50;

/*
 * The player on one line and, in a slot under 380px (a page between two open
 * sidebars), on two: the source and the count over the controls. The same
 * elements either way, moved by `order`: the spacer becomes the line break.
 * There the buttons shrink evenly once 40px no longer fit; the 24px are the
 * gaps, the separator, the padding and the border around the six of them.
 */
const LINE =
  "flex h-12 items-center gap-x-[2px] px-[6px] py-1 [--speech-btn:40px] " +
  "@max-[360px]/player:h-auto @max-[360px]/player:flex-wrap @max-[360px]/player:justify-center " +
  "@max-[360px]/player:px-1 @max-[360px]/player:pb-[6px] " +
  "@max-[360px]/player:[--speech-btn:clamp(24px,calc((100cqw-24px)/6),40px)] " +
  "@max-[360px]/player:[&>:first-child]:-order-3 @max-[360px]/player:[&>:first-child]:h-[34px] @max-[360px]/player:[&>:first-child]:flex-[1_1_0]";
const SPACER = "flex-1 @max-[360px]/player:-order-1 @max-[360px]/player:basis-full";

/**
 * Publishes how much of the page's foot the player covers from its place
 * `bottom` px up, for the page to leave clear (`PageStage`); null covers none of it.
 */
function usePlayerRoom(bottom: number | null): void {
  useLayoutEffect(() => {
    if (bottom === null) return;
    const root = document.documentElement;
    root.style.setProperty(
      "--player-room",
      `calc(var(--player-height, ${PLAYER_HEIGHT}px) + ${bottom + WINDOW_GAP}px)`,
    );
    return () => void root.style.removeProperty("--player-room");
  }, [bottom]);
}

/** Publishes the player's height, which the page under it leaves clear. */
function usePlayerHeight(line: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const player = line.current?.parentElement;
    if (!player || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const publish = (): void => root.style.setProperty("--player-height", `${player.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    // From the next frame: a page row grown too narrow raises this player within a ResizeObserver's
    // turn, and a box first observed there is left undelivered, which the browser reports as an error.
    const frame = requestAnimationFrame(() => observer.observe(player));
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      root.style.removeProperty("--player-height");
    };
  }, [line]);
}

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
  usePlayerRoom(lift + WINDOW_GAP);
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

export function SpeechPlayer({ player }: { player: Player }) {
  // Nothing floats below 768px, nor over a cell, nor for a page whose row carries the player.
  const sourceKey = useIsMobile() ? null : playerSourceKey(player);
  const slot = useUncoveredSlot(sourceKey);
  const layerOpen = useFullscreenLayerActive();
  const inCell = Boolean(slot?.closest("[data-terminal-area]"));
  // The reading the page's row goes by too (`DocumentSpeechBar`).
  const onPageRow = usePlayerOnPageRow(sourceKey);
  usePlayerRoom(slot && !inCell && !onPageRow ? 0 : null);
  if (sourceKey === null || inCell || onPageRow) return null;

  return slot ? (
    createPortal(<PlayerBar player={player} sourceKey={sourceKey} inView />, slot)
  ) : (
    <WindowSlot overLayer={layerOpen}>
      <PlayerBar player={player} sourceKey={sourceKey} inView={false} />
    </WindowSlot>
  );
}

function PlayerBar({ player, sourceKey, inView }: { player: Player; sourceKey: string; inView: boolean }) {
  const { box, label, controls, queue, ends, underline } = usePlayerParts(player, sourceKey, {
    inView,
    place: sourceKey,
  });
  const line = useRef<HTMLDivElement>(null);
  usePlayerHeight(line);
  return (
    <div
      {...box}
      className="relative pointer-events-auto w-full max-w-[540px] overflow-hidden rounded-xl border border-(--border-strong) bg-(--bg-elevated) shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
    >
      <div ref={line} className={LINE}>
        {label}
        <span className={SPACER} />
        {controls}
        {queue}
        <span role="separator" aria-orientation="vertical" className="mx-1 @max-[360px]/player:mx-0 h-[22px] w-px flex-none bg-(--border-strong)" />
        {ends}
      </div>
      {underline}
    </div>
  );
}
