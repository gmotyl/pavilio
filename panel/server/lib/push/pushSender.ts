/// <reference path="./web-push.d.ts" />
import { createHash } from "node:crypto";
import https, { Agent } from "node:https";
import { WebPushError, sendNotification } from "web-push";
import type { PushPayload } from "../../../shared/api/push.js";
import { activeSubscriptions, removeSubscription, vapidKeys } from "./pushState.js";

/** Contact for the push service: the public repository, not a personal address. */
const VAPID_SUBJECT = "https://github.com/gmotyl/pavilio";
const TTL_SECONDS = 3600;
const IDLE_TIMEOUT_MS = 10_000;
/**
 * A limit on the whole send. The library's timeout restarts with every byte, and its promise
 * never settles when the connection breaks off in the middle of an answer.
 */
const DEADLINE_MS = 15_000;
const LOG_INTERVAL_MS = 60_000;

class DeadlineError extends Error {}

/**
 * What went wrong, in words that cannot name the device. Error messages are not used: one may
 * quote the endpoint or a key, as a WebPushError does in its fields.
 */
function describeFailure(err: unknown): string {
  if (err instanceof WebPushError) return `the push service answered ${err.statusCode}`;
  if (err instanceof DeadlineError) return "timed out";
  if (err instanceof Error) {
    if (err.message === "Socket timeout") return "timed out"; // the library's idle timeout
    const { code } = err as NodeJS.ErrnoException;
    if (typeof code === "string" && /^E[A-Z0-9_]{1,60}$/.test(code)) return code;
  }
  return "unexpected error";
}

const lastLogged = new Map<string, number>();

function logFailure(action: string, err: unknown): void {
  const message = `[push] ${action} failed: ${describeFailure(err)}`;
  const now = Date.now();
  // Only the last minute matters, which also keeps the map small.
  for (const [key, at] of lastLogged) if (now - at >= LOG_INTERVAL_MS) lastLogged.delete(key);
  if (lastLogged.has(message)) return;
  lastLogged.set(message, now);
  console.warn(message);
}

/**
 * The agent of one send. It replaces Node's global agent, so it takes over the proxy Node was told
 * to use (NODE_USE_ENV_PROXY=1 or --use-env-proxy): undefined without that setting or on an older
 * Node. An agent does not list a connection whose proxy tunnel is not up yet, so its own
 * `destroy()` would leave that one open.
 */
class SendAgent extends Agent {
  private connection: ReturnType<Agent["createConnection"]>;

  constructor() {
    super({ proxyEnv: https.globalAgent.options.proxyEnv });
  }

  override createConnection(...args: Parameters<Agent["createConnection"]>) {
    this.connection = super.createConnection(...args);
    return this.connection;
  }

  override destroy() {
    super.destroy();
    this.connection?.destroy();
  }
}

/** One send on a connection of its own, which is closed when the send ends or the time is up. */
async function withDeadline(send: (agent: Agent) => Promise<unknown>): Promise<void> {
  const agent = new SendAgent();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError()), DEADLINE_MS);
  });
  try {
    await Promise.race([send(agent), deadline]);
  } finally {
    clearTimeout(timer);
    // The library cannot cancel a request; without its socket it fails, and nobody waits for it.
    agent.destroy();
  }
}

/** The push service keeps only the newest undelivered message per topic. Hashed to fit its limits. */
function topicFor(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("base64url").slice(0, 32);
}

/** Whether any device is subscribed. Never throws: an unreadable state is logged and counts as none. */
export function hasSubscribers(): boolean {
  try {
    return activeSubscriptions().length > 0;
  } catch (err) {
    logFailure("reading the push state", err);
    return false;
  }
}

/**
 * Send to every subscribed device, once. Never rejects: a failure is logged, and a subscription
 * the push service reports gone is removed.
 */
export async function sendPush(payload: PushPayload): Promise<void> {
  let subscriptions: ReturnType<typeof activeSubscriptions>;
  let vapid: ReturnType<typeof vapidKeys>;
  try {
    subscriptions = activeSubscriptions();
    if (subscriptions.length === 0) return;
    vapid = vapidKeys();
  } catch (err) {
    logFailure("reading the push state", err);
    return;
  }

  const body = JSON.stringify(payload);
  const options = {
    vapidDetails: { subject: VAPID_SUBJECT, ...vapid },
    urgency: "high" as const,
    TTL: TTL_SECONDS,
    topic: topicFor(payload.data.sessionId),
    timeout: IDLE_TIMEOUT_MS,
  };

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        await withDeadline((agent) => sendNotification(subscription, body, { ...options, agent }));
      } catch (err) {
        if (!(err instanceof WebPushError && (err.statusCode === 404 || err.statusCode === 410))) {
          logFailure("send", err);
          return;
        }
        try {
          // By endpoint, even if its keys were replaced meanwhile: "gone" is about the endpoint.
          removeSubscription(subscription.endpoint);
        } catch (removeErr) {
          logFailure("removing a subscription", removeErr);
        }
      }
    }),
  );
}
