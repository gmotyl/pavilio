// The panel's one push scheduler, built from the real terminal activity, sessions, Mobile
// access state and sender. Starting it also registers its stop with shutdown.

import { latestUtteranceText } from "../../routes/speech.js";
import { stopOnShutdown } from "../shutdown.js";
import { detectTailscale } from "../tailscale.js";
import { listSessions } from "../terminal-manager.js";
import { getState, subscribe } from "../terminalActivity.js";
import { buildPushPayload } from "./pushPayload.js";
import { startPushScheduler, type PushScheduler } from "./pushScheduler.js";
import { sendPush } from "./pushSender.js";
import { activeSubscriptions } from "./pushState.js";

let current: PushScheduler | null = null;

/** `port` is the one the panel is bound to, which may differ from the configured one. */
export function startPanelPushScheduler(port: number): PushScheduler {
  if (current) return current;
  current = startPushScheduler({
    subscribe,
    getState,
    getSession: (id) => listSessions().find((s) => s.id === id),
    // With no device subscribed there is nobody to send to, so Tailscale is not asked.
    // `fresh`: a cached "on" could be older than Mobile access being switched off.
    isMobileAccessOn: async () =>
      activeSubscriptions().length > 0 &&
      (await detectTailscale(port, { fresh: true })).state === "on",
    send: async (session) =>
      sendPush(buildPushPayload({ session, latestUtterance: latestUtteranceText(session.id) })),
    log: (msg) => console.warn(`[push] ${msg}`),
  });
  stopOnShutdown(stopPanelPushScheduler);
  return current;
}

export function stopPanelPushScheduler(): void {
  current?.stop();
  current = null;
}
