/**
 * The host behind `playerHost.harness`. Apart from it, and free of app imports,
 * because a `vi.mock` factory loads this module while the app is still loading.
 */
import { useSyncExternalStore } from "react";
import type { SpeechHost } from "../useSpeechHost";

let host: SpeechHost | null = null;
const listeners = new Set<() => void>();

export function setStubHost(next: SpeechHost): void {
  host = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const useSpeechHost = () => useSyncExternalStore(subscribe, () => host!);

/** The module mock of `../useSpeechHost`. */
export const stubHostModule = () => ({ useSpeechHost, default: useSpeechHost });
