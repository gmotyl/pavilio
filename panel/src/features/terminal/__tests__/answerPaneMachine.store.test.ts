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

import { dispatch, isAnswerHeld, subscribeAnswerWaiting } from "../answerWaiting";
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
  ["watchSessionActivity", () => dispatch(SESSION, { type: "watch" })],
  ["beginWaiting", () => dispatch(SESSION, { type: "beginWaiting", sentOn: "u1" })],
  ["noteAgentStarting", () => dispatch(SESSION, { type: "agentStarting" })],
  ["showWave", () => dispatch(SESSION, { type: "showWave" })],
  ["holdAnswer", () => dispatch(SESSION, { type: "hold" })],
  ["noteNewestAnswer", () => dispatch(SESSION, { type: "newestAnswer", id: "a1" })],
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
  ["noteSpeaking(true)", () => dispatch(SESSION, { type: "speaking", speaking: true })],
  ["noteSpeaking(false)", () => dispatch(SESSION, { type: "speaking", speaking: false })],
  ["noteUtterance", () => dispatch(SESSION, { type: "utterance", id: "u2" })],
  ["noteTransport", () => dispatch(SESSION, { type: "transport" })],
  ["releaseAnswer", () => dispatch(SESSION, { type: "release" })],
  ["forgetAnswerWaiting", () => dispatch(SESSION, { type: "forget" })],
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

  it("a run told to an unknown session opens no entry, and holds the entry opened later", () => {
    // The host tells a run once, at its start; the cell may be opened after it.
    dispatch(SESSION, { type: "speaking", speaking: true });
    expect(subscribed).toEqual([]);
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(false);
    dispatch(SESSION, { type: "speaking", speaking: false });
    expect(handedOver()).toBe(true);
  });

  it("a run that ended before the entry was opened holds nothing", () => {
    dispatch(SESSION, { type: "speaking", speaking: true });
    dispatch(SESSION, { type: "speaking", speaking: false });
    dispatch(SESSION, { type: "beginWaiting", sentOn: "u1" });
    expect(handedOver()).toBe(true);
  });
});

describe("answerPaneMachine.store: unconditional notifications", () => {
  it("watchSessionActivity notifies subscribers on every call", () => {
    const listener = countNotifications();
    dispatch(SESSION, { type: "watch" });
    dispatch(SESSION, { type: "watch" });
    dispatch(SESSION, { type: "watch" });
    expect(listener.count()).toBe(3);
    listener.stop();
  });

  it("forget notifies subscribers even when the snapshot was already settled", () => {
    dispatch(SESSION, { type: "watch" });
    const listener = countNotifications();
    dispatch(SESSION, { type: "forget" });
    expect(listener.count()).toBe(1);
    listener.stop();
  });

  it("forget drops the entry: the next entry-creating call subscribes afresh", () => {
    dispatch(SESSION, { type: "hold" });
    dispatch(SESSION, { type: "forget" });
    expect(isAnswerHeld(SESSION)).toBe(false);
    dispatch(SESSION, { type: "hold" });
    expect(subscribed).toEqual([SESSION, SESSION]);
  });
});

describe("answerPaneMachine.store: timer handles", () => {
  it("a fired window lets go of its handle: a later cancel clears nothing", () => {
    dispatch(SESSION, { type: "watch" });
    const started = vi.spyOn(globalThis, "setTimeout");
    activity("busy");
    expect(started).toHaveBeenCalledTimes(1);
    const handle = started.mock.results[0]?.value as unknown;
    started.mockRestore();

    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);

    // The send emits `cancelDebounce`; the window it names already fired.
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    dispatch(SESSION, { type: "beginWaiting", sentOn: "u1" });
    expect(cleared.mock.calls.map(([h]) => h as unknown)).not.toContain(handle);
    cleared.mockRestore();
  });

  it("a second window opens and fires after the first one fired", () => {
    dispatch(SESSION, { type: "watch" });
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
