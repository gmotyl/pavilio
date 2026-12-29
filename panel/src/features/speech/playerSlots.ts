/**
 * Where the run's source is on screen: every mounted source (a terminal cell or
 * a page) offers an element under its source key. The player portals into a
 * page's; a cell with one draws the player itself (`CellPlayer`).
 *
 * A key may be held twice for a moment — a cell remounting on a relayout, its
 * answer pane taking the slot over — so registrations are kept in order: the
 * newest answers, and an unregister takes away only its own.
 */
import { useSyncExternalStore } from "react";
import { useFullscreenLayerActive } from "../shell/Layout/fullscreenLayer";

interface Registration {
  sourceKey: string;
  element: HTMLElement;
}

let registrations: readonly Registration[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly Registration[]): void {
  registrations = next;
  for (const listener of [...listeners]) listener();
}

/** Offers `element` as the source's slot; returns the unregister. */
export function registerPlayerSlot(sourceKey: string, element: HTMLElement): () => void {
  const own: Registration = { sourceKey, element };
  publish([...registrations, own]);
  return () => {
    if (registrations.includes(own)) publish(registrations.filter((entry) => entry !== own));
  };
}

/**
 * Says the slots may stand elsewhere than they did: two cells of one size that
 * trade places change no box a ResizeObserver could see.
 */
export function notePlayerSlotsMoved(): void {
  if (registrations.length > 0) publish([...registrations]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The source's slot right now, for a caller outside render; see {@link usePlayerSlot}. */
export function playerSlotOf(sourceKey: string | null): HTMLElement | null {
  return registrations.filter((entry) => entry.sourceKey === sourceKey).at(-1)?.element ?? null;
}

/** Whether an open fullscreen layer covers the source: it has no slot inside the layer. */
export function coveredByLayer(layerOpen: boolean, slot: HTMLElement | null): boolean {
  return layerOpen && !slot?.closest("[data-terminal-fullscreen]");
}

/** The source's slot; null when it offers none. */
export function usePlayerSlot(sourceKey: string | null): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => playerSlotOf(sourceKey));
}

/** The source's slot, unless a fullscreen layer covers it; null means the window slot. */
export function useUncoveredSlot(sourceKey: string | null): HTMLElement | null {
  const slot = usePlayerSlot(sourceKey);
  return coveredByLayer(useFullscreenLayerActive(), slot) ? null : slot;
}

/** Every slot on offer; the same array until one comes, goes or moves. */
export function usePlayerSlots(): readonly Registration[] {
  return useSyncExternalStore(subscribe, () => registrations);
}
