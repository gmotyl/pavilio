/**
 * The cell's speech control bar — layout A of
 * `projects/pavilio/mockups/2026-09-14-speech-control-bar-options.html`: one
 * 56px rail carrying autoplay, the answer steps, the two starts, the queue
 * count and the eye.
 *
 * The bar is a ROW IN FLOW above the xterm, reserved from mount — not an
 * overlay. `TerminalView` runs `new ResizeObserver(() => inst.fit())` with no
 * coalescing, and `inst.fit()` unconditionally refreshes the terminal AND sends
 * a PTY resize even when nothing changed — the parked
 * `terminal-resize-discipline` change exists because codex already misbehaves
 * across layout changes. Spending the row's height at MOUNT is what keeps that
 * from firing on an arrival: the observed box is settled before the cell has
 * anything to say. The one remaining trigger is the user's own hide toggle,
 * where a fit is the correct response — asserted against the real `fit` and the
 * real resize frame, never by reading the JSX.
 * `TerminalView.speechRow.test.tsx` carries the rest of that contract; what
 * stays here is the bar's own root element.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { CellSpeechState, GridSpeech, SpeechUnit } from "../../speech/types";
import { emptyUtteranceQueue, type UtteranceQueue } from "../../speech/utteranceQueue";
import { READY_PULSE_MS } from "../../speech/useReadyPulseWindow";
import type { Utterance } from "../../speech/types";
import { speechPulse } from "../CellSpeakButton";
import { getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { SpeechControlBar } from "../SpeechControlBar";
import { observedTerminal, StubResizeObserver } from "../../../test-utils";

/**
 * A terminal instance stand-in whose `fit()` does exactly what the real one
 * does — refresh plus a PTY resize frame — so a test that asserts "no refit"
 * is asserting on the path that actually hurts.
 */
const term = vi.hoisted(() => {
  const fit = vi.fn();
  const sent: string[] = [];
  return { fit, sent };
});

vi.mock("../terminalInstances", () => {
  const holders = new Map<string, HTMLDivElement>();

  return {
    acquireTerminal: (sessionId: string) => {
      let holder = holders.get(sessionId);
      if (!holder) {
        holder = document.createElement("div");
        holder.setAttribute("data-holder", sessionId);
        holders.set(sessionId, holder);
      }
      const ws = {
        readyState: 1,
        send: (frame: string) => term.sent.push(frame),
      };
      return {
        sessionId,
        terminal: { cols: 80, rows: 24, refresh: () => {} },
        fitAddon: {},
        holder,
        ws,
        send: () => {},
        // Mirrors the real `fit`: a refresh AND a resize frame, unconditionally.
        fit: () => {
          term.fit();
          ws.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
        },
        focus: () => {},
        addExitListener: () => () => {},
        reopen: () => {},
        onWsChange: () => () => {},
      };
    },
    releaseTerminal: () => {},
    // The attention LED's dismiss. Present even where no test here lights
    // one: the arrival rule short-circuits on a session that is not on
    // `attention`, so a factory without this export passes for exactly as long
    // as nobody writes a test that does — and then fails as an UNHANDLED error
    // beside a green result, which is the worst shape a failure can take. See
    // `attentionDismiss.test.tsx`, which is where the rule is actually
    // asserted, and `autoplay.integration.test.tsx`, which has always carried
    // it.
    sendDismiss: () => {},
    // `bufferSnapshot` reads the palette off this at module load.
    THEME: new Proxy({}, { get: () => "#000000" }),
    // The real one fits; keeping that faithful is the point of the mock.
    followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
  };
});

vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));

// Imported after the mocks so it picks them up.
const { TerminalView } = await import("../TerminalView");

/** For tests that render the bar and never touch the eye. */
const noop = (): void => {};

/** A live socket: `send` reports delivery, and a stub that returned nothing
 *  would read as a socket that is not OPEN. */
const noSend = (): boolean => true;

const resizeFrames = (): string[] => term.sent.filter((frame) => frame.includes('"resize"'));

const units = (...chars: number[]): SpeechUnit[] =>
  chars.map((count) => {
    const text = "x".repeat(count);

    return { text, chars: count, source: text };
  });

const utterance = (id: string): Utterance => ({
  id,
  sessionId: "cell-a",
  text: "whatever",
  at: 1,
});

const queueWith = (over: Partial<UtteranceQueue> = {}): UtteranceQueue => ({
  ...emptyUtteranceQueue,
  ...over,
});

interface SpeechOverrides {
  state?: CellSpeechState;
  queue?: UtteranceQueue;
  units?: SpeechUnit[];
  progress?: { unitIndex: number; unitTime: number; unitDuration: number | null } | null;
  durations?: ReadonlyMap<number, number>;
  autoplaySessionId?: string | null;
}

/** Shared, because a `useSyncExternalStore` snapshot must be referentially
 *  stable between notifications — a fresh `new Map()` per call is an infinite
 *  render loop, which is exactly what this caught the first time. */
const NO_DURATIONS: ReadonlyMap<number, number> = new Map<number, number>();

function speechWith(over: SpeechOverrides = {}): GridSpeech {
  const durations = over.durations ?? NO_DURATIONS;
  const progress = over.progress ?? null;
  const units_ = over.units ?? [];

  return makeSpeech({
    stateFor: () => over.state ?? "empty",
    queueFor: () => over.queue ?? emptyUtteranceQueue,
    unitsFor: () => units_,
    // Nothing here moves, so the store never notifies: the snapshots below are
    // read once and stay put.
    progressFor: () => progress,
    unitDurationsFor: () => durations,
    speechModeOf: (id: string) => (id === over.autoplaySessionId ? "autoplay" : "off"),
  });
}

/** Lets the mount effect's rAF and its 300ms settle timer run. */
async function settleTerminal(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

beforeEach(() => {
  // Fake clock, still advancing in real time so `waitFor` polls as before;
  // settleTerminal steps it instead of sleeping.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  term.fit.mockClear();
  term.sent.length = 0;
  StubResizeObserver.observed.length = 0;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SpeechControlBar", () => {
  it("renders in every cell without interaction", async () => {
    const speech = speechWith();

    render(
      <>
        <TerminalView sessionId="cell-a" speech={speech} />
        <TerminalView sessionId="cell-b" speech={speech} />
      </>,
    );
    await settleTerminal();

    // No click, no hover, no toggle: the bar is on by default, in both cells.
    expect(screen.getByTestId("speech-bar-cell-a")).toBeInTheDocument();
    expect(screen.getByTestId("speech-bar-cell-b")).toBeInTheDocument();
  });

  it("toggling the row refits deliberately once per toggle, from outside the observed box", async () => {
    const speech = speechWith();
    const view = render(<TerminalView sessionId="cell-a" speech={speech} />);
    await settleTerminal();

    term.fit.mockClear();
    term.sent.length = 0;

    // Hiding the row hands its height back to the terminal, so a fit and a
    // SIGWINCH are what SHOULD happen — once, on the user's own deliberate act,
    // never on an arrival. This is the assertion that used to say "no fit at
    // all"; the overlay it defended is gone.
    //
    // The count is the DELIBERATE fit's. In a browser the uncoalesced
    // `ResizeObserver` in `TerminalView` fires a second, bare fit after this
    // one (see the comment on that effect); jsdom lays nothing out, so no
    // observer fires here and only the deliberate fit is countable. Nothing
    // below claims the browser only fits once.
    view.rerender(<TerminalView sessionId="cell-a" speech={speech} speechBarVisible={false} />);
    await settleTerminal();
    expect(screen.queryByTestId("speech-bar-cell-a")).not.toBeInTheDocument();
    expect(term.fit).toHaveBeenCalledTimes(1);
    expect(resizeFrames()).toHaveLength(1);

    // …and bringing it back is the same act in the other direction.
    view.rerender(<TerminalView sessionId="cell-a" speech={speech} speechBarVisible />);
    await settleTerminal();
    expect(screen.getByTestId("speech-bar-cell-a")).toBeInTheDocument();
    expect(term.fit).toHaveBeenCalledTimes(2);
    expect(resizeFrames()).toHaveLength(2);

    // What has NOT changed: the row is a sibling of the observed container, so
    // no fit is ever provoked from inside the box the observer measures.
    const observedContainer = observedTerminal();
    expect(observedContainer).toBeDefined();
    expect(observedContainer.contains(screen.getByTestId("speech-bar-cell-a"))).toBe(false);
  });

  // The row's place in flow, its hairline and the underline's paint are
  // measured in `SpeechControlBar.surface.layout.test.tsx`; here, the state the
  // row is told about the pane rides on it, and it FLIPS.
  it("reports the open pane on the row", () => {
    const speech = speechWith();
    const view = render(
      <SpeechControlBar
        sessionId="cell-a"
        answerOpen={false}
        onToggleAnswer={noop}
        send={noSend}
        speech={speech}
      />,
    );
    expect(screen.getByTestId("speech-bar-cell-a")).toHaveAttribute("data-answer-open", "0");
    view.rerender(
      <SpeechControlBar
        sessionId="cell-a"
        answerOpen
        onToggleAnswer={noop}
        send={noSend}
        speech={speech}
      />,
    );
    expect(screen.getByTestId("speech-bar-cell-a")).toHaveAttribute("data-answer-open", "1");
  });

  describe("without a pointer", () => {
    it("the answer steps are reachable by keyboard and named", () => {
      const speech = speechWith({
        state: "ready",
        queue: queueWith({ previous: [utterance("u-0")], current: utterance("u-1") }),
        units: units(200, 200, 200),
      });

      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

      const previous = screen.getByRole("button", { name: "Previous answer" });
      const next = screen.getByRole("button", { name: "Next answer" });
      expect(previous).not.toBeDisabled();
      expect(previous.tabIndex).toBe(0);
      expect(next.tabIndex).toBe(0);

      fireEvent.click(previous);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    /**
     * The eye: the button that opens the answer pane, standing where the
     * `n/N` readout used to. Its accessible name carries the position, so a
     * screen reader is still told "unit 2 of 3" — from a control it can
     * press, instead of a span it could only hear.
     */
    describe("the eye", () => {
      const speaking = (answerOpen: boolean, onToggleAnswer = noop, progress = true) =>
        render(
          <SpeechControlBar
            sessionId="cell-a"
            answerOpen={answerOpen}
            onToggleAnswer={onToggleAnswer}
            send={noSend}
            speech={speechWith({
              state: "speaking",
              queue: queueWith({ current: utterance("u-1") }),
              units: units(200, 200, 200, 200, 200),
              progress: progress ? { unitIndex: 1, unitTime: 1, unitDuration: 3 } : null,
            })}
          />,
        );

      it("the eye replaces the position readout", () => {
        speaking(false);

        const eye = screen.getByTestId("speech-bar-eye-cell-a");
        expect(eye.tagName).toBe("BUTTON");
        expect(eye).toHaveAttribute("type", "button");
        expect(screen.queryByTestId("speech-bar-position-cell-a")).toBeNull();
        // Announced, unlike the scrubber beside it.
        expect(eye.closest("[aria-hidden='true']")).toBeNull();
      });

      it("the eye's name is stable and carries the position", () => {
        // WAI-ARIA toggle button: the name never changes, `aria-pressed` does.
        // A name that said "Show" or "Hide" on top of it would announce the
        // state twice.
        const closed = speaking(false);
        const shut = screen.getByRole("button", { name: "Answer, unit 2 of 5" });
        expect(shut).toHaveAttribute("title", "Answer, unit 2 of 5");
        expect(shut).toHaveAttribute("aria-pressed", "false");
        closed.unmount();

        const open = speaking(true);
        expect(screen.getByRole("button", { name: "Answer, unit 2 of 5" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        open.unmount();

        // No run yet: the position is the first unit, as the readout said.
        speaking(false, noop, false);
        expect(screen.getByRole("button", { name: "Answer, unit 1 of 5" })).toBeInTheDocument();
      });

      it("the eye reports its pressed state", () => {
        const closed = speaking(false);
        const shut = screen.getByTestId("speech-bar-eye-cell-a");
        expect(shut).toHaveAttribute("aria-pressed", "false");
        expect(shut).toHaveAttribute("data-open", "0");
        closed.unmount();

        speaking(true);
        const eye = screen.getByTestId("speech-bar-eye-cell-a");
        expect(eye).toHaveAttribute("aria-pressed", "true");
        expect(eye).toHaveAttribute("data-open", "1");
      });

      it("clicking the eye toggles and does not reach the cell", () => {
        const onToggleAnswer = vi.fn();
        const cellClick = vi.fn();

        // The cell is the bar's parent; a click that escaped the bar root
        // would focus the terminal under it.
        render(
          <div onClick={cellClick}>
            <SpeechControlBar
              sessionId="cell-a"
              answerOpen={false}
              onToggleAnswer={onToggleAnswer}
              send={noSend}
              // `ready`, not the default `empty`: the row carries the
              // launchers before a cell has spoken, and the eye is part of
              // the transport that replaces them.
              speech={speechWith({
                state: "ready",
                queue: queueWith({ current: utterance("u-1") }),
                units: units(200, 200, 200),
              })}
            />
          </div>,
        );

        fireEvent.click(screen.getByTestId("speech-bar-eye-cell-a"));

        expect(onToggleAnswer).toHaveBeenCalledTimes(1);
        expect(cellClick).not.toHaveBeenCalled();
      });
    });
  });

  /**
   * The pulse, repeated — and capped.
   *
   * The bar's play button pulses on `data-pulse="1"` — set for `ready`, the
   * one state that is asking for something, by `speechPulse`. The header speak
   * control used to carry the same answer; it now exists only while the cell
   * speaks (and always pulses then), so the bar is the one place a ready answer
   * is announced, and the derivation is asserted against the function itself.
   *
   * The bar's pulse stands still after ten seconds. It is a large control lying
   * over the terminal, so a pulse there that never stops reads as a nag over
   * the work. So the derivation below is asserted INSIDE the window, and the
   * cap is asserted past it.
   */
  describe("the pulse", () => {
    const ALL_STATES: CellSpeechState[] = [
      "empty",
      "preparing",
      "ready",
      "speaking",
      "stalled",
      "paused",
      "heard",
    ];

    /** `id` is what the window is anchored to: a new one is a new answer. */
    const barFor = (state: CellSpeechState, id = "u-1"): GridSpeech =>
      speechWith({
        state,
        queue: queueWith({ current: utterance(id) }),
        units: units(200, 240),
      });

    const pulseOf = (testId: string): string | null =>
      screen.getByTestId(testId).getAttribute("data-pulse");

    // The cap is a timer, so every case here owns the clock.
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("the play button pulses when an unheard utterance becomes ready", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready")} />);

      expect(pulseOf("speech-bar-play-cell-a")).toBe("1");
    });

    it("the play button stops pulsing after ten seconds", () => {
      render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready")} />);

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });

      // Nothing was answered by the ten seconds passing — the derivation still
      // says `ready` is asking — but the bar's copy has gone quiet.
      expect(speechPulse("ready")).toBe("1");
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");
    });

    it("a newer utterance restarts the play button's pulse", () => {
      const view = render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready", "u-1")} />);

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");

      // A second answer takes the cursor: a new arrival, and every arrival gets
      // its own ten seconds.
      view.rerender(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("ready", "u-2")} />);
      expect(pulseOf("speech-bar-play-cell-a")).toBe("1");

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");
    });

    it("speaking and heard never pulse, however long it has been", () => {
      const view = render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("speaking")} />);
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");

      // The window is open — the bar mounted a moment ago — and it still does
      // not pulse, because the state is not asking for anything.
      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS * 3);
      });
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");

      // …and once it has been listened to all the way through.
      view.rerender(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor("heard")} />);
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");

      act(() => {
        vi.advanceTimersByTime(READY_PULSE_MS);
      });
      expect(pulseOf("speech-bar-play-cell-a")).toBe("0");
    });

    it("the play button follows the shared derivation for the first ten seconds", () => {
      // The criterion is not "it pulses on ready" — it is that, inside the
      // window, the bar computes no rule of its own. Checking every state is
      // how a second rule, computed in the bar, would be caught the first time
      // the two drifted. Past the window they part on purpose, and the case
      // above pins that.
      for (const state of ALL_STATES) {
        const view = render(
          <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barFor(state)} />,
        );

        // The button is rendered in every state — disabled, not absent — so
        // the loop has no case to skip: `empty` is asked the same question as
        // the rest.
        expect(pulseOf("speech-bar-play-cell-a")).toBe(speechPulse(state));

        // Still the derivation a millisecond before the cap.
        act(() => {
          vi.advanceTimersByTime(READY_PULSE_MS - 1);
        });
        expect(pulseOf("speech-bar-play-cell-a")).toBe(speechPulse(state));

        view.unmount();
      }
    });
  });

  it("a cell with no utterance carries the transport, disabled", () => {
    // Twice reversed, and the second reversal is the one that stands.
    //
    // First the transport was rendered with every control disabled; then it
    // was hidden outright, on the grounds that a rail of dead buttons is not a
    // control surface and the launchers were a better use of the width. That
    // second version hid the EYE along with it — and the eye then acquired a
    // pane to open, because a launcher press opens the answer pane on a
    // waiting wave. Hiding it left a pane that Escape could close and nothing
    // could reopen until the cell finally spoke.
    //
    // So the strip is back, and the honest split is: the eye is live, and the
    // transport says *not yet* by being disabled rather than *never* by being
    // absent. `SpeechControlBar.alwaysTransport.test.tsx` carries the whole
    // contract, the pills' half included; what stays here is that an empty
    // cell's rail is present and inert.
    const speech = speechWith({ state: "empty", queue: emptyUtteranceQueue, units: [] });

    render(<SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />);

    expect(screen.getByTestId("speech-bar-play-cell-a")).toBeDisabled();
    expect(screen.getByTestId("speech-bar-previous-cell-a")).toBeDisabled();
    expect(screen.getByTestId("speech-bar-next-cell-a")).toBeDisabled();
    // The eye IS live, and its name is a sentence rather than "unit 1 of 0".
    expect(screen.getByTestId("speech-bar-eye-cell-a")).not.toBeDisabled();
    expect(screen.getByTestId("speech-bar-eye-cell-a")).toHaveAttribute(
      "aria-label",
      "Answer, nothing spoken yet",
    );
    // The arm switch is unchanged — arming ahead of the first answer is why
    // the row was reachable before it even when nothing else here was.
    expect(screen.getByTestId("speech-bar-autoplay-cell-a")).toBeInTheDocument();
  });
  /**
   * The transport's two ends, read off the shape the history now has.
   *
   * History used to be a single slot, so "is there an answer behind the
   * cursor" was two questions bolted together: is the slot full, and has the
   * cursor not already been spent on it. With a list there is only one
   * question — does the cursor still have a step left to take — and the bar
   * has to ask it exactly the way the reducer answers it. Ask it any other way
   * and the rail either offers a press that does nothing or refuses one that
   * would have worked, and neither is visible to a type checker: `previous` is
   * an array now, so the old `!== null` half is true forever.
   */
  describe("the transport walks the whole history", () => {
    /** Three superseded answers, newest first, behind whatever is current. */
    const history = (): Utterance[] => [utterance("u-3"), utterance("u-2"), utterance("u-1")];

    const barAt = (cursor: number, pending: Utterance[] = []) =>
      speechWith({
        state: "ready",
        queue: queueWith({ previous: history(), current: utterance("u-4"), pending, cursor }),
        units: units(200, 200),
      });

    const railAt = (cursor: number, pending: Utterance[] = []) => {
      const view = render(
        <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={barAt(cursor, pending)} />,
      );
      const rail = {
        previous: screen.getByTestId("speech-bar-previous-cell-a") as HTMLButtonElement,
        next: screen.getByTestId("speech-bar-next-cell-a") as HTMLButtonElement,
        unmount: view.unmount,
      };
      return rail;
    };

    it("offers a previous answer from anywhere but the newest", () => {
      // On `current`, three answers behind it: the ordinary case, and the one
      // the old expression got right.
      const newest = railAt(0);
      expect(newest.previous).not.toBeDisabled();
      newest.unmount();

      // One step back, and two: the old `cursor === "current"` half refused
      // both of these outright, because a one-step history had nowhere left to
      // go. A five-deep one does, and the rail has to say so.
      for (const cursor of [1, 2]) {
        const stepped = railAt(cursor);
        expect(stepped.previous).not.toBeDisabled();
        stepped.unmount();
      }

      // The oldest answer the history holds. There is nothing behind it, the
      // reducer's `previous` arm is a no-op here, and the button agrees.
      const oldest = railAt(3);
      expect(oldest.previous).toBeDisabled();
      oldest.unmount();

      // And a cell with no history at all: the array is non-null and empty,
      // which is exactly what the careless port reads as "yes".
      const alone = render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={speechWith({ state: "ready", queue: queueWith({ current: utterance("u-1") }), units: units(200, 200) })}
        />,
      );
      expect(screen.getByTestId("speech-bar-previous-cell-a")).toBeDisabled();
      alone.unmount();
    });

    it("offers next from anywhere in the history, and from current only with something waiting", () => {
      // Anywhere in the history, next means "come back", and there is always
      // somewhere to come back to.
      for (const cursor of [1, 2, 3]) {
        const stepped = railAt(cursor);
        expect(stepped.next).not.toBeDisabled();
        stepped.unmount();
      }

      // On `current` with nothing waiting there is no forward step at all.
      const newest = railAt(0);
      expect(newest.next).toBeDisabled();
      newest.unmount();

      // With an answer waiting behind it, there is.
      const waiting = railAt(0, [utterance("u-5")]);
      expect(waiting.next).not.toBeDisabled();
      waiting.unmount();
    });
  });

  // Pressing play means the user wants to READ the answers, so it opens the
  // answer pane through the same store the eye writes. Every press starts a
  // run: holding and resuming are on the speech player.
  describe("play opens the answer pane", () => {
    const barIn = (state: CellSpeechState): GridSpeech =>
      speechWith({
        state,
        queue: queueWith({ current: utterance("u-1") }),
        units: units(200, 240),
      });

    const press = (state: CellSpeechState) => {
      const speech = barIn(state);
      render(
        <SpeechControlBar
          sessionId="cell-a"
          answerOpen={false}
          onToggleAnswer={noop}
          send={noSend}
          speech={speech}
        />,
      );
      fireEvent.click(screen.getByTestId("speech-bar-play-cell-a"));
      return speech;
    };

    afterEach(() => {
      setAnswerPaneOpen("cell-a", false);
    });

    it("opens a hidden pane when play starts an idle cell", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      press("ready");
      expect(getAnswerPaneState("cell-a")).toEqual({ open: true, hiddenByChoice: false });
    });

    it.each(["ready", "speaking", "paused", "stalled", "heard"] as const)(
      "a press on a %s cell starts the Answer body and opens the pane",
      (state) => {
        setAnswerPaneOpen("cell-a", false);
        const speech = press(state);
        expect(speech.onSpeak).toHaveBeenCalledExactlyOnceWith("cell-a", "body");
        expect(speech.onPause).not.toHaveBeenCalled();
        expect(speech.onResume).not.toHaveBeenCalled();
        expect(getAnswerPaneState("cell-a").open).toBe(true);
      },
    );

    it("a press while the first unit is on its way starts and opens nothing", () => {
      setAnswerPaneOpen("cell-a", false);
      const speech = press("preparing");
      expect(speech.onSpeak).not.toHaveBeenCalled();
      expect(getAnswerPaneState("cell-a").open).toBe(false);
    });

    it("leaves an already open pane open (no toggle)", () => {
      setAnswerPaneOpen("cell-a", true);
      press("ready");
      expect(getAnswerPaneState("cell-a").open).toBe(true);
      // A second press does not close it either.
      fireEvent.click(screen.getByTestId("speech-bar-play-cell-a"));
      expect(getAnswerPaneState("cell-a").open).toBe(true);
    });
  });

  // Stepping back means the user wants to READ an earlier answer, so the bar's
  // Previous button shows a hidden pane the way play does. Only the button:
  // the host's step (and the chord, swipe and media keys that share it) is
  // untouched, and Next leaves the pane alone.
  describe("previous shows the answer pane", () => {
    /** One answer behind `current` and one waiting, so Previous and Next are both live. */
    const steppable = (): GridSpeech =>
      speechWith({
        state: "ready",
        queue: queueWith({
          previous: [utterance("u-1")],
          current: utterance("u-2"),
          pending: [utterance("u-3")],
        }),
        units: units(200, 240),
      });

    const mount = (speech: GridSpeech) =>
      render(
        <SpeechControlBar sessionId="cell-a" answerOpen={false} onToggleAnswer={noop} send={noSend} speech={speech} />,
      );

    afterEach(() => {
      setAnswerPaneOpen("cell-a", false);
    });

    it("Previous opens a pane hidden by choice and still steps back", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-previous-cell-a"));
      expect(getAnswerPaneState("cell-a")).toEqual({ open: true, hiddenByChoice: false });
      expect(speech.onPrevious).toHaveBeenCalledTimes(1);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    it("Previous keeps an open pane open", () => {
      setAnswerPaneOpen("cell-a", true);
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-previous-cell-a"));
      expect(getAnswerPaneState("cell-a").open).toBe(true);
      expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    });

    it("Next leaves a hidden pane hidden", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      const speech = steppable();
      mount(speech);
      fireEvent.click(screen.getByTestId("speech-bar-next-cell-a"));
      expect(speech.onNext).toHaveBeenCalledWith("cell-a");
      expect(getAnswerPaneState("cell-a")).toEqual({ open: false, hiddenByChoice: true });
    });

    it("a disabled Previous opens nothing", () => {
      setAnswerPaneOpen("cell-a", false, { byUser: true });
      // No history: the button is disabled, so a click never reaches the handler.
      const speech = speechWith({
        state: "ready",
        queue: queueWith({ current: utterance("u-1") }),
        units: units(200, 240),
      });
      mount(speech);
      const previous = screen.getByTestId("speech-bar-previous-cell-a");
      expect(previous).toBeDisabled();
      fireEvent.click(previous);
      expect(speech.onPrevious).not.toHaveBeenCalled();
      expect(getAnswerPaneState("cell-a")).toEqual({ open: false, hiddenByChoice: true });
    });
  });
});
