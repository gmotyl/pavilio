import { encodeReport, type ActivityLedSettings } from "./report";

export { ACTIVITY_LED_DEFAULTS, encodeReport, normaliseSettings } from "./report";
export type { ActivityLedSettings } from "./report";

export const HEARTBEAT_MS = 60_000;
// Matches the favicon's BUSY_FAVICON_DEBOUNCE_MS so the LED and tab agree.
export const BUSY_DEBOUNCE_MS = 2_000;
// terminalActivity turns a long busy run into attention after 1 s of output silence, so an
// agent that pauses to think flips busy → attention → busy. Counting attention only after it
// holds keeps those pauses red instead of flashing green on the board.
export const ATTENTION_DEBOUNCE_MS = 5_000;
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
  const states = new Map<string, string>();
  // What the board shows per session; lags `states` by the debounce of the state it moves to.
  const counted = new Map<string, "busy" | "attention">();
  const pendingTimers = new Map<string, NodeJS.Timeout>();
  const lastErrorLogAt = new Map<string, number>();
  let settings = deps.getSettings();
  let lastBuf: Buffer | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let stopped = false;

  const counts = () => {
    let attention = 0;
    let busy = 0;
    for (const s of counted.values()) {
      if (s === "attention") attention++;
      else busy++;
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
      reconcile();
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

  const clearPending = (id: string) => {
    const t = pendingTimers.get(id);
    if (t) clearTimeout(t);
    pendingTimers.delete(id);
  };

  // `immediate` counts attention at once: used for the start snapshot, where an answer is
  // already waiting rather than a pause that may still turn back into busy.
  const apply = (sessionId: string, state: string, immediate = false) => {
    const prev = states.get(sessionId);
    states.set(sessionId, state);
    if (state !== "busy" && state !== "attention") {
      clearPending(sessionId);
      counted.delete(sessionId);
      return;
    }
    if (counted.get(sessionId) === state) {
      // Back to what the board already shows (e.g. busy resumed within the attention window).
      clearPending(sessionId);
      return;
    }
    // Leaving attention is never debounced: green goes out the moment the session moves on.
    // Leaving busy for attention keeps the session red until attention has held.
    if (state === "busy") counted.delete(sessionId);
    if (state === "attention" && immediate) {
      clearPending(sessionId);
      counted.set(sessionId, state);
      return;
    }
    // A repeated event keeps the running timer.
    if (prev === state && pendingTimers.has(sessionId)) return;
    clearPending(sessionId);
    pendingTimers.set(
      sessionId,
      setTimeout(
        () => {
          pendingTimers.delete(sessionId);
          // The session may have vanished without an event while the timer ran.
          reconcile();
          if (states.get(sessionId) !== state) return;
          counted.set(sessionId, state);
          update();
        },
        state === "busy" ? BUSY_DEBOUNCE_MS : ATTENTION_DEBOUNCE_MS,
      ),
    );
  };

  // Sessions can vanish without an event (pty exit), so prune ids missing from the snapshot.
  const reconcile = () => {
    const live = new Set(deps.getSnapshot().map((s) => s.sessionId));
    for (const id of [...states.keys()]) {
      if (live.has(id)) continue;
      states.delete(id);
      clearPending(id);
      counted.delete(id);
    }
  };

  for (const { sessionId, state } of deps.getSnapshot()) apply(sessionId, state, true);
  const unsubscribe = deps.subscribe((ev) => {
    reconcile();
    apply(ev.sessionId, ev.state);
    update();
  });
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
      // Sessions may have exited silently while disabled.
      reconcile();
      update(true);
    },
    async test() {
      if (stopped) return;
      const s = deps.getSettings();
      await sendLogged(encodeReport(s, { attention: 1, busy: 1 }, deps.machineId), s);
    },
    stop() {
      stopped = true;
      unsubscribe();
      clearHeartbeat();
      for (const t of pendingTimers.values()) clearTimeout(t);
      pendingTimers.clear();
    },
  };
}
