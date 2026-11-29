/**
 * `showWave`: the attention filter's gesture that gives a busy cell's body to
 * the wave at once. It grants the agent's own claim (`agentArmed`) early, so the
 * deferral behind a reading voice and every way out of a busy spell apply
 * unchanged; it never touches the send, its mark, or `answered`.
 */
import { describe, expect, it, vi } from "vitest";

// The activity channel dials a WebSocket at import time; a socket that never
// closes keeps its reconnect timer out of the timer table.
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

import {
  beginWaiting,
  holdAnswer,
  isAnswerHeld,
  noteNewestAnswer,
  noteSpeaking,
  noteTransport,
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

function countNotifications(): { count: () => number; stop: () => void } {
  let n = 0;
  const stop = subscribeAnswerWaiting(() => {
    n += 1;
  });
  return { count: () => n, stop };
}

describe("answerWaiting.showWave", () => {
  it("showWave hands a busy body to the wave without waiting for the debounce", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    expect(handedOver()).toBe(false);

    showWave(SESSION);
    expect(session()).toEqual({ waiting: true, pending: false });

    // The gesture spent the window: nothing is left to fire a second handover.
    const listener = countNotifications();
    vi.advanceTimersByTime(DEBOUNCE);
    expect(listener.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(session()).toEqual({ waiting: true, pending: false });
    listener.stop();
  });

  it("showWave cancels the pending debounce so a voice starting later keeps the wave", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    showWave(SESSION);
    noteSpeaking(SESSION, true);

    // A surviving window would re-arm the deferral against this voice.
    vi.advanceTimersByTime(DEBOUNCE);
    expect(session()).toEqual({ waiting: true, pending: false });
  });

  it("showWave ignores idle and attention sessions", () => {
    watchSessionActivity(SESSION);
    const before = session();
    const listener = countNotifications();
    showWave(SESSION);
    expect(session()).toBe(before);
    expect(listener.count()).toBe(0);
    listener.stop();

    activity("busy");
    activity("attention");
    const onAttention = session();
    const attentionListener = countNotifications();
    showWave(SESSION);
    expect(session()).toBe(onAttention);
    expect(attentionListener.count()).toBe(0);
    attentionListener.stop();
  });

  it("showWave covers an answer that arrived during the current spell", () => {
    watchSessionActivity(SESSION);
    noteNewestAnswer(SESSION, null);
    activity("busy");
    noteNewestAnswer(SESSION, "u-1");
    expect(handedOver()).toBe(false);

    showWave(SESSION);

    expect(handedOver()).toBe(true);
  });

  it("showWave leaves the pending mark as it was", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    beginWaiting(SESSION, "u-0");
    noteTransport(SESSION);
    expect(session()).toEqual({ waiting: false, pending: true });

    showWave(SESSION);
    expect(session()).toEqual({ waiting: true, pending: true });

    // No send outstanding: the wave carries no mark.
    const other = "cell-b";
    watchSessionActivity(other);
    activity("busy", other);
    showWave(other);
    expect(session(other)).toEqual({ waiting: true, pending: false });
  });

  it("showWave defers behind a reading voice and hands over on noteSpeaking false", () => {
    watchSessionActivity(SESSION);
    noteSpeaking(SESSION, true);
    activity("busy");

    showWave(SESSION);
    expect(handedOver()).toBe(false);

    noteSpeaking(SESSION, false);
    expect(handedOver()).toBe(true);
  });

  it("a deferred showWave is dropped when the agent stops first", () => {
    watchSessionActivity(SESSION);
    noteSpeaking(SESSION, true);
    activity("busy");
    showWave(SESSION);
    activity("idle");
    noteSpeaking(SESSION, false);
    expect(handedOver()).toBe(false);

    const other = "cell-b";
    watchSessionActivity(other);
    noteNewestAnswer(other, "u-0");
    noteSpeaking(other, true);
    activity("busy", other);
    showWave(other);
    noteNewestAnswer(other, "u-1");
    noteSpeaking(other, false);
    expect(handedOver(other)).toBe(false);
  });

  it("showWave releases a standing hold", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    holdAnswer(SESSION);
    expect(isAnswerHeld(SESSION)).toBe(true);

    showWave(SESSION);

    expect(isAnswerHeld(SESSION)).toBe(false);
    expect(handedOver()).toBe(true);
  });

  it("a showWave wave ends on idle, the quiet window or a new answer", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    showWave(SESSION);
    activity("idle");
    expect(handedOver()).toBe(false);

    const quiet = "cell-b";
    watchSessionActivity(quiet);
    activity("busy", quiet);
    showWave(quiet);
    activity("attention", quiet);
    expect(handedOver(quiet)).toBe(true);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver(quiet)).toBe(false);

    const arrival = "cell-c";
    watchSessionActivity(arrival);
    noteNewestAnswer(arrival, "u-0");
    activity("busy", arrival);
    showWave(arrival);
    noteNewestAnswer(arrival, "u-1");
    expect(handedOver(arrival)).toBe(false);
  });

  it("a repeated showWave notifies nobody", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    showWave(SESSION);

    const listener = countNotifications();
    showWave(SESSION);
    expect(listener.count()).toBe(0);
    listener.stop();

    // Deferred, handed over when the voice stopped, then the voice reads again.
    const reread = "cell-b";
    watchSessionActivity(reread);
    noteSpeaking(reread, true);
    activity("busy", reread);
    showWave(reread);
    noteSpeaking(reread, false);
    noteSpeaking(reread, true);
    expect(handedOver(reread)).toBe(true);

    const rereadListener = countNotifications();
    showWave(reread);
    expect(rereadListener.count()).toBe(0);
    expect(handedOver(reread)).toBe(true);
    rereadListener.stop();
  });

  it("showWave keeps a debounce-armed wave when the voice started after it", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);
    noteSpeaking(SESSION, true);

    const listener = countNotifications();
    showWave(SESSION);
    expect(listener.count()).toBe(0);
    expect(handedOver()).toBe(true);
    listener.stop();
  });

  it("showWave on a held cell with a reading voice keeps the answer", () => {
    watchSessionActivity(SESSION);
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    noteSpeaking(SESSION, true);
    holdAnswer(SESSION);
    expect(handedOver()).toBe(false);

    showWave(SESSION);
    expect(isAnswerHeld(SESSION)).toBe(false);
    expect(handedOver()).toBe(false);

    noteSpeaking(SESSION, false);
    expect(handedOver()).toBe(true);
  });
});
