import { trackSettledActivity } from "../settledActivity";
import type { ActivityEvent, ActivityState } from "../terminalActivity";
import { encodeReport, type ActivityLedSettings } from "./report";

export { ACTIVITY_LED_DEFAULTS, encodeReport, normaliseSettings } from "./report";
export type { ActivityLedSettings } from "./report";

export const HEARTBEAT_MS = 60_000;
const ERROR_LOG_INTERVAL_MS = 60_000;

export interface ActivityLedDeps {
  getSnapshot(): { sessionId: string; state: "idle" | "busy" | "attention" }[];
  subscribe(fn: (ev: { sessionId: string; state: string }) => void): () => void;
  getSettings(): ActivityLedSettings;
  machineId: string;
  send(buf: Buffer, host: string, port: number): Promise<void>;
  log(msg: string): void;
}

export interface ActivityLed {
  settingsChanged(): void;
  /** Resolves once the send completes; rejects with the send error. */
  test(): Promise<void>;
  stop(): void;
}

export function startActivityLed(deps: ActivityLedDeps): ActivityLed {
  const lastErrorLogAt = new Map<string, number>();
  let settings = deps.getSettings();
  let lastBuf: Buffer | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let started = false;
  let stopped = false;

  const counts = () => {
    let attention = 0;
    let busy = 0;
    for (const { state } of activity.snapshot()) {
      if (state === "attention") attention++;
      else if (state === "busy") busy++;
    }
    return { attention, busy };
  };

  const logError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    const now = Date.now();
    const last = lastErrorLogAt.get(msg);
    if (last !== undefined && now - last < ERROR_LOG_INTERVAL_MS) return;
    lastErrorLogAt.set(msg, now);
    deps.log(`activity-led: send failed: ${msg}`);
  };

  // Logged send; rejects so test() can report it. Background callers use transmit.
  const sendLogged = async (buf: Buffer, s: ActivityLedSettings): Promise<void> => {
    try {
      await deps.send(buf, s.host, s.port);
    } catch (err) {
      logError(err);
      throw err;
    }
  };

  const transmit = (buf: Buffer, s: ActivityLedSettings) => {
    sendLogged(buf, s).catch(() => {});
  };

  const clearHeartbeat = () => {
    if (heartbeat) clearTimeout(heartbeat);
    heartbeat = null;
  };

  // Every send restarts the heartbeat so the board sees a report at least once a minute.
  const sendReport = (buf: Buffer) => {
    lastBuf = buf;
    transmit(buf, settings);
    clearHeartbeat();
    heartbeat = setTimeout(() => {
      if (stopped || !settings.enabled || !lastBuf) return;
      update(true);
    }, HEARTBEAT_MS);
  };

  // Sends only when the encoded report differs, unless forced (start, settings change).
  const update = (force = false) => {
    if (stopped || !settings.enabled) return;
    const buf = encodeReport(settings, counts(), deps.machineId);
    if (!force && lastBuf?.equals(buf)) return;
    sendReport(buf);
  };

  // The board shows no times, so an event without one gets the current time.
  const toEvent = (ev: { sessionId: string; state: string }): ActivityEvent => ({
    at: Date.now(),
    ...ev,
    state: ev.state as ActivityState,
  });

  const activity = trackSettledActivity({
    getSnapshot: () => deps.getSnapshot().map(toEvent),
    // Every event updates, settled or not: another session may have vanished before it.
    subscribe: (fn) =>
      deps.subscribe((ev) => {
        fn(toEvent(ev));
        update();
      }),
    onChange: () => {
      if (started) update();
    },
  });
  started = true;
  update(true);

  return {
    settingsChanged() {
      if (stopped) return;
      const wasEnabled = settings.enabled;
      settings = deps.getSettings();
      if (wasEnabled && !settings.enabled) {
        // Blank the board at once instead of waiting for its 120 s expiry.
        clearHeartbeat();
        lastBuf = null;
        transmit(encodeReport(settings, { attention: 0, busy: 0 }, deps.machineId), settings);
        return;
      }
      update(true);
    },
    async test() {
      if (stopped) return;
      const s = deps.getSettings();
      await sendLogged(encodeReport(s, { attention: 1, busy: 1 }, deps.machineId), s);
    },
    stop() {
      stopped = true;
      activity.stop();
      clearHeartbeat();
    },
  };
}
