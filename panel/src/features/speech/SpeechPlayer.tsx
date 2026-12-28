/**
 * The speech player: the panel's one transport surface, there while a run
 * exists, playing or paused. `SpeechHostProvider` mounts it once; it portals
 * into the slot of the run's source, so moving between slots never touches the
 * run.
 */
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";
import { coveredByLayer, usePlayerSlot, usePlayerSlots } from "./playerSlots";
import type { PlayerSourcePort } from "./playerSource";
import { PlayerSourceLabel, usePlayerSource } from "./PlayerSourceLabel";
import { usePlayHint } from "./playHint";
import { RateButton } from "./RateButton";
import { QUEUE_PILL } from "./rowClasses";
import type { SpeechHost } from "./speechHostTypes";
import { BufferingUnderline, SpeechTransport } from "./SpeechTransport";
import { useVoiceChanges } from "./useVoiceChanges";

/** The gap under the player when no composer lines the bottom edge, in px. */
const WINDOW_GAP = 16;

/** The height of the player on one line, border included, in px: its form in the window slot. */
const PLAYER_HEIGHT = 50;

/*
 * The player on one line and, in a slot under 380px (a narrow grid cell, a page
 * between two open sidebars), on two: the source and the count over the
 * controls. The same elements either way, moved by `order`: the spacer becomes
 * the line break. There the buttons shrink evenly once 40px no longer fit; the
 * 17px are the gaps, the padding and the border around the four of them.
 */
const LINE =
  "flex h-12 items-center gap-x-[2px] px-[6px] py-1 [--speech-btn:40px] " +
  "@max-[360px]/player:h-auto @max-[360px]/player:flex-wrap @max-[360px]/player:justify-center " +
  "@max-[360px]/player:px-1 @max-[360px]/player:pb-[6px] " +
  "@max-[360px]/player:[--speech-btn:clamp(24px,calc((100cqw-17px)/4),40px)] " +
  "@max-[360px]/player:[&>:first-child]:-order-3 @max-[360px]/player:[&>:first-child]:h-[34px] @max-[360px]/player:[&>:first-child]:flex-[1_1_0]";
const SPACER = "flex-1 @max-[360px]/player:-order-1 @max-[360px]/player:basis-full";
const COUNT = `${QUEUE_PILL} bg-[rgba(255,255,255,0.08)] @max-[360px]/player:-order-2`;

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

/** Publishes the player's height, which the page and the answer pane under it leave clear. */
function usePlayerHeight(line: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const player = line.current?.parentElement;
    if (!player || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const publish = (): void => root.style.setProperty("--player-height", `${player.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(player);
    return () => {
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

interface SpeechPlayerProps {
  speech: SpeechHost;
  port: PlayerSourcePort;
  /** The voice the host synthesizes a key in; the underline reads the cache by it. */
  voiceFor: (sourceKey: string) => string;
  /** A press of play/pause: a person at the source, and a press of its transport. */
  onPlayPause: (sourceKey: string) => void;
}

export function SpeechPlayer(props: SpeechPlayerProps) {
  const { speech } = props;
  const sourceKey = speech.speakingSessionId ?? speech.pausedSessionId ?? null;
  const registered = usePlayerSlot(sourceKey);
  const layerOpen = useFullscreenLayerActive();
  const slot = coveredByLayer(layerOpen, registered) ? null : registered;
  // A cell's answer pane makes its own room.
  usePlayerRoom(slot && !slot.closest("[data-terminal-area]") ? 0 : null);
  if (sourceKey === null) return null;

  return slot ? (
    createPortal(<PlayerBar {...props} sourceKey={sourceKey} inOwnSlot />, slot)
  ) : (
    <WindowSlot overLayer={layerOpen}>
      <PlayerBar {...props} sourceKey={sourceKey} inOwnSlot={false} />
    </WindowSlot>
  );
}

interface PlayerBarProps extends SpeechPlayerProps {
  sourceKey: string;
  inOwnSlot: boolean;
}

function PlayerBar({ speech, port, voiceFor, onPlayPause, sourceKey, inOwnSlot }: PlayerBarProps) {
  const line = useRef<HTMLDivElement>(null);
  usePlayerHeight(line);
  useVoiceChanges();
  const source = usePlayerSource(sourceKey, port);
  const hintUnit = usePlayHint(sourceKey);
  // In its own slot the source is in view, whatever the route is (`/terminals` shows every project).
  const elsewhere = !inOwnSlot && !source.onScreenProject;
  const queued = speech.queueFor(sourceKey).pending.length;
  const paused = speech.pausedSessionId === sourceKey;
  const transport = {
    speechKey: sourceKey,
    // The run's own readings: the cell may be showing another of its answers.
    speech: { ...speech, ...speech.runReadings },
    voice: voiceFor(sourceKey),
  };
  return (
    <div
      role="group"
      aria-label="Speech player"
      data-elsewhere={elsewhere ? "" : undefined}
      className="relative pointer-events-auto w-full max-w-[540px] overflow-hidden rounded-xl border border-(--border-strong) bg-(--bg-elevated) shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
      data-speech-player={sourceKey}
      style={elsewhere ? { borderColor: source.project?.color ?? "var(--accent)" } : undefined}
    >
      <div ref={line} className={LINE}>
        <PlayerSourceLabel sourceKey={sourceKey} source={source} openSource={port.openSource} />
        <span className={SPACER} />
        <SpeechTransport
          {...transport}
          state={paused ? "paused" : speech.stateFor(sourceKey) === "stalled" ? "stalled" : "speaking"}
          onPress={() => onPlayPause(sourceKey)}
        />
        {source.project && (
          <RateButton project={source.project.name} testId={`speech-player-rate-${sourceKey}`} />
        )}
        {queued > 0 && (
          <span
            data-testid={`speech-player-queue-${sourceKey}`}
            className={COUNT}
          >
            +{queued}
          </span>
        )}
      </div>
      <BufferingUnderline {...transport} hintUnit={hintUnit} />
    </div>
  );
}
