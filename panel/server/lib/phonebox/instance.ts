// The panel's one PhoneBox bridge, built from the real terminal activity, sessions, preferences
// and PhoneBox client. Starting it also registers its stop with shutdown.

import { preferences } from "../../../src/preferences/declarations";
import { normalisePhoneBox } from "../../../src/preferences/phonebox.preferences";
import type { SidebarOrder } from "../../../src/features/shell/sidebarOrder";
import { getConfig } from "../../config.js";
import { latestUtteranceText } from "../../routes/speech.js";
import { getPreferences } from "../preferences-store.js";
import { projectGroup } from "../projects/group.js";
import { projectKind } from "../projects/kind.js";
import { stopOnShutdown } from "../shutdown.js";
import { listSessions, onSessionsChanged } from "../terminal-manager.js";
import { getSnapshot, subscribe } from "../terminalActivity.js";
import { startPhoneBoxBridge, type PhoneBoxBridge } from "./bridge.js";
import { orderProjects, type OrderedProject } from "./feed.js";
import { postToPhoneBox } from "./phoneboxClient.js";

let current: PhoneBoxBridge | null = null;

function savedOrder(): SidebarOrder {
  const { key, codec, default: none } = preferences.sidebarOrder;
  try {
    return codec.parse(JSON.stringify(getPreferences()[key]));
  } catch {
    return none; // never saved, or edited by hand into something else
  }
}

/** Only the projects asked for are read: the merge gives them the same order as it does among all. */
function describeProject(name: string): OrderedProject {
  const { projectsDir } = getConfig();
  try {
    return { name, group: projectGroup(projectsDir, name), kind: projectKind(projectsDir, name) };
  } catch {
    return { name, group: null, kind: "project" };
  }
}

export function startPanelPhoneBoxBridge(): PhoneBoxBridge {
  if (current) return current;
  current = startPhoneBoxBridge({
    getSnapshot,
    subscribe,
    listSessions,
    onSessionsChanged,
    orderProjects: (names) => orderProjects(names.map(describeProject), savedOrder()),
    latestAnswer: latestUtteranceText,
    getSettings: () => normalisePhoneBox(getPreferences().phonebox),
    send: (host, path, body) => postToPhoneBox({ host }, path, body),
    log: (msg) => console.warn(`[phonebox] ${msg}`),
  });
  stopOnShutdown(stopPanelPhoneBoxBridge);
  return current;
}

export function getPhoneBoxBridge(): PhoneBoxBridge | null {
  return current;
}

export function stopPanelPhoneBoxBridge(): void {
  current?.stop();
  current = null;
}

export function _setPhoneBoxBridgeForTests(bridge: PhoneBoxBridge | null): void {
  current = bridge;
}
