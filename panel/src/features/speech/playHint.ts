import { useSyncExternalStore } from "react";

/**
 * The unit a hovered or focused block of a page would start at, per page key.
 * The page writes it (`PagePlayFromHere`); the speech player, which stands in
 * another subtree, outlines that unit's block of its underline.
 */
const hints = new Map<string, number>();
const listeners = new Set<() => void>();

export function setPlayHint(key: string, unit: number | null): void {
  if ((hints.get(key) ?? null) === unit) return;
  if (unit === null) hints.delete(key);
  else hints.set(key, unit);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The hinted unit of `key`'s page; null when none. */
export function usePlayHint(key: string): number | null {
  return useSyncExternalStore(subscribe, () => hints.get(key) ?? null);
}
