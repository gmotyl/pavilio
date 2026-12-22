/**
 * This device's push subscription: what lets the panel server notify it with
 * the panel closed.
 *
 * {@link syncPushSubscription} brings the browser and the server in line with
 * the notifications switch. It runs on every panel load and on every flip of
 * the switch, and it posts the subscription each time, which repairs a server
 * that lost it and renews it after a fresh pairing. With the switch off it
 * removes whatever subscription it finds, so one left by a load that was cut
 * short goes too.
 *
 * An installed app can stay open for days without a load, so
 * {@link recheckPushSubscription} does the same when the page is shown again.
 *
 * ## Who notifies
 *
 * The state is `subscribed` once the server has confirmed the subscription in
 * this page load, and `useNotifier` is then silent, because the server notifies
 * this device. In every other state the page notifies.
 *
 * Checking a confirmed subscription again leaves the state `subscribed`: it most
 * likely still works, and a page hidden meanwhile would notify alongside the
 * server. The page takes over when the check fails, or as soon as the browser
 * turns out to hold no usable subscription.
 *
 * ## One run at a time
 *
 * Subscribing and unsubscribing never overlap: a call during a run makes
 * that run stop at its current step, and the same loop then does what the
 * switch says now. Every step has a time limit, because `serviceWorker.ready` never
 * settles where registration failed and a request can hang. A step that cannot
 * be cancelled may still finish later; the two that would leave something
 * behind are handled where they are made.
 */
import { pushApi } from "../../lib/api/push";
import type { PushSubscriptionBody } from "../../../shared/api/push";
import { detectHostMode } from "../host-mode/useHostMode";
import { getNotificationsEnabled, notificationsAvailability } from "./notificationsEnabled";

/** `local`: opened on the host itself, an origin that never subscribes. */
export type PushState = "off" | "pending" | "subscribed" | "failed" | "local";

/** How long one step may take before the run gives up on it. */
export const STEP_LIMIT_MS = 10_000;

/** How long a confirmed subscription is trusted before a return to the page checks it again. */
export const RECHECK_INTERVAL_MS = 60_000;

let state: PushState = "off";
const listeners = new Set<() => void>();

function isLocalOrigin(): boolean {
  return detectHostMode(window.location.hostname) === "local";
}

export function getPushState(): PushState {
  return isLocalOrigin() ? "local" : state;
}

/** Calls `listener` on every change of the state. Returns the unsubscribe. */
export function subscribePushState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setState(next: PushState): void {
  if (next === state) return;
  state = next;
  for (const listener of [...listeners]) listener();
}

/** The state while a run works towards `goal`. A confirmed subscription stays so. */
function setWorking(goal: boolean): void {
  if (!goal) setState("off");
  else if (state !== "subscribed") setState("pending");
}

/** Whether this device should be subscribed. Storage is shared, so another tab's flip counts. */
function wanted(): boolean {
  return getNotificationsEnabled() && notificationsAvailability() === "granted";
}

function supported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window;
}

let running = false;
/** Aborted when the current run is superseded. */
let superseded = new AbortController();
/** When the server last confirmed the subscription. */
let confirmedAt = 0;

/** Never throws; the outcome is published as the state. */
export function syncPushSubscription(): void {
  if (isLocalOrigin()) return;
  if (!supported()) {
    setState(wanted() ? "failed" : "off");
    return;
  }
  restart();
}

/**
 * For a page that is shown again. Leaves a run in progress alone, and a
 * subscription confirmed within {@link RECHECK_INTERVAL_MS}; anything else is
 * synced at once.
 */
export function recheckPushSubscription(): void {
  if (isLocalOrigin()) return;
  if (!wanted()) {
    // Revoked, or switched off in another tab. Forgetting the confirmation makes
    // the first return after it is wanted again sync without waiting.
    setState("off");
    return;
  }
  if (running) return;
  if (state === "subscribed" && Date.now() - confirmedAt < RECHECK_INTERVAL_MS) return;
  syncPushSubscription();
}

function restart(): void {
  superseded.abort();
  setWorking(wanted());
  if (!running) void run();
}

async function run(): Promise<void> {
  running = true;
  let goal: boolean;
  let outcome: PushState;
  let stop: AbortSignal;
  do {
    superseded = new AbortController();
    stop = superseded.signal;
    goal = wanted();
    setWorking(goal);
    outcome = goal ? await subscribeDevice(stop) : await unsubscribeDevice(stop);
  } while (stop.aborted || goal !== wanted());
  running = false;
  if (outcome === "subscribed") confirmedAt = Date.now();
  setState(outcome);
}

async function subscribeDevice(stop: AbortSignal): Promise<PushState> {
  try {
    const registration = await limited(() => navigator.serviceWorker.ready, stop);
    const { publicKey } = await limited((signal) => pushApi.key({ signal }), stop);
    const key = bytesOf(publicKey);
    const { pushManager } = registration;
    let subscription = await limited(() => pushManager.getSubscription(), stop);
    if (subscription && !isMadeWith(subscription, key)) {
      const outdated = subscription;
      await limited(() => outdated.unsubscribe(), stop);
      subscription = null;
    }
    if (!subscription) {
      // Nothing for the server to reach, so the page notifies until there is.
      setState("pending");
      subscription = await subscribeWith(pushManager, key, stop);
    }
    const body = subscription.toJSON() as PushSubscriptionBody;
    // Not cut short by `stop`: the server could still store a request we gave
    // up on, after the delete that follows a switch-off.
    await limited((signal) => pushApi.subscribe(body, { signal }));
    return "subscribed";
  } catch (err) {
    if (!stop.aborted) {
      console.warn("[panel] push subscription failed; notifications need the panel running", err);
    }
    return "failed";
  }
}

function subscribeWith(
  pushManager: PushManager,
  key: Uint8Array<ArrayBuffer>,
  stop: AbortSignal,
): Promise<PushSubscription> {
  return limited((signal) => {
    const made = pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    // `subscribe` cannot be cancelled. One that succeeds after we gave up on it
    // is a subscription nobody accounts for: run again to post or remove it.
    made.then(
      () => {
        if (signal.aborted) restart();
      },
      () => {},
    );
    return made;
  }, stop);
}

async function unsubscribeDevice(stop: AbortSignal): Promise<PushState> {
  try {
    const registration = await limited(() => navigator.serviceWorker.ready, stop);
    const subscription = await limited(() => registration.pushManager.getSubscription(), stop);
    if (!subscription) return "off";
    // Neither depends on the other: whichever succeeds ends the pushes. Not cut
    // short, so that switching on again starts from a settled browser.
    const results = await Promise.allSettled([
      limited(() => subscription.unsubscribe()),
      limited((signal) => pushApi.unsubscribe(subscription.endpoint, { signal })),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        console.warn("[panel] push subscription not fully removed", result.reason);
      }
    }
  } catch {
    // Superseded, or no worker to hold a subscription.
  }
  return "off";
}

/**
 * `step`, given up on after {@link STEP_LIMIT_MS} or when `stop` aborts. The
 * signal it is handed aborts at the same moment.
 */
async function limited<T>(step: (signal: AbortSignal) => Promise<T>, stop?: AbortSignal): Promise<T> {
  stop?.throwIfAborted();
  const limit = new AbortController();
  const givenUp = new Promise<never>((_, reject) => {
    limit.signal.addEventListener("abort", () => reject(limit.signal.reason));
  });
  const timer = setTimeout(() => limit.abort(new Error("timed out")), STEP_LIMIT_MS);
  const onStop = () => limit.abort(stop?.reason);
  stop?.addEventListener("abort", onStop);
  try {
    return await Promise.race([step(limit.signal), givenUp]);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener("abort", onStop);
  }
}

/** The bytes of a base64url string. */
function bytesOf(base64url: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64url.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** False when the browser does not say: a wrong key would mean silence. */
function isMadeWith(subscription: PushSubscription, key: Uint8Array): boolean {
  const used = subscription.options?.applicationServerKey;
  if (!used) return false;
  const bytes = new Uint8Array(used);
  return bytes.length === key.length && bytes.every((byte, i) => byte === key[i]);
}
