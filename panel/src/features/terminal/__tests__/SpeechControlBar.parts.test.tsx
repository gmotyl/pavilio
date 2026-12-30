/**
 * The row's two starts — play for the Answer body, "80/20" for the section —
 * pressed on the real host and player, so each test reads what is spoken.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endRun,
  languageFor,
  makeSpeech,
  played,
  resetSpeechHarness,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "../../speech/__tests__/speech.harness";

vi.mock("../../speech/synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());
vi.mock("../terminalInstances", () => ({
  acquireTerminal: () => {
    throw new Error("the row must not acquire a terminal");
  },
  releaseTerminal: () => {},
  sendDismiss: () => {},
  THEME: new Proxy({}, { get: () => "#000000" }),
  followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
}));
vi.mock("../sessionProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessionProject")>()),
  projectOfSession: () => "alpha",
}));

import { storeAnswerWaiting } from "../../speech/__tests__/answerWaitingPort";
import { useSpeechHost, type SpeechHost } from "../../speech/useSpeechHost";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { CellSpeakButton } from "../CellSpeakButton";
import { voiceForSession } from "../sessionVoice";
import { SpeechControlBar } from "../SpeechControlBar";

const KEY = "cell-a";
const BOTH = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.";
const PLAIN = "Only a body.";
const urls = (from: number, to: number) =>
  unitsOf(BOTH)
    .slice(from, to)
    .map((text) => `blob:${text}`);

/** The cell's host, for what the player's Stop, Close and pause raise. */
let host: SpeechHost;

function Cell() {
  const speech = useSpeechHost({
    voiceFor: voiceForSession,
    languageFor,
    answerWaiting: storeAnswerWaiting,
  });
  host = speech;
  return (
    <>
      <CellSpeakButton sessionId={KEY} state={speech.stateFor(KEY)} onPause={speech.onPause} />
      <SpeechControlBar
        sessionId={KEY}
        speech={speech}
        answerOpen={false}
        onToggleAnswer={() => {}}
        send={() => true}
      />
    </>
  );
}

async function renderCell(...answers: string[]) {
  render(<Cell />);
  for (const [i, text] of answers.entries()) await emitUtterance(KEY, `a-${i}`, text);
}

const control = (name: string) => screen.getByTestId(`speech-bar-${name}-${KEY}`);
const row = () => screen.getByTestId(`speech-bar-${KEY}`);
const press = (name: string) => settle(() => void fireEvent.click(control(name)));

beforeEach(() => {
  resetSpeechHarness();
  act(() => forgetAnswerPane(KEY));
});

describe("SpeechControlBar: the two starts", () => {
  it("play starts a body run", async () => {
    await renderCell(BOTH);
    await press("play");
    await endRun();
    expect(played).toEqual(urls(0, 3));
  });

  it("the 80/20 start starts a section run", async () => {
    await renderCell(BOTH);
    act(() => setAnswerPaneOpen(KEY, false, { byUser: true }));
    await press("section");
    // Like a play that starts: the pane opens on the answer being read.
    expect(getAnswerPaneState(KEY).open).toBe(true);
    await endRun();
    expect(played).toEqual(urls(3, 5));
  });

  it("the 80/20 start takes over from a body run", async () => {
    await renderCell(BOTH);
    await press("play");
    await press("section");
    expect(control("play")).toHaveAttribute("data-speech", "speaking");
    await endRun();
    expect(played).toEqual([...urls(0, 1), ...urls(3, 5)]);
  });

  it("a finished cell's play speaks the body again from its first unit", async () => {
    await renderCell(BOTH);
    await press("section");
    await endRun();
    expect(control("play")).toHaveAttribute("data-speech", "heard");
    played.length = 0;
    await press("play");
    await endRun();
    expect(played).toEqual(urls(0, 3));
  });

  it("the 80/20 start is disabled without a section", async () => {
    await renderCell();
    expect(control("section")).toBeDisabled();
    await emitUtterance(KEY, "a-0", PLAIN);
    expect(control("section")).toBeDisabled();
    await press("play");
    await endRun();
    expect(played).toEqual([`blob:${PLAIN}`]);
  });

  it("the 80/20 start follows the answer under the cursor, not the newest one", async () => {
    await renderCell(BOTH);
    await press("play");
    await endRun();
    await emitUtterance(KEY, "a-1", PLAIN);
    expect(control("section")).toBeDisabled();
    await press("previous");
    expect(control("section")).toBeEnabled();
    played.length = 0;
    await press("section");
    await endRun();
    expect(played).toEqual(urls(3, 5));
  });

  it("the starts are named for the part they speak", async () => {
    await renderCell(BOTH);
    for (const state of ["ready", "speaking", "heard"]) {
      expect(control("play")).toHaveAttribute("data-speech", state);
      expect(control("play")).toHaveAccessibleName("Play answer body");
      expect(control("play")).toHaveAttribute("title", "Play answer body");
      expect(control("section")).toHaveAccessibleName("Play 80/20 section");
      expect(control("section")).toHaveAttribute("title", "Play 80/20 section");
      await (state === "ready" ? press("play") : endRun());
    }
  });

  it("the starts are a filled triangle with a label", async () => {
    await renderCell(BOTH);
    const starts = [
      ["play", "Play", "Play answer body"],
      ["section", "80/20", "Play 80/20 section"],
    ];
    for (const [name, label, title] of starts) {
      expect(control(name)).toHaveAccessibleName(title);
      expect(control(name).querySelector("span")).toHaveTextContent(label, { normalizeWhitespace: false });
      expect(control(name).querySelectorAll("svg.lucide-play")).toHaveLength(1);
    }
    // One triangle, one size: the two differ by their label alone.
    expect(control("play").querySelector("svg")!.outerHTML).toBe(control("section").querySelector("svg")!.outerHTML);
  });

  it("a ready answer pulses nothing in the row", async () => {
    await renderCell(BOTH);
    expect(control("play")).toHaveAttribute("data-speech", "ready");
    expect(row().querySelectorAll("[data-pulse]")).toHaveLength(0);
    // Neither does a newer one, nor the answer once it has been heard.
    await emitUtterance(KEY, "a-1", PLAIN);
    await press("play");
    await endRun();
    expect(row().querySelectorAll("[data-pulse]")).toHaveLength(0);
  });

  it("the header speak control still pulses while speaking", async () => {
    await renderCell(BOTH);
    const speaker = () => screen.queryByTestId(`terminal-cell-speak-${KEY}`);
    expect(speaker()).toBeNull();
    await press("play");
    expect(speaker()).toHaveAttribute("data-pulse", "1");
    expect(row().querySelectorAll("[data-pulse]")).toHaveLength(0);
    await endRun();
    expect(speaker()).toBeNull();
  });
});

describe("SpeechControlBar: the Play start's colour", () => {
  const look = () => [control("play").getAttribute("data-speech"), control("play").getAttribute("data-look")];
  const autoplay = async () => {
    await press("autoplay");
    await press("autoplay");
  };

  it("Play is green while a ready answer waits", async () => {
    await renderCell(BOTH);
    expect(look()).toEqual(["ready", "waiting"]);
  });

  it("Play turns neutral when the player appears for its answer", async () => {
    await renderCell(BOTH);
    // By the other start, for a part: while it plays and while it is held.
    await press("section");
    expect(look()).toEqual(["speaking", "neutral"]);
    await settle(() => host.onPause(KEY));
    expect(look()).toEqual(["paused", "neutral"]);
    // By autoplay, and on to the end of the text.
    await autoplay();
    await emitUtterance(KEY, "a-1", PLAIN);
    await press("next");
    expect(look()).toEqual(["speaking", "neutral"]);
    await endRun();
    expect(look()).toEqual(["heard", "neutral"]);
  });

  it("Play stays neutral after Close", async () => {
    await renderCell(BOTH);
    await press("play");
    await settle(() => host.onClose());
    expect(look()).toEqual(["ready", "neutral"]);
    // Also after the cursor went away and came back.
    await emitUtterance(KEY, "a-1", PLAIN);
    await press("next");
    await press("previous");
    expect(look()).toEqual(["ready", "neutral"]);
  });

  it("Play stays neutral after Close, whichever start spoke and whichever part", async () => {
    await renderCell(BOTH);
    await press("section");
    await settle(() => host.onClose());
    expect(look()).toEqual(["ready", "neutral"]);
  });

  it("Play stays neutral after Close of a run autoplay started", async () => {
    await renderCell();
    await autoplay();
    await emitUtterance(KEY, "a-0", BOTH);
    expect(look()).toEqual(["speaking", "neutral"]);
    await settle(() => host.onClose());
    expect(look()).toEqual(["ready", "neutral"]);
  });

  it("Play is neutral in a cell with no answer", async () => {
    await renderCell();
    expect(look()).toEqual(["empty", "neutral"]);
  });

  it("Play is neutral for a heard answer, whether or not it had a run", () => {
    for (const hadRun of [false, true]) {
      const speech = makeSpeech({ stateFor: () => "heard", hadRunFor: () => hadRun });
      const view = render(<SpeechControlBar sessionId={KEY} speech={speech} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />);
      expect(look()).toEqual(["heard", "neutral"]);
      view.unmount();
    }
  });

  it("Play stays neutral after Stop", async () => {
    await renderCell(BOTH);
    await press("play");
    await settle(() => host.onDone());
    expect(look()).toEqual(["heard", "neutral"]);
  });

  it("a refused autoplay leaves Play green", async () => {
    await renderCell();
    await autoplay();
    const refusal = Object.assign(new Error("no gesture"), { name: "NotAllowedError" });
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(refusal);
    await emitUtterance(KEY, "a-0", PLAIN);
    expect(look()).toEqual(["ready", "waiting"]);
  });

  it("Play is red while its answer is synthesized", () => {
    for (const state of ["preparing", "stalled"] as const) {
      const speech = makeSpeech({ stateFor: () => state, hadRunFor: () => state === "stalled" });
      const view = render(<SpeechControlBar sessionId={KEY} speech={speech} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />);
      expect(look()).toEqual([state, "synthesizing"]);
      view.unmount();
    }
  });

  it("a newer ready answer is green again", async () => {
    await renderCell(BOTH);
    await press("play");
    await settle(() => host.onClose());
    await emitUtterance(KEY, "a-1", PLAIN);
    await press("next");
    expect(look()).toEqual(["ready", "waiting"]);
  });
});
