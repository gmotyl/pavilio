/**
 * The seams of the thin store around the answer-pane machine: the few things
 * `answerWaiting.ts` does besides one-line dispatch, which no transition test
 * can see because the pure machine never sees them.
 *
 * - which exports open an entry for an unknown session and which leave it
 *   alone — including the transport presses, where going back opens one only
 *   with an older answer to step to;
 * - the two unconditional notifications (`watchSessionActivity`, `forget`);
 * - a fired timer letting go of its handle.
 *
 * An entry is observed through the activity subscription it opens: the
 * channel's `subscribeActivity` is wrapped to record every session it is
 * called for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// The activity channel dials a WebSocket at import time; a socket that never
// opens or closes keeps the fake-timer table to this module's own timers.
vi.hoisted(() => {
  class QuietSocket {
    static OPEN = 1;
    readyState = 0;
    onopen: unknown = null;
    onmessage: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;
});

const { subscribed } = vi.hoisted(() => ({ subscribed: [] as string[] }));

vi.mock("../useTerminalActivityChannel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../useTerminalActivityChannel")>();
  return {
    ...actual,
    subscribeActivity: (
      sessionId: string,
      listener: (state: import("../useTerminalActivityChannel").ActivityState) => void,
    ) => {
      subscribed.push(sessionId);
      return actual.subscribeActivity(sessionId, listener);
    },
  };
});

import {
  beginWaiting,
  dispatch,
  forgetAnswerWaiting,
  holdAnswer,
  isAnswerHeld,
  noteAgentStarting,
  noteNewestAnswer,
  noteSpeaking,
  noteTransport,
  noteUtterance,
  releaseAnswer,
  showWave,
  subscribeAnswerWaiting,
  watchSessionActivity,
} from "../answerWaiting";
import {
  DEBOUNCE,
  SESSION,
  activity,
  handedOver,
  session,
  useWaitingClock,
} from "./answerWaiting.harness";

useWaitingClock();

beforeEach(() => {
  subscribed.length = 0;
});

function countNotifications(): { count: () => number; stop: () => void } {
  let n = 0;
  const stop = subscribeAnswerWaiting(() => {
    n += 1;
  });
  return { count: () => n, stop };
}

const CREATING: ReadonlyArray<readonly [string, () => void]> = [
  ["watchSessionActivity", () => watchSessionActivity(SESSION)],
  ["beginWaiting", () => beginWaiting(SESSION, "u1")],
  ["noteAgentStarting", () => noteAgentStarting(SESSION)],
  ["showWave", () => showWave(SESSION)],
  ["holdAnswer", () => holdAnswer(SESSION)],
  ["noteNewestAnswer", () => noteNewestAnswer(SESSION, "a1")],
  [
    "transportBack with an older answer",
    () =>
      dispatch(SESSION, {
        type: "transportBack",
        hasAnswerUnderCursor: true,
        hasOlderAnswer: true,
      }),
  ],
];

const NON_CREATING: ReadonlyArray<readonly [string, () => void]> = [
  ["noteSpeaking(true)", () => noteSpeaking(SESSION, true)],
  ["noteSpeaking(false)", () => noteSpeaking(SESSION, false)],
  ["noteUtterance", () => noteUtterance(SESSION, "u2")],
  ["noteTransport", () => noteTransport(SESSION)],
  ["releaseAnswer", () => releaseAnswer(SESSION)],
  ["forgetAnswerWaiting", () => forgetAnswerWaiting(SESSION)],
  ...[true, false].map(
    (hasAnswerUnderCursor) =>
      [
        `transportBack without an older answer (answer under cursor: ${hasAnswerUnderCursor})`,
        () =>
          dispatch(SESSION, { type: "transportBack", hasAnswerUnderCursor, hasOlderAnswer: false }),
      ] as const,
  ),
  ...[true, false].flatMap((atNewest) =>
    [true, false].map(
      (pendingEmpty) =>
        [
          `transportForward (at newest: ${atNewest}, pending empty: ${pendingEmpty})`,
          () => dispatch(SESSION, { type: "transportForward", atNewest, pendingEmpty }),
        ] as const,
    ),
  ),
];

describe("answerPaneMachine.store: entry creation", () => {
  it.each(CREATING)("%s opens an entry for an unknown session", (_name, call) => {
    call();
    expect(subscribed).toEqual([SESSION]);
  });

  it.each(NON_CREATING)("%s on an unknown session is a no-op", (_name, call) => {
    const listener = countNotifications();
    call();
    expect(subscribed).toEqual([]);
    expect(listener.count()).toBe(0);
    listener.stop();
  });

  it("transportBack that opens an entry takes the hold and answers moved", () => {
    const outcome = dispatch(SESSION, {
      type: "transportBack",
      hasAnswerUnderCursor: true,
      hasOlderAnswer: true,
    });
    expect(outcome).toEqual({ step: "moved" });
    expect(isAnswerHeld(SESSION)).toBe(true);
  });

  it("a transport press that opens no entry answers undefined", () => {
    expect(
      dispatch(SESSION, { type: "transportBack", hasAnswerUnderCursor: true, hasOlderAnswer: false }),
    ).toBeUndefined();
    expect(
      dispatch(SESSION, { type: "transportForward", atNewest: true, pendingEmpty: true }),
    ).toBeUndefined();
  });

  it("a voice told to an unknown session does not survive into the entry opened later", () => {
    // Had `speaking` opened the entry, the claim below would be deferred.
    noteSpeaking(SESSION, true);
    watchSessionActivity(SESSION);
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);
  });
});

describe("answerPaneMachine.store: unconditional notifications", () => {
  it("watchSessionActivity notifies subscribers on every call", () => {
    const listener = countNotifications();
    watchSessionActivity(SESSION);
    watchSessionActivity(SESSION);
    watchSessionActivity(SESSION);
    expect(listener.count()).toBe(3);
    listener.stop();
  });

  it("forget notifies subscribers even when the snapshot was already settled", () => {
    watchSessionActivity(SESSION);
    const listener = countNotifications();
    forgetAnswerWaiting(SESSION);
    expect(listener.count()).toBe(1);
    listener.stop();
  });

  it("forget drops the entry: the next entry-creating call subscribes afresh", () => {
    holdAnswer(SESSION);
    forgetAnswerWaiting(SESSION);
    expect(isAnswerHeld(SESSION)).toBe(false);
    holdAnswer(SESSION);
    expect(subscribed).toEqual([SESSION, SESSION]);
  });
});

describe("answerPaneMachine.store: timer handles", () => {
  it("a fired window lets go of its handle: a later cancel clears nothing", () => {
    watchSessionActivity(SESSION);
    const started = vi.spyOn(globalThis, "setTimeout");
    activity("busy");
    expect(started).toHaveBeenCalledTimes(1);
    const handle = started.mock.results[0]?.value as unknown;
    started.mockRestore();

    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);

    // The send emits `cancelDebounce`; the window it names already fired.
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    beginWaiting(SESSION, "u1");
    expect(cleared.mock.calls.map(([h]) => h as unknown)).not.toContain(handle);
    cleared.mockRestore();
  });

  it("a second window opens and fires after the first one fired", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);

    // The quiet window: attention opens it, its elapse ends the spell.
    activity("attention");
    expect(handedOver()).toBe(true);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(session()).toEqual({ waiting: false, pending: false });

    // And a fresh debounce after both fired.
    activity("busy");
    expect(handedOver()).toBe(false);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
