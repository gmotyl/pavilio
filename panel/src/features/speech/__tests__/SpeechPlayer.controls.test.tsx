/**
 * The player's controls on the real host and player: every press acts on the
 * run, so each test reads what is spoken. The cell's row only starts it.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  elements,
  emitUtterance,
  endCurrentUnit,
  endRun,
  played,
  resetSpeechHarness,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));

import { preferences } from "../../../preferences/declarations";
import { clearPreference } from "../../../preferences/store";
import { forgetAnswerPane } from "../../terminal/answerPaneState";
import { __resetAnswerWaitingForTests, dispatch, getAnswerWaiting } from "../../terminal/answerWaiting";
import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { nextRatePreset, rateFor } from "../rate";
import { usePanelSpeech } from "../SpeechHostProvider";
import { MAX_PREVIOUS } from "../utteranceQueue";
import { storeAnswerWaiting } from "./answerWaitingPort";
import { PlayerHost } from "./playerHost.harness";

const BOTH = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.\n\nDone.";
const LATER = "Four.\n\nFive.";
const url = (text: string, unit: number) => `blob:${unitsOf(text)[unit]}`;
const PROJECTS: Record<string, string> = { "cell-a": "acme", "cell-b": "demo" };
const onArrival = vi.fn();

function Cells() {
  const speech = usePanelSpeech();
  return Object.keys(PROJECTS).map((id) => (
    <SpeechControlBar
      key={id}
      sessionId={id}
      speech={speech}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
    />
  ));
}

const renderPanel = () =>
  render(
    <MemoryRouter>
      <PlayerHost
        sessionOf={(id) => ({ name: id, project: PROJECTS[id] })}
        projectFor={(id) => PROJECTS[id]}
        onArrival={onArrival}
        answerWaiting={storeAnswerWaiting}
      >
        <Cells />
      </PlayerHost>
    </MemoryRouter>,
  );

const player = () => screen.getByRole("group", { name: "Speech player" });
const control = (name: string) => within(player()).getByRole("button", { name });
const press = (name: string) => settle(() => void fireEvent.click(control(name)));
const pressRow = (name: string, cell = "cell-a") =>
  settle(() => void fireEvent.click(screen.getByTestId(`speech-bar-${name}-${cell}`)));
const segments = () =>
  [...player().querySelectorAll<HTMLElement>("[data-segment]")].map((el) => el.dataset.segment);
const rowState = (cell: string) => screen.getByTestId(`speech-bar-play-${cell}`).dataset.speech;

beforeEach(() => {
  resetSpeechHarness();
  onArrival.mockClear();
});
afterEach(() => {
  act(() => Object.keys(PROJECTS).forEach(forgetAnswerPane));
  clearPreference(preferences.speechRateByProject);
  __resetAnswerWaitingForTests();
});

describe("the speech player's controls", () => {
  it("the player order is source, unit steps around play/pause, rate, queue, Stop, Close", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("play");
    expect(within(player()).queryByText(/^\+/)).toBeNull();
    await emitUtterance("cell-a", "a-2", LATER);

    const line = player().firstElementChild!;
    expect([...line.children].map((el) => el.getAttribute("aria-label") ?? el.textContent)).toEqual([
      "Go to cell-a in acme",
      "",
      "Previous sentence",
      "Pause",
      "Next sentence",
      expect.stringContaining("speed"),
      "+1",
      "",
      expect.stringMatching(/^Stop/),
      expect.stringMatching(/^Close/),
    ]);
    // It counts what the row's own pill counts.
    expect(screen.getByTestId("speech-bar-queue-cell-a")).toHaveTextContent("+1");
  });

  it("unit steps are named previous and next sentence", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("play");
    for (const name of ["Previous sentence", "Next sentence"]) {
      expect(control(name)).toHaveAttribute("title", expect.stringContaining(name));
    }
  });

  it("the underline is on the player and shows the run's part", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("play");
    expect(segments()).toHaveLength(3);
    expect(segments()[0]).toBe("playing");
    await endCurrentUnit();
    expect(segments().slice(0, 2)).toEqual(["played", "playing"]);
    expect(screen.getByTestId("speech-bar-cell-a").querySelector("[data-segment]")).toBeNull();

    await pressRow("section");
    expect(segments()).toHaveLength(2);
    expect(segments()[0]).toBe("playing");
  });

  it("unit steps on the player move inside the part", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("section");
    expect(control("Previous sentence")).toBeDisabled();
    await press("Next sentence");
    expect(played.at(-1)).toBe(url(BOTH, 4));
    expect(control("Next sentence")).toBeDisabled();
    await press("Previous sentence");
    expect(played.at(-1)).toBe(url(BOTH, 3));

    await pressRow("play");
    await press("Next sentence");
    await press("Next sentence");
    expect(played.at(-1)).toBe(url(BOTH, 2));
    // The section's first unit follows, and is not the run's.
    expect(control("Next sentence")).toBeDisabled();
  });

  it("the player stays on the answer that speaks when the cell steps to another", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", LATER);
    await pressRow("play");
    await endRun();
    await emitUtterance("cell-a", "a-2", BOTH);
    await pressRow("play");
    await endCurrentUnit();
    expect(played.at(-1)).toBe(url(BOTH, 1));

    await pressRow("previous");
    // The cell shows the oldest answer now, and that one has no section.
    for (const name of ["previous", "section"]) {
      expect(screen.getByTestId(`speech-bar-${name}-cell-a`)).toBeDisabled();
    }
    expect(segments()).toHaveLength(3);
    expect(segments()[1]).toBe("playing");
    await press("Next sentence");
    expect(played.at(-1)).toBe(url(BOTH, 2));
    await press("Previous sentence");
    expect(played.at(-1)).toBe(url(BOTH, 1));
  });

  it("Stop is an arrival at the source and no press of its transport, Close is neither", async () => {
    const transport = vi.spyOn(storeAnswerWaiting, "transport");
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("play");
    onArrival.mockClear();
    await press("Close — stop and clear the queue");
    expect(onArrival).not.toHaveBeenCalled();
    await pressRow("play");
    onArrival.mockClear();
    await press("Stop — done with this answer");
    expect(onArrival.mock.calls).toEqual([["cell-a"]]);
    expect(transport).not.toHaveBeenCalled();
  });

  it("play/pause on the player holds the queue when paused", async () => {
    renderPanel();
    // Autoplay in both cells.
    for (const cell of Object.keys(PROJECTS)) {
      await pressRow("autoplay", cell);
      await pressRow("autoplay", cell);
    }
    await emitUtterance("cell-a", "a-1", LATER);
    await press("Pause");
    expect(onArrival.mock.calls).toEqual([["cell-a"]]);
    expect(rowState("cell-a")).toBe("paused");
    expect(segments()).toEqual(["playing", "ready"]);
    await emitUtterance("cell-b", "b-1", "From B.");
    expect(played).toEqual([url(LATER, 0)]);

    await press("Play");
    expect(rowState("cell-a")).toBe("speaking");
    await endCurrentUnit();
    await endCurrentUnit();
    expect(played.slice(-2)).toEqual([url(LATER, 1), "blob:From B."]);
  });

  it("the rate button on the player steps the source project's rate", async () => {
    renderPanel();
    await emitUtterance("cell-b", "b-1", LATER);
    await pressRow("play", "cell-b");
    await settle(() => void fireEvent.click(screen.getByTestId("speech-player-rate-cell-b")));
    expect(rateFor("demo")).toBe(nextRatePreset(rateFor("acme")));
    // Heard at once, on the unit that is playing.
    expect(elements.at(-1)!.playbackRate).toBe(rateFor("demo"));
  });
});

describe("a run whose answer has left the cell's history", () => {
  /** Speaks `BOTH`'s first unit while the cell steps on past every place its history has. */
  async function stepOutOfHistory() {
    renderPanel();
    await emitUtterance("cell-a", "a-0", BOTH);
    await pressRow("play");
    for (let i = 1; i <= MAX_PREVIOUS + 1; i += 1) {
      await emitUtterance("cell-a", `a-${i}`, `Answer ${i}.`);
      await pressRow("next");
    }
    // One more arrival, so the player draws again after the history let go.
    await emitUtterance("cell-a", "a-last", "Last answer.");
  }

  it("keeps its underline and its unit steps", async () => {
    await stepOutOfHistory();
    expect(segments()).toHaveLength(3);
    expect(segments()[0]).toBe("playing");
    await press("Next sentence");
    expect(played.at(-1)).toBe(url(BOTH, 1));
    // The step is a run of the same answer, and just as reachable.
    await press("Previous sentence");
    expect(played.at(-1)).toBe(url(BOTH, 0));
    expect(control("Next sentence")).toBeEnabled();
  });

  it("speaks on to the end of its part", async () => {
    await stepOutOfHistory();
    const before = played.length;
    await endRun();
    expect(played.slice(before)).toEqual([url(BOTH, 1), url(BOTH, 2)]);
  });
});

/*
 * The provider reports no run to the store here (the terminal's follower does),
 * so `voice` does. Told after the wave took the body, the run is one started
 * from the keyboard or a media key: those leave the wave where it is.
 */
describe("play/pause on the player and the waiting wave", () => {
  const voice = (speaking: boolean) => act(() => void dispatch("cell-a", { type: "speaking", speaking }));
  const sendDraft = () => act(() => void dispatch("cell-a", { type: "beginWaiting", sentOn: "a-1" }));
  it.each(["Pause", "Play"])("%s gives the body back from a sent draft's wave", async (name) => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", LATER);
    await pressRow("play");
    if (name === "Play") await press("Pause");
    sendDraft();
    voice(true);
    expect(getAnswerWaiting("cell-a").waiting).toBe(true);
    await press(name);
    expect(getAnswerWaiting("cell-a")).toEqual({ waiting: false, pending: true });
  });

  it("pausing and resuming does not spend a wave that waits behind the run", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", LATER);
    await pressRow("play");
    voice(true);
    sendDraft();
    await press("Pause");
    await press("Play");
    expect(getAnswerWaiting("cell-a").waiting).toBe(false);
    voice(false);
    expect(getAnswerWaiting("cell-a").waiting).toBe(true);
  });

  it("a busy agent's wave stays on the body", async () => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", LATER);
    await pressRow("play");
    act(() => {
      dispatch("cell-a", { type: "activity", state: "busy" });
      dispatch("cell-a", { type: "showWave" });
    });
    voice(true);
    await press("Pause");
    await press("Play");
    expect(getAnswerWaiting("cell-a").waiting).toBe(true);
  });
});

describe("play on the row, over the cell's own run", () => {
  it.each(["speaking", "paused"])("starts the body again while it is %s", async (state) => {
    renderPanel();
    await emitUtterance("cell-a", "a-1", BOTH);
    await pressRow("section");
    if (state === "paused") await press("Pause");
    expect(rowState("cell-a")).toBe(state);
    await pressRow("play");
    expect(rowState("cell-a")).toBe("speaking");
    await endRun();
    expect(played).toEqual([url(BOTH, 3), url(BOTH, 0), url(BOTH, 1), url(BOTH, 2)]);
  });
});
