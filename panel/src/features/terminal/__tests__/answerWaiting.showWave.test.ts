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

function countNotifications(): { count: () => number; stop: () => void } {
  let n = 0;
  const stop = subscribeAnswerWaiting(() => {
    n += 1;
  });
  return { count: () => n, stop };
}

describe("answerWaiting.showWave", () => {
  it("showWave hands a busy body to the wave without waiting for the debounce", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    expect(handedOver()).toBe(false);

    dispatch(SESSION, { type: "showWave" });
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
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    dispatch(SESSION, { type: "showWave" });
    dispatch(SESSION, { type: "speaking", speaking: true });

    // A surviving window would re-arm the deferral against this voice.
    vi.advanceTimersByTime(DEBOUNCE);
    expect(session()).toEqual({ waiting: true, pending: false });
  });

  it("showWave ignores idle and attention sessions", () => {
    dispatch(SESSION, { type: "watch" });
    const before = session();
    const listener = countNotifications();
    dispatch(SESSION, { type: "showWave" });
    expect(session()).toBe(before);
    expect(listener.count()).toBe(0);
    listener.stop();

    activity("busy");
    activity("attention");
    const onAttention = session();
    const attentionListener = countNotifications();
    dispatch(SESSION, { type: "showWave" });
    expect(session()).toBe(onAttention);
    expect(attentionListener.count()).toBe(0);
    attentionListener.stop();
  });

  it("showWave covers an answer that arrived during the current spell", () => {
    dispatch(SESSION, { type: "watch" });
    dispatch(SESSION, { type: "newestAnswer", id: null });
    activity("busy");
    dispatch(SESSION, { type: "newestAnswer", id: "u-1" });
    expect(handedOver()).toBe(false);

    dispatch(SESSION, { type: "showWave" });

    expect(handedOver()).toBe(true);
  });

  it("showWave leaves the pending mark as it was", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    dispatch(SESSION, { type: "beginWaiting", sentOn: "u-0" });
    dispatch(SESSION, { type: "transport" });
    expect(session()).toEqual({ waiting: false, pending: true });

    dispatch(SESSION, { type: "showWave" });
    expect(session()).toEqual({ waiting: true, pending: true });

    // No send outstanding: the wave carries no mark.
    const other = "cell-b";
    dispatch(other, { type: "watch" });
    activity("busy", other);
    dispatch(other, { type: "showWave" });
    expect(session(other)).toEqual({ waiting: true, pending: false });
  });

  it("showWave defers behind a reading voice and hands over on noteSpeaking false", () => {
    dispatch(SESSION, { type: "watch" });
    dispatch(SESSION, { type: "speaking", speaking: true });
    activity("busy");

    dispatch(SESSION, { type: "showWave" });
    expect(handedOver()).toBe(false);

    dispatch(SESSION, { type: "speaking", speaking: false });
    expect(handedOver()).toBe(true);
  });

  it("a deferred showWave is dropped when the agent stops first", () => {
    dispatch(SESSION, { type: "watch" });
    dispatch(SESSION, { type: "speaking", speaking: true });
    activity("busy");
    dispatch(SESSION, { type: "showWave" });
    activity("idle");
    dispatch(SESSION, { type: "speaking", speaking: false });
    expect(handedOver()).toBe(false);

    const other = "cell-b";
    dispatch(other, { type: "watch" });
    dispatch(other, { type: "newestAnswer", id: "u-0" });
    dispatch(other, { type: "speaking", speaking: true });
    activity("busy", other);
    dispatch(other, { type: "showWave" });
    dispatch(other, { type: "newestAnswer", id: "u-1" });
    dispatch(other, { type: "speaking", speaking: false });
    expect(handedOver(other)).toBe(false);
  });

  it("showWave releases a standing hold", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    dispatch(SESSION, { type: "hold" });
    expect(isAnswerHeld(SESSION)).toBe(true);

    dispatch(SESSION, { type: "showWave" });

    expect(isAnswerHeld(SESSION)).toBe(false);
    expect(handedOver()).toBe(true);
  });

  it("a showWave wave ends on idle, the quiet window or a new answer", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    dispatch(SESSION, { type: "showWave" });
    activity("idle");
    expect(handedOver()).toBe(false);

    const quiet = "cell-b";
    dispatch(quiet, { type: "watch" });
    activity("busy", quiet);
    dispatch(quiet, { type: "showWave" });
    activity("attention", quiet);
    expect(handedOver(quiet)).toBe(true);
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver(quiet)).toBe(false);

    const arrival = "cell-c";
    dispatch(arrival, { type: "watch" });
    dispatch(arrival, { type: "newestAnswer", id: "u-0" });
    activity("busy", arrival);
    dispatch(arrival, { type: "showWave" });
    dispatch(arrival, { type: "newestAnswer", id: "u-1" });
    expect(handedOver(arrival)).toBe(false);
  });

  it("a repeated showWave notifies nobody", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    dispatch(SESSION, { type: "showWave" });

    const listener = countNotifications();
    dispatch(SESSION, { type: "showWave" });
    expect(listener.count()).toBe(0);
    listener.stop();

    // Deferred, handed over when the voice stopped, then the voice reads again.
    const reread = "cell-b";
    dispatch(reread, { type: "watch" });
    dispatch(reread, { type: "speaking", speaking: true });
    activity("busy", reread);
    dispatch(reread, { type: "showWave" });
    dispatch(reread, { type: "speaking", speaking: false });
    dispatch(reread, { type: "speaking", speaking: true });
    expect(handedOver(reread)).toBe(true);

    const rereadListener = countNotifications();
    dispatch(reread, { type: "showWave" });
    expect(rereadListener.count()).toBe(0);
    expect(handedOver(reread)).toBe(true);
    rereadListener.stop();
  });

  it("showWave keeps a debounce-armed wave when the voice started after it", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    expect(handedOver()).toBe(true);
    dispatch(SESSION, { type: "speaking", speaking: true });

    const listener = countNotifications();
    dispatch(SESSION, { type: "showWave" });
    expect(listener.count()).toBe(0);
    expect(handedOver()).toBe(true);
    listener.stop();
  });

  it("showWave on a held cell with a reading voice keeps the answer", () => {
    dispatch(SESSION, { type: "watch" });
    activity("busy");
    vi.advanceTimersByTime(DEBOUNCE);
    dispatch(SESSION, { type: "speaking", speaking: true });
    dispatch(SESSION, { type: "hold" });
    expect(handedOver()).toBe(false);

    dispatch(SESSION, { type: "showWave" });
    expect(isAnswerHeld(SESSION)).toBe(false);
    expect(handedOver()).toBe(false);

    dispatch(SESSION, { type: "speaking", speaking: false });
    expect(handedOver()).toBe(true);
  });
});
