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
 * ## Where it applies
 *
 * Only on the panel's tailnet address, because the server sends pushes only
 * while Mobile access serves the panel there. On any other origin the browser's
 * push is never touched, not even to remove a subscription found there, and the
 * page notifies.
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
 * A check that gets no answer from the server is not such a failure while the
 * browser holds the subscription confirmed before. A phone often wakes before
 * its network does, and a page that cannot reach the server hears of no session
 * wanting attention either. The state stays `subscribed`, unconfirmed, and the
 * next return checks again. A return during a check that then gets no answer
 * counts as that next return: the check runs once more.
 *
 * ## A removal that fails
 *
 * Either half ends the pushes: without its subscription the browser gets none,
 * and without its entry the server sends none. Only when both fail does this
 * device stay reachable. The state is `off` all the same, as the switch says,
 * and every return tries again until one half succeeds.
 *
 * ## One run at a time
 *
 * Subscribing and unsubscribing never overlap: a call during a run makes
 * that run stop at its current step, and the same loop then does what the
 * switch says now. Every step has a time limit, because `serviceWorker.ready` never
 * settles where registration failed and a request can hang. A step that cannot
 * be cancelled may still finish later; those that change the browser's
 * subscription then start another run ({@link reconcileIfLate}).
 */
import { pushApi } from "../../lib/api/push";
import type { PushSubscriptionBody } from "../../../shared/api/push";
import { getNotificationsEnabled, notificationsAvailability } from "./notificationsEnabled";

/** `local`: an origin that never subscribes, which is any but a tailnet address. */
export type PushState = "off" | "pending" | "subscribed" | "failed" | "local";

/** How long one step may take before the run gives up on it. */
export const STEP_LIMIT_MS = 10_000;

/** How long a confirmed subscription is trusted before a return to the page checks it again. */
export const RECHECK_INTERVAL_MS = 60_000;

let state: PushState = "off";
const listeners = new Set<() => void>();

/** Whether the panel was opened by a MagicDNS name, with or without the root dot. */
function onTailnetAddress(): boolean {
  return /\.ts\.net\.?$/i.test(window.location.hostname);
}

export function getPushState(): PushState {
  return onTailnetAddress() ? state : "local";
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
/** The page was shown again during the current run. */
let shownMeanwhile = false;
/**
 * The latest run left something for the next return: it got no answer from the
 * server, or it may have left this device subscribed with the switch off.
 */
let unfinished = false;
/** Aborted when the current run is superseded. */
let superseded = new AbortController();
/** What the server last confirmed, and when. */
let confirmed = { endpoint: "", at: 0 };

/** Never throws; the outcome is published as the state. */
export function syncPushSubscription(): void {
  if (!onTailnetAddress()) return;
  if (!supported()) {
    setState(wanted() ? "failed" : "off");
    return;
  }
  restart();
}

/**
 * For a page that is shown again. Leaves a subscription confirmed within
 * {@link RECHECK_INTERVAL_MS} alone, and a run in progress unless that ends
 * unfinished. With the switch off only an unfinished run is repeated. Anything
 * else is synced at once.
 */
export function recheckPushSubscription(): void {
  if (!wanted()) {
    // Revoked, or switched off in another tab. Forgetting the confirmation makes
    // the first return after it is wanted again sync without waiting.
    setState("off");
  }
  if (running) {
    shownMeanwhile = true;
    return;
  }
  if (!wanted() && !unfinished) return;
  // Negative when the clock was set back, which says nothing about the real age.
  const age = Date.now() - confirmed.at;
  if (state === "subscribed" && age >= 0 && age < RECHECK_INTERVAL_MS) return;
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
    shownMeanwhile = false;
    unfinished = false;
    goal = wanted();
    setWorking(goal);
    outcome = goal ? await subscribeDevice(stop) : await unsubscribeDevice(stop);
  } while (stop.aborted || goal !== wanted());
  running = false;
  setState(outcome);
  // Each return is used up by one extra run, so this cannot repeat by itself.
  if (unfinished && shownMeanwhile) restart();
}

async function subscribeDevice(stop: AbortSignal): Promise<PushState> {
  try {
    const registration = await limited(() => navigator.serviceWorker.ready, stop);
    const { publicKey } = await answered((signal) => pushApi.key({ signal }), stop);
    const key = bytesOf(publicKey);
    const { pushManager } = registration;
    let subscription = await limited(() => pushManager.getSubscription(), stop);
    if (subscription && !isMadeWith(subscription, key)) {
      const outdated = subscription;
      await limited((signal) => reconcileIfLate(outdated.unsubscribe(), signal), stop);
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
    await answered((signal) => pushApi.subscribe(body, { signal }));
    confirmed = { endpoint: subscription.endpoint, at: Date.now() };
    return "subscribed";
  } catch (err) {
    unfinished = err instanceof NoAnswer;
    if (unfinished && state === "subscribed" && (await holdsConfirmed(stop))) {
      return "subscribed";
    }
    if (!stop.aborted) {
      console.warn("[panel] push subscription failed; notifications need the panel running", err);
    }
    return "failed";
  }
}

/** Whether the browser still holds the subscription the server last confirmed. */
async function holdsConfirmed(stop: AbortSignal): Promise<boolean> {
  try {
    const { pushManager } = await limited(() => navigator.serviceWorker.ready, stop);
    const held = await limited(() => pushManager.getSubscription(), stop);
    return held?.endpoint === confirmed.endpoint;
  } catch {
    return false;
  }
}

function subscribeWith(
  pushManager: PushManager,
  key: Uint8Array<ArrayBuffer>,
  stop: AbortSignal,
): Promise<PushSubscription> {
  const options = { userVisibleOnly: true, applicationServerKey: key };
  return limited((signal) => reconcileIfLate(pushManager.subscribe(options), signal), stop);
}

/**
 * A change to the browser's subscription, which cannot be cancelled. One that
 * succeeds after we gave up on it leaves the browser other than the runs since
 * have found it: run again to post, replace or remove what it holds now.
 */
function reconcileIfLate<T>(change: Promise<T>, signal: AbortSignal): Promise<T> {
  change.then(
    () => {
      if (signal.aborted) restart();
    },
    () => {},
  );
  return change;
}

async function unsubscribeDevice(stop: AbortSignal): Promise<PushState> {
  try {
    const registration = await limited(() => navigator.serviceWorker.ready, stop);
    const subscription = await limited(() => registration.pushManager.getSubscription(), stop);
    if (!subscription) return "off";
    // Neither depends on the other, and either is enough. Not cut short, so that
    // switching on again starts from a settled browser.
    const results = await Promise.allSettled([
      limited((signal) => reconcileIfLate(subscription.unsubscribe(), signal)),
      limited((signal) => pushApi.unsubscribe(subscription.endpoint, { signal })),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        console.warn("[panel] push subscription not fully removed", result.reason);
      }
    }
    unfinished = results.every((result) => result.status === "rejected");
  } catch {
    // Superseded, or the browser did not say what it holds.
    unfinished = true;
  }
  return "off";
}

/** The server could not be reached, or did not answer in time. */
class NoAnswer extends Error {}

class TimedOut extends Error {}

/** A request as a {@link limited} step; rejects with `NoAnswer` when none came. */
async function answered<T>(
  request: (signal: AbortSignal) => Promise<T>,
  stop?: AbortSignal,
): Promise<T> {
  try {
    return await limited(request, stop);
  } catch (err) {
    // `fetch` reports a network error as a TypeError. An error status is an
    // ApiError and an unreadable body a SyntaxError: both are answers.
    if (err instanceof TypeError || err instanceof TimedOut) {
      throw new NoAnswer("no answer from the server", { cause: err });
    }
    throw err;
  }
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
  const timer = setTimeout(() => limit.abort(new TimedOut("timed out")), STEP_LIMIT_MS);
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
