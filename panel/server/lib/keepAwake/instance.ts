// The panel's one keep-awake service, built from the real terminals, preferences, process list
// and Windows helper. Starting it also registers its stop with shutdown.

import { detectHostPlatform } from "../host-platform.js";
import { getPreferences } from "../preferences-store.js";
import { readProcesses } from "../session-tree.js";
import { stopOnShutdown } from "../shutdown.js";
import { listSessions } from "../terminal-manager.js";
import { getSnapshot, subscribe } from "../terminalActivity.js";
import { startWindowsHelper } from "./hold.js";
import { startKeepAwake, type KeepAwake } from "./index.js";
import { getReport } from "./reports.js";

let current: KeepAwake | null = null;

/** Off unless the preference says otherwise; it may be absent or edited by hand. */
function readSettings(): { enabled: boolean } {
  const saved = getPreferences().keepAwake as { enabled?: unknown } | null | undefined;
  return { enabled: saved?.enabled === true };
}

export function startPanelKeepAwake(): KeepAwake {
  if (current) return current;
  current = startKeepAwake({
    supported: detectHostPlatform() === "wsl",
    getSettings: readSettings,
    getSnapshot,
    subscribe,
    listSessions,
    getReport,
    readProcesses,
    startHelper: startWindowsHelper,
    now: Date.now,
    log: (msg) => console.warn(`[keep-awake] ${msg}`),
  });
  stopOnShutdown(stopPanelKeepAwake);
  return current;
}

export function getKeepAwake(): KeepAwake | null {
  return current;
}

export function stopPanelKeepAwake(): void {
  current?.stop();
  current = null;
}
