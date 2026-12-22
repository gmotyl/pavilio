// Flush pending preference writes before the process goes away.
//
// The preference store debounces its writes by a quarter second, so a toggle
// flipped immediately before Ctrl-C would otherwise never reach disk. The
// default action for every signal below is to terminate, and installing a
// handler replaces it — so each handler ends by exiting with the conventional
// 128 + signal number, the code a shell reports for a signalled process.

import { stopPanelActivityLed } from "./activityLed/instance.js";
import { flushPreferences } from "./preferences-store.js";
// terminal-manager does not import this module, so there is no import cycle.
import { closeAllSessions, SHUTDOWN_SCHEDULE } from "./terminal-manager.js";

/** Signal → its number, for the conventional 128 + n exit code. */
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 } as const;

let installed = false;
let crashLogInstalled = false;

const stops = new Set<() => void>();

/**
 * Have `stop` called when shutdown begins. For services whose imports would make this module slow
 * to load if it imported them.
 */
export function stopOnShutdown(stop: () => void): void {
  stops.add(stop);
}

/** How long a dying panel waits for the preference flush before exiting anyway. */
const FLUSH_TIMEOUT_MS = 1000;

/**
 * Flush preferences and end every terminal session's process tree. Never
 * rejects: a failed kill or write must not be the reason a shutdown hangs.
 * SHUTDOWN_SCHEDULE (HUP, KILL after 500 ms, no wait after KILL) fits inside
 * FLUSH_TIMEOUT_MS, which stays the hard cap either way.
 */
async function flushAndCloseSessions(): Promise<void> {
  stopPanelActivityLed();
  for (const stop of stops) stop();
  await Promise.allSettled([flushPreferences(), closeAllSessions(SHUTDOWN_SCHEDULE)]);
}

/**
 * Log an uncaught exception or unhandled rejection with a timestamp, flush
 * preferences, and exit 1. Node already prints the stack and exits on its own;
 * what this adds is the time of death and a marker line in `.panel.log`, which
 * otherwise holds nothing to match a crash against agent transcripts or the
 * terminals' last activity. It deliberately does not keep the process alive:
 * after an uncaught exception its state is unknown.
 */
export function installCrashLog(): void {
  if (crashLogInstalled) return;
  crashLogInstalled = true;

  const die = (kind: string, err: unknown) => {
    console.error(`[panel] ${new Date().toISOString()} ${kind} — panel exiting:`, err);
    // A flush or close that hangs must not keep a broken process alive.
    setTimeout(() => process.exit(1), FLUSH_TIMEOUT_MS).unref();
    void flushAndCloseSessions().then(() => process.exit(1));
  };
  process.on("uncaughtException", (err) => die("uncaught exception", err));
  process.on("unhandledRejection", (reason) => die("unhandled rejection", reason));
}

/**
 * Register the termination handlers. Idempotent: a second call is a no-op, so
 * an entry point that is imported twice does not stack duplicate listeners.
 */
export function installPreferenceFlush(): void {
  if (installed) return;
  installed = true;

  let flushing = false;
  for (const [signal, number] of Object.entries(SIGNALS)) {
    // `on`, not `once`: tsx (which runs the panel) adds a hidden signal handler
    // that exits immediately when no other listener remains — a `once` listener
    // is already removed by then, so the async flush below would be cut off.
    process.on(signal as NodeJS.Signals, () => {
      // Staying registered swallows a repeat Ctrl-C, so it must force the exit.
      if (flushing) {
        process.exit(128 + number);
        return;
      }
      flushing = true;
      setTimeout(() => process.exit(128 + number), FLUSH_TIMEOUT_MS).unref();
      void (async () => {
        await flushAndCloseSessions();
        process.exit(128 + number);
      })();
    });
  }
}
