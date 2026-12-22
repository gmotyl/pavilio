import { notificationText } from "../../../src/features/notifications/notificationText";
import type { PhoneBoxSettings } from "../../../src/preferences/phonebox.preferences";
import { trackSettledActivity, type SettledTransition } from "../settledActivity";
import type { ActivityEvent } from "../terminalActivity";
import { buildFeed, type FeedSession } from "./feed";
import { PhoneBoxError, type PhoneBoxErrorCode } from "./phoneboxClient";

const FEED_PATH = "/api/push/pavilio";
const NOTIFY_PATH = "/api/notify";
/** At most one feed in this time. */
const FEED_INTERVAL_MS = 1_000;
const HEARTBEAT_MS = 60_000;
const ERROR_LOG_INTERVAL_MS = 60_000;

export interface PhoneBoxBridgeDeps {
  getSnapshot(): ActivityEvent[];
  subscribe(fn: (ev: ActivityEvent) => void): () => void;
  listSessions(): FeedSession[];
  /** A session was opened, renamed, retitled, moved or closed. */
  onSessionsChanged(fn: () => void): () => void;
  /** Put project names into the sidebar's order. */
  orderProjects(names: string[]): string[];
  /** The raw markdown of the session's latest answer. */
  latestAnswer(sessionId: string): string | undefined;
  getSettings(): PhoneBoxSettings;
  /** An error's message must be safe to log and to show. */
  send(host: string, path: string, body: unknown): Promise<void>;
  log(msg: string): void;
}

export interface PhoneBoxStatus {
  lastSuccessAt: number | null;
  /** Null once something was sent after it, or the bridge was switched off. `internal` is a failure on this side. */
  lastError: { code: PhoneBoxErrorCode | "internal"; message: string } | null;
}

export interface PhoneBoxBridge {
  settingsChanged(): void;
  /**
   * Send the current feed and a test banner, also while off. Rejects with the send error, or when
   * the settings changed between the two.
   */
  test(): Promise<void>;
  status(): PhoneBoxStatus;
  stop(): void;
}

export function startPhoneBoxBridge(deps: PhoneBoxBridgeDeps): PhoneBoxBridge {
  let settings = deps.getSettings();
  let settingsVersion = 0; // also counts a new key or certificate, which `settings` does not hold
  let stopped = false;
  let lastSuccessAt: number | null = null;
  let lastError: PhoneBoxStatus["lastError"] = null;
  const loggedAt = new Map<string, number>();

  /** Attention that began before the bridge was switched on: session id → when. */
  let waitingAtSwitchOn = new Map<string, number>();

  let due = false; // the state may differ from what PhoneBox has
  let lastFeed: string | null = null; // what PhoneBox has, without `sentAt`; null sends in any case
  let sending = false;
  let pause: NodeJS.Timeout | null = null; // no feed before it ends
  let heartbeat: NodeJS.Timeout | null = null;
  // Wait for the next feed, and get the settings version it was sent with.
  let tests: { resolve(version: number): void; reject(err: unknown): void }[] = [];

  /** `version` is the settings version that the failed work began with. */
  const fail = (what: string, err: unknown, version = settingsVersion) => {
    const message = err instanceof Error ? err.message : String(err);
    if (version === settingsVersion) {
      lastError = { code: err instanceof PhoneBoxError ? err.code : "internal", message };
    }
    const line = `${what} failed: ${message}`;
    const now = Date.now();
    for (const [old, at] of loggedAt) {
      if (now - at >= ERROR_LOG_INTERVAL_MS) loggedAt.delete(old);
    }
    if (loggedAt.has(line)) return;
    loggedAt.set(line, now);
    deps.log(line);
  };

  /**
   * Rejects after logging, so background callers can ignore it. The status says how the current
   * settings work, so a send that began before they changed does not touch it.
   */
  const send = async (path: string, body: unknown): Promise<void> => {
    const version = settingsVersion;
    try {
      await deps.send(settings.host, path, body);
      if (version !== settingsVersion) return;
      lastSuccessAt = Date.now();
      lastError = null;
    } catch (err) {
      fail("sending", err, version);
      throw err;
    }
  };

  const startPause = (ms: number) => {
    pause = setTimeout(() => {
      pause = null;
      sendFeed();
    }, ms);
  };

  const startHeartbeat = () => {
    if (heartbeat) clearTimeout(heartbeat);
    heartbeat = setTimeout(() => {
      startHeartbeat(); // goes on even if this one sends nothing
      due = true;
      lastFeed = null;
      sendFeed();
    }, HEARTBEAT_MS);
  };

  /** Runs when a feed is asked for, when the pause ends and when a send ends; the last one sends. */
  const sendFeed = () => {
    if (!due || pause || sending) return;
    due = false;
    const waiting = tests;
    tests = [];
    const version = settingsVersion;
    let feed;
    try {
      feed = buildFeed({
        sessions: deps.listSessions(),
        settled: activity.snapshot(),
        order: deps.orderProjects,
        sentAt: Date.now(),
      });
    } catch (err) {
      fail("reading the sessions", err);
      // A test asks about PhoneBox, and its banner can still answer that.
      for (const test of waiting) test.resolve(version);
      return;
    }
    const content = JSON.stringify({ ...feed, sentAt: 0 });
    if (content === lastFeed) return;
    lastFeed = content;
    sending = true;
    startPause(FEED_INTERVAL_MS);
    if (settings.enabled) startHeartbeat();
    send(FEED_PATH, feed)
      .then(
        () => waiting.forEach((test) => test.resolve(version)),
        (err: unknown) => {
          lastFeed = null;
          waiting.forEach((test) => test.reject(err));
        },
      )
      .finally(() => {
        sending = false;
        sendFeed();
      });
  };

  const requestFeed = (force = false) => {
    due = true;
    if (force) lastFeed = null;
    // Not at once: several changes in one tick become one feed.
    if (!pause && !sending) startPause(0);
  };

  const sendBanner = ({ sessionId }: SettledTransition) => {
    const session = deps.listSessions().find((s) => s.id === sessionId);
    if (!session) return;
    let latestUtterance: string | undefined;
    try {
      latestUtterance = deps.latestAnswer(sessionId);
    } catch (err) {
      fail("reading an answer", err);
    }
    const { title, body } = notificationText({ session, latestUtterance });
    send(NOTIFY_PATH, { title, text: body, level: "ok" }).catch(() => {});
  };

  const activity = trackSettledActivity({
    getSnapshot: deps.getSnapshot,
    subscribe: deps.subscribe,
    onChange(t) {
      if (!settings.enabled) return;
      requestFeed();
      if (t.state !== "attention" || t.initial || waitingAtSwitchOn.get(t.sessionId) === t.since) return;
      // The tracker calls this from a timer, where an error would end the panel.
      try {
        sendBanner(t);
      } catch (err) {
        fail("reading the sessions", err);
      }
    },
  });
  const unsubscribe = deps.onSessionsChanged(() => {
    if (settings.enabled) requestFeed();
  });

  const switchedOn = () => {
    startHeartbeat();
    requestFeed(true);
  };
  if (settings.enabled) switchedOn();

  return {
    settingsChanged() {
      if (stopped) return;
      const wasEnabled = settings.enabled;
      settings = deps.getSettings();
      settingsVersion++;
      if (!settings.enabled) {
        // Only when switched off just now: a test while off reports here too, and a new
        // certificate does not answer its error about the key.
        if (wasEnabled) lastError = null;
        if (heartbeat) clearTimeout(heartbeat);
        due = tests.length > 0;
        return;
      }
      if (!wasEnabled) {
        waitingAtSwitchOn = new Map(
          deps.getSnapshot().flatMap((ev) => (ev.state === "attention" ? [[ev.sessionId, ev.attentionSinceAt ?? ev.at]] : [])),
        );
      }
      switchedOn();
    },
    async test() {
      const assertRunning = () => {
        if (stopped) throw new Error("The PhoneBox bridge has stopped");
      };
      assertRunning();
      const version = await new Promise<number>((resolve, reject) => {
        tests.push({ resolve, reject });
        requestFeed(true);
      });
      assertRunning();
      // The banner would go to a PhoneBox that did not get this feed.
      if (version !== settingsVersion) throw new Error("The settings changed during the test. Try again.");
      await send(NOTIFY_PATH, { title: "Pavilio", text: "Test notification", level: "ok" });
    },
    status: () => ({ lastSuccessAt, lastError }),
    stop() {
      if (stopped) return;
      stopped = true;
      activity.stop();
      unsubscribe();
      if (pause) clearTimeout(pause);
      if (heartbeat) clearTimeout(heartbeat);
      due = false;
      for (const test of tests) test.reject(new Error("The PhoneBox bridge has stopped"));
      tests = [];
    },
  };
}
