/// <reference path="./web-push.d.ts" />
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys } from "web-push";
import { z } from "zod";
import { pushSubscriptionBody, type PushSubscriptionBody } from "../../../shared/api/push.js";
import { getCurrentGeneration, getPairingId, stateDir } from "../mobile-auth.js";

/**
 * Push state: the VAPID key pair and the push subscriptions, in `push-state-<port>.json` beside the
 * mobile auth state. One file per panel: panels share the directory, but a device subscribes at one
 * panel's address, and only that panel may send to it. It also leaves each file one writer. Each
 * subscription carries the pairing id and generation it was stored under and is dropped once either
 * has changed, so revoking a pairing also revokes its push.
 *
 * Read from disk on every call: calls are rare, and a deleted file then takes effect at once. A
 * failed read or write throws; only a file with unusable content is replaced.
 * Log lines never carry an endpoint or a key.
 */

const MAX_SUBSCRIPTIONS = 20;

const storedSubscription = pushSubscriptionBody.extend({
  pairing: z.string(),
  generation: z.number().int(),
});
type StoredSubscription = z.infer<typeof storedSubscription>;

const stateSchema = z.object({
  // Unpadded base64url of a 65-byte P-256 point and a 32-byte scalar.
  vapid: z
    .object({
      publicKey: z.string().regex(/^[\w-]{87}$/),
      privateKey: z.string().regex(/^[\w-]{43}$/),
    })
    .optional(),
  subscriptions: z.array(z.unknown()),
});

interface PushState {
  vapid?: { publicKey: string; privateKey: string };
  subscriptions: StoredSubscription[]; // oldest first
}

let port: number | null | undefined;
/** The whole state of a panel that keeps no file. */
let unsaved: PushState = { subscriptions: [] };

/**
 * Called by `startPanel` with the port it bound, before any request is handled. `null` is for a
 * panel configured with port 0: it gets another port every run, so no later run could find its
 * file, and the state is kept in memory instead.
 */
export function setPushStatePort(bound: number | null): void {
  port = bound;
}

/** Null when the state is kept in memory. */
function stateFile(): string | null {
  // No default: it could be another panel's file.
  if (port === undefined) throw new Error("push state: the panel's port is not set yet");
  return port === null ? null : join(stateDir(), `push-state-${port}.json`);
}

function readState(): PushState {
  const file = stateFile();
  if (file === null) return unsaved;
  try {
    // The mode given at creation does not cover a file restored or edited by hand.
    if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
  } catch {
    // Best effort: the read below decides whether the file is usable.
  }

  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { subscriptions: [] };
    throw err; // the content may be fine, so it must not be replaced
  }

  let parsed: z.infer<typeof stateSchema>;
  try {
    parsed = stateSchema.parse(JSON.parse(content));
  } catch {
    // The error itself stays out of the log: a JSON syntax error quotes the file, keys included.
    console.warn(`[push] state file at ${file} is corrupt, starting fresh`);
    const fresh: PushState = { subscriptions: [] };
    writeState(fresh);
    return fresh;
  }

  const subscriptions = parsed.subscriptions.flatMap((entry) => {
    const result = storedSubscription.safeParse(entry);
    return result.success ? [result.data] : [];
  });
  const state: PushState = { vapid: parsed.vapid, subscriptions };
  const malformed = parsed.subscriptions.length - subscriptions.length;
  if (malformed > 0) {
    console.warn(`[push] dropped ${malformed} malformed subscription(s) from ${file}`);
    writeState(state);
  }
  return state;
}

function writeState(state: PushState): void {
  const file = stateFile();
  if (file === null) {
    unsaved = state;
    return;
  }
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  // A leftover tmp would keep its old mode; start from a fresh file.
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

/** The panel's VAPID key pair, generated and saved on the first call. */
export function vapidKeys(): { publicKey: string; privateKey: string } {
  const state = readState();
  if (state.vapid) return state.vapid;
  const vapid = generateVAPIDKeys();
  writeState({ ...state, vapid });
  return vapid;
}

/** Store under the current pairing, as the newest entry, replacing the same endpoint. */
export function storeSubscription({ endpoint, keys }: PushSubscriptionBody): void {
  const state = readState();
  const others = state.subscriptions.filter((s) => s.endpoint !== endpoint);
  const stored = { endpoint, keys, pairing: getPairingId(), generation: getCurrentGeneration() };
  const subscriptions = [...others, stored].slice(-MAX_SUBSCRIPTIONS);
  writeState({ ...state, subscriptions });
}

export function removeSubscription(endpoint: string): void {
  const state = readState();
  const subscriptions = state.subscriptions.filter((s) => s.endpoint !== endpoint);
  if (subscriptions.length !== state.subscriptions.length) writeState({ ...state, subscriptions });
}

/** Subscriptions of the current pairing; the others are removed from disk. */
export function activeSubscriptions(): PushSubscriptionBody[] {
  const state = readState();
  const pairing = getPairingId();
  const generation = getCurrentGeneration();
  const subscriptions = state.subscriptions.filter((s) => s.pairing === pairing && s.generation === generation);
  if (subscriptions.length !== state.subscriptions.length) writeState({ ...state, subscriptions });
  return subscriptions.map(({ endpoint, keys }) => ({ endpoint, keys }));
}
