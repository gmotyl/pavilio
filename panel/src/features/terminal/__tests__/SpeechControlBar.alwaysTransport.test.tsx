/**
 * The row always carries the eye and the transport.
 *
 * ## Why this file exists — a reason that lapsed
 *
 * The bar used to render the launcher pills INSTEAD of the transport strip
 * while the cell's state was `empty`, and the comment above that branch gave
 * three reasons: every transport control would be disabled, the scrubber would
 * have no segments, and the eye would have no pane to open.
 *
 * The third one stopped being true on this very branch. A launcher press now
 * hands the answer pane over to a "waiting for agent" wave
 * (`LauncherPills.opensPane.test.tsx`), so before the first answer there IS a
 * pane — and hiding the eye left it with no way back: the press opened the
 * pane, Escape closed it, and nothing on the row could open it again until the
 * cell finally spoke. A reload is worse, not better: the pane's open state is
 * in memory, so a refresh always starts closed and a cell that has never
 * spoken locks the user out of the answer panel entirely.
 *
 * So the strip is rendered always. The eye is LIVE, because it has a pane to
 * open. The transport is DISABLED until the first answer, because reasons one
 * and two still hold — and "disabled" says *not yet* where hiding said *never*.
 *
 * ## Where the height is measured
 *
 * The row is in flow and reserved from mount precisely so its height never
 * changes: `TerminalView` runs an uncoalesced `ResizeObserver(() =>
 * inst.fit())`, and `fit()` SIGWINCHes the PTY unconditionally, on top of an
 * unfixed codex resize bug. Putting the pills and the strip in the same line
 * is exactly the kind of change that grows a row, so the claim is measured in
 * real Chromium — `SpeechControlBar.surface.layout.test.tsx` holds the row's
 * height across the first answer and its fit on a narrow tile.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSpeech } from "../../speech/__tests__/speech.harness";

import { prepare } from "../../speech/prepare";
import type { CellSpeechState, GridSpeech, SpeechUnit, Utterance } from "../../speech/types";
import { emptyUtteranceQueue, type UtteranceQueue } from "../../speech/utteranceQueue";
import { StubResizeObserver } from "../../../test-utils";

/** The terminal instance stand-in, for the one test that drives the whole cell. */
const term = vi.hoisted(() => ({ writes: [] as string[] }));

vi.mock("../terminalInstances", () => {
  const holders = new Map<string, HTMLDivElement>();

  return {
    bracketedPasteOn: () => false,
    acquireTerminal: (sessionId: string) => {
      let holder = holders.get(sessionId);
      if (!holder) {
        holder = document.createElement("div");
        holder.setAttribute("data-holder", sessionId);
        holders.set(sessionId, holder);
      }
      return {
        sessionId,
        terminal: { cols: 80, rows: 24, refresh: () => {}, focus: () => {} },
        fitAddon: {},
        holder,
        ws: { readyState: 1, send: () => {} },
        send: (data: string) => {
          term.writes.push(data);
          return true;
        },
        fit: () => {},
        focus: () => {},
        addExitListener: () => () => {},
        reopen: () => {},
        onWsChange: () => () => {},
      };
    },
    releaseTerminal: () => {},
    // Present even where nothing here reaches them: a factory missing an export
    // fails as an UNHANDLED error beside a green result.
    sendDismiss: () => {},
    THEME: new Proxy({}, { get: () => "#000000" }),
    followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
    hasExited: () => false,
    getConnectionState: () => "unattached",
    onConnectionChange: () => () => {},
    reconnectSession: () => {},
    reconnectOnActivate: () => {},
    reportAutoBlankReopen: () => {},
  };
});

vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));

// mermaid pulls in a browser-only rendering stack the pane never needs here.
vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());

// The synthesis cache the bar peeks into: everything is cold, and nothing
// notifies. The segments' own states are asserted in `SpeechControlBar.test.tsx`.
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  ...(await import("./answerPane.mocks")).synthMock(),
}));

// Imported after the mocks so they pick them up.
const { SpeechControlBar } = await import("../SpeechControlBar");
const { TerminalView } = await import("../TerminalView");
const { forgetAnswerPane } = await import("../answerPaneState");
const { __resetAnswerWaitingForTests } = await import("../answerWaiting");
const { __resetPtySubmitForTests } = await import("../ptySubmit");

const SESSION = "cell-a";

const ANSWER = "The migration finished, so the deploy is unblocked.";
const answerAt = (id: string): Utterance => ({ id, sessionId: SESSION, text: ANSWER, at: 1 });

/** Shared, because a `useSyncExternalStore` snapshot must be referentially
 *  stable between notifications — a fresh value per call is a render loop. */
const NO_UNITS: readonly SpeechUnit[] = Object.freeze([]);

interface HostOverrides {
  state?: CellSpeechState;
  queue?: UtteranceQueue;
  units?: readonly SpeechUnit[];
}

function speechWith(over: HostOverrides = {}): GridSpeech {
  return makeSpeech({
    stateFor: () => over.state ?? "empty",
    queueFor: () => over.queue ?? emptyUtteranceQueue,
    unitsFor: () => over.units ?? NO_UNITS,
  });
}

/**
 * A cell that has answered, with a step available in both directions — so the
 * transport's two ends are asked the question they actually answer (the
 * cursor's, not the state's) rather than being pinned against an empty queue
 * that would disable them for a second reason.
 */
function spokenSpeech(): GridSpeech {
  return speechWith({
    state: "ready",
    queue: {
      previous: [answerAt("u-0")],
      current: answerAt("u-1"),
      pending: [answerAt("u-2")],
      cursor: 0,
    },
    units: prepare(ANSWER).units,
  });
}

const noop = (): void => {};
const noSend = (): boolean => true;

function renderBar(speech: GridSpeech, onToggleAnswer: () => void = noop) {
  return render(
    <SpeechControlBar
      sessionId={SESSION}
      speech={speech}
      answerOpen={false}
      onToggleAnswer={onToggleAnswer}
      send={noSend}
    />,
  );
}

const eye = (): HTMLElement | null => screen.queryByTestId(`speech-bar-eye-${SESSION}`);
const playPause = (): HTMLElement => screen.getByTestId(`speech-bar-playpause-${SESSION}`);
const previous = (): HTMLElement => screen.getByTestId(`speech-bar-previous-${SESSION}`);
const next = (): HTMLElement => screen.getByTestId(`speech-bar-next-${SESSION}`);
const scrubber = (): HTMLElement => screen.getByTestId(`speech-bar-scrubber-${SESSION}`);
const pillLabels = (): string[] =>
  screen
    .queryAllByTestId(new RegExp(`^speech-bar-launch-${SESSION}-\\d+$`))
    .map((pill) => pill.textContent ?? "");

beforeEach(() => {
  // Fake clock, still advancing in real time so `waitFor` polls as before;
  // the settle helpers step it instead of sleeping.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  term.writes.length = 0;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  __resetAnswerWaitingForTests();
  __resetPtySubmitForTests();
  forgetAnswerPane(SESSION);
});

afterEach(() => {
  vi.useRealTimers();
  __resetAnswerWaitingForTests();
  __resetPtySubmitForTests();
  forgetAnswerPane(SESSION);
  vi.unstubAllGlobals();
});

describe("the bar always carries the eye and the transport", () => {
  it("a cell that has never spoken still shows the eye", () => {
    renderBar(speechWith());

    // The eye is on the row from mount, and it is a live control — it has a
    // pane to open, which is exactly the reason that lapsed.
    const control = eye();
    expect(control).not.toBeNull();
    expect(control).not.toBeDisabled();
    // ...and its name is honest. "Answer, unit 1 of 0" is not a position.
    expect(control).toHaveAttribute("aria-label", "Answer, nothing spoken yet");
    expect(control).toHaveAttribute("aria-pressed", "false");
    // The whole strip is there, not just the eye.
    expect(scrubber()).toBeInTheDocument();
    expect(playPause()).toBeInTheDocument();
  });

  it("a cell that has never spoken shows the transport disabled", () => {
    const speech = speechWith();
    renderBar(speech);

    // Reasons one and two of the old comment, kept — as DISABLED rather than
    // absent, which says *not yet* instead of *never*.
    expect(previous()).toBeDisabled();
    expect(playPause()).toBeDisabled();
    expect(next()).toBeDisabled();

    // The existing `empty` semantics carry the why, rather than a parallel
    // disabled state invented for this row.
    expect(playPause()).toHaveAttribute("aria-label", "Nothing to speak yet");
    expect(playPause()).toHaveAttribute("data-icon", "none");
    expect(playPause()).toHaveAttribute("data-speech", "empty");

    // And a press that gets through anyway reaches nothing.
    fireEvent.click(playPause());
    expect(speech.onSpeak).not.toHaveBeenCalled();
    expect(speech.onResume).not.toHaveBeenCalled();
    expect(speech.onPause).not.toHaveBeenCalled();
  });

  it("a cell that has never spoken has a scrubber with nothing in it", () => {
    renderBar(speechWith());

    // No segments, because there are no units — and so no fill and no
    // playhead: the strip claims no progress it does not have.
    expect(screen.queryAllByTestId(new RegExp(`^speech-bar-segment-${SESSION}-`))).toHaveLength(0);
    expect(scrubber().children).toHaveLength(0);
    // It yields its share of the rail while it is empty, which is what makes
    // room for the pills beside the strip. See the layout test below.
    expect(scrubber()).toHaveAttribute("data-empty", "1");
  });

  it("the eye works before the first answer", () => {
    const onToggleAnswer = vi.fn();
    renderBar(speechWith(), onToggleAnswer);

    fireEvent.click(eye() as HTMLElement);

    expect(onToggleAnswer).toHaveBeenCalledTimes(1);
  });

  it("the launcher pills survive alongside the transport", async () => {
    const send = vi.fn((_data: string) => true);
    render(
      <SpeechControlBar
        sessionId={SESSION}
        speech={speechWith()}
        answerOpen={false}
        onToggleAnswer={noop}
        send={send}
      />,
    );

    // This change ADDS to the row; it does not take the pills' place.
    expect(pillLabels()).toEqual(["claude", "codex", "opencode"]);
    expect(playPause()).toBeInTheDocument();
    expect(eye()).not.toBeNull();

    // ...and they still run their command.
    fireEvent.click(screen.getByRole("button", { name: "claude" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
    });
    expect(send).toHaveBeenCalled();
    expect(send.mock.calls.map(([data]) => data)).toEqual(["claude", "\r"]);
  });

  it("the first answer enables the transport", () => {
    const view = renderBar(speechWith());

    expect(playPause()).toBeDisabled();
    const pillsBefore = pillLabels();
    expect(pillsBefore).not.toEqual([]);

    view.rerender(
      <SpeechControlBar
        sessionId={SESSION}
        speech={spokenSpeech()}
        answerOpen={false}
        onToggleAnswer={noop}
        send={noSend}
      />,
    );

    // Exactly as it behaves today: the play control is live, and the two ends
    // follow the cursor rather than the state.
    expect(playPause()).not.toBeDisabled();
    expect(playPause()).toHaveAttribute("aria-label", "Speak the last response");
    expect(previous()).not.toBeDisabled();
    expect(next()).not.toBeDisabled();
    // The scrubber takes the rail back, with a segment per unit.
    expect(scrubber()).not.toHaveAttribute("data-empty", "1");
    expect(
      screen.queryAllByTestId(new RegExp(`^speech-bar-segment-${SESSION}-`)).length,
    ).toBeGreaterThan(0);
    // And the eye carries a position again, because now there is one.
    expect(eye()).toHaveAttribute("aria-label", `Answer, unit 1 of ${prepare(ANSWER).units.length}`);
    // One direction only: the pills go when the first answer lands.
    expect(pillLabels()).toEqual([]);
  });

  it("a cell that has never spoken marks its row silent", () => {
    renderBar(speechWith());

    expect(screen.getByTestId(`speech-bar-${SESSION}`)).toHaveAttribute("data-silent", "1");
  });

  it("the first answer removes the silent marker", () => {
    const view = renderBar(speechWith());
    expect(screen.getByTestId(`speech-bar-${SESSION}`)).toHaveAttribute("data-silent", "1");

    view.rerender(
      <SpeechControlBar
        sessionId={SESSION}
        speech={spokenSpeech()}
        answerOpen={false}
        onToggleAnswer={noop}
        send={noSend}
      />,
    );

    // Gone, not "0": the stylesheet keys on the attribute's presence.
    expect(screen.getByTestId(`speech-bar-${SESSION}`)).not.toHaveAttribute("data-silent");
  });

  /**
   * The bug this whole change is for, driven through the cell that owns both
   * halves: the pane's open state lives in `answerPaneState`, Alt+Shift+O is
   * `TerminalView`'s window listener, and the eye is on the bar. A test of
   * the bar alone would assert a callback fired.
   */
  it("the eye reopens a pane closed with Alt+Shift+O", async () => {
    render(
      <MemoryRouter>
        <TerminalView sessionId={SESSION} speech={speechWith()} speechBarVisible />
      </MemoryRouter>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    // A launcher press is what opens the pane on a cell that has never spoken.
    fireEvent.click(screen.getByRole("button", { name: "claude" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(80);
    });
    expect(screen.queryByTestId(`answer-pane-${SESSION}`)).not.toBeNull();

    // The shortcut takes the pane away.
    act(() => {
      fireEvent.keyDown(document, { key: "Ø", code: "KeyO", altKey: true, shiftKey: true });
    });
    expect(screen.queryByTestId(`answer-pane-${SESSION}`)).toBeNull();

    // ...and the eye is the way back. Before this change there was none: the
    // cell has still not spoken, so nothing else on the row could reopen it.
    act(() => {
      fireEvent.click(eye() as HTMLElement);
    });
    expect(screen.queryByTestId(`answer-pane-${SESSION}`)).not.toBeNull();
    expect(screen.queryByTestId(`answer-pane-waiting-${SESSION}`)).toBeInTheDocument();
  });
});
