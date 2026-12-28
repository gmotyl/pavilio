/**
 * The bar as the waiting store's SURFACE.
 *
 * `answerWaiting.ts` decides nothing on its own and asks nothing of anybody:
 * every fact it holds is pushed in, and the one value it hands back — "that
 * arrival released a hold" — is a cue for the surface to move its own cursor.
 * Tasks 4 and 5 built that store; this file is what makes it real, because a
 * store whose entry points have no production caller is a module, not a
 * feature.
 *
 * The bar is the caller for the arrivals because it already pushes
 * `noteUtterance` one effect away, and — the load-bearing half — it OUTLIVES
 * the pane. `TerminalView` mounts the pane only inside the row's own condition,
 * so a cell whose eye is closed still has its row and still sees its answers
 * land. A pane that owned any of this would stop
 * knowing the moment the user closed it.
 *
 * Asserted through the real store rather than through spies on the module: the
 * criterion is what the pane's body ends up showing, and a spy would pass just
 * as happily on a push made with the wrong session, the wrong polarity or at
 * the wrong moment.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { makeSpeech } from "../../speech/__tests__/speech.harness";

import type { CellSpeechState, GridSpeech, Utterance } from "../../speech/types";
import { emptyUtteranceQueue, type UtteranceQueue } from "../../speech/utteranceQueue";
import { SpeechControlBar } from "../SpeechControlBar";
import {
  __resetAnswerWaitingForTests,
  dispatch,
  getAnswerWaiting,
  isAnswerHeld,
} from "../answerWaiting";
import { fakeOnNext, fakeOnPrevious } from "../../speech/__tests__/fakeTransportHost";
import { _applyEventForTests, _resetForTests } from "../useTerminalActivityChannel";

// The activity channel dials a WebSocket at import time and re-arms a 2s
// reconnect whenever that socket closes. A socket that never closes keeps
// jsdom from really trying, and keeps the timer table empty.
vi.hoisted(() => {
  class QuietSocket {
    onopen: unknown = null;
    onmessage: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;
});

// The synthesis cache the scrubber peeks into. Nothing is warm and nothing
// subscribes: no test here draws a segment.
vi.mock("../../speech/synth", () => ({
  isSpeechSynthesized: () => false,
  speechCacheState: () => "cold",
  subscribeSpeechCache: () => () => {},
}));

const SESSION = "cell-a";

const answer = (id: string): Utterance => ({
  id,
  sessionId: SESSION,
  text: `Answer ${id}.`,
  at: 1,
});

const queueWith = (over: Partial<UtteranceQueue> = {}): UtteranceQueue => ({
  ...emptyUtteranceQueue,
  ...over,
});

/** A cell holding one answer, with one step of history behind it. */
const WITH_HISTORY = queueWith({ previous: [answer("u-0")], current: answer("u-1") });

interface Cell {
  state: CellSpeechState;
  queue: UtteranceQueue;
}

function cellSpeech(cell: Cell): GridSpeech {
  return makeSpeech({
    stateFor: () => cell.state,
    queueFor: () => cell.queue,
    // A spy alone is no longer a faithful host: the hold moved into
    // `onPrevious`/`onNext` so that the chord and the media keys take it too.
    // See `fakeTransportHost.ts`.
    onPrevious: vi.fn((sessionId: string) => fakeOnPrevious(sessionId)),
    onNext: vi.fn((sessionId: string) =>
      fakeOnNext(sessionId, isAnswerHeld(sessionId), cell.queue.cursor, cell.queue.pending.length),
    ),
  });
}

/** A live socket: the write landed. `send` reports delivery now, and a stub
 *  that returned nothing would read as a socket that is not OPEN. */
const send = vi.fn((_data: string) => true);

const barTree = (speech: GridSpeech) => (
  <SpeechControlBar
    sessionId={SESSION}
    speech={speech}
    answerOpen={false}
    onToggleAnswer={() => {}}
    send={send}
  />
);

/** The debounce window these tests run under, pinned on the boot document. */
const DEBOUNCE = 3000;

/**
 * An activity broadcast landing while the bar is mounted — and, for a busy one,
 * the debounce window it opens. `busy` is *the PTY emitted output*, so the
 * agent's trigger waits that window out before it may take the body; every
 * criterion in this file is about an ESTABLISHED busy spell, and the window
 * itself is pinned in `answerWaiting.store.test.ts`.
 *
 * Both halves run inside `act`: the store publishes on the channel's own
 * listener AND on the timer's, and only a flush turns either into the DOM the
 * assertions read.
 */
const activity = (state: "idle" | "busy" | "attention", at: number): void => {
  act(() => {
    _applyEventForTests({ sessionId: SESSION, state, at });
  });
  if (state === "busy") {
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE);
    });
  }
};

/** Whether the pane's BODY has handed over — what the store is asked for. */
const bodyHandedOver = (): boolean => getAnswerWaiting(SESSION).waiting;

const previousButton = (): HTMLElement => screen.getByTestId(`speech-bar-previous-${SESSION}`);

/** Every command on the host, so a claim about "nothing else" covers them all. */
const commandsOf = (host: GridSpeech): [string, Mock][] =>
  (Object.keys(host) as (keyof GridSpeech)[])
    .filter((key) => typeof host[key] === "function" && key.startsWith("on"))
    .map((key) => [key, host[key] as unknown as Mock]);

const callCounts = (host: GridSpeech): Record<string, number> =>
  Object.fromEntries(commandsOf(host).map(([name, mock]) => [name, mock.mock.calls.length]));

beforeEach(() => {
  send.mockClear();
  _resetForTests();
  __resetAnswerWaitingForTests();
  // The debounce on the agent's trigger is a clock, so the whole file runs on
  // a controlled one, and on a window the file states rather than whatever the
  // server-side default happens to be.
  vi.useFakeTimers();
  (globalThis as { __PAVILIO_TUNING__?: unknown }).__PAVILIO_TUNING__ = {
    answerWaveDebounceMs: DEBOUNCE,
  };
  // What `terminalInstances` does when the session is created: the watch is
  // the session's, not the bar's, so it is already open before anything
  // renders.
  dispatch(SESSION, { type: "watch" });
});

afterEach(() => {
  _resetForTests();
  __resetAnswerWaitingForTests();
  vi.useRealTimers();
  delete (globalThis as { __PAVILIO_TUNING__?: unknown }).__PAVILIO_TUNING__;
});

describe("the bar has no say in whether a run holds the body", () => {
  // The run is told by `TerminalSpeechHost`: a cell is unmounted and mounted
  // again by every layout change while its run goes on.
  it("a cell torn out and mounted again mid-run keeps the answer", () => {
    dispatch(SESSION, { type: "speaking", speaking: true });
    const speech = cellSpeech({ state: "speaking", queue: WITH_HISTORY });
    const { unmount } = render(barTree(speech));

    activity("busy", 2);
    expect(bodyHandedOver()).toBe(false);

    unmount();
    expect(bodyHandedOver()).toBe(false);
    render(barTree(speech));
    expect(bodyHandedOver()).toBe(false);

    act(() => {
      dispatch(SESSION, { type: "speaking", speaking: false });
    });
    expect(bodyHandedOver()).toBe(true);
  });
});

describe("the bar tells the waiting store when an answer lands", () => {
  it("sees an answer that lands behind the one on screen", () => {
    // The voice is reading, so the reducer's `speaking` arm appends to
    // `pending` and leaves `current` exactly where it was. Keyed on
    // `current?.id` this arrival is invisible — in the one situation a hold
    // exists for.
    const cell: Cell = { state: "speaking", queue: WITH_HISTORY };
    const speech = cellSpeech(cell);
    const { rerender } = render(barTree(speech));

    fireEvent.click(previousButton());
    const before = callCounts(speech);

    cell.queue = queueWith({ ...WITH_HISTORY, pending: [answer("u-2")] });
    rerender(barTree(speech));

    // The arrival released the hold, and the cue to put the cursor back on the
    // newest answer came with it.
    expect(speech.onNewestAnswer).toHaveBeenCalledTimes(1);
    expect(speech.onNewestAnswer).toHaveBeenCalledWith(SESSION);

    // ...and NOTHING else was touched. The snap is a body move: no transport
    // control was pressed, so the voice goes on reading what it was reading.
    expect(callCounts(speech)).toEqual({ ...before, onNewestAnswer: 1 });
  });

  it("does not snap when the arrival released no hold", () => {
    const cell: Cell = { state: "ready", queue: WITH_HISTORY };
    const speech = cellSpeech(cell);
    const { rerender } = render(barTree(speech));

    cell.queue = queueWith({ previous: [answer("u-1")], current: answer("u-2") });
    rerender(barTree(speech));

    // Nobody stepped back, so nothing is being held and there is no place to
    // put the cursor back to. A snap here would be a cursor move nobody asked
    // for, on every answer the panel ever receives.
    expect(speech.onNewestAnswer).not.toHaveBeenCalled();
  });
});
