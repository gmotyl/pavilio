/**
 * The row's two starts — play for the Answer body, "80/20" for the section —
 * pressed on the real host and player, so each test reads what is spoken.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  emitUtterance,
  endCurrentUnit,
  endRun,
  languageFor,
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
import { useSpeechHost } from "../../speech/useSpeechHost";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { voiceForSession } from "../sessionVoice";
import { SpeechControlBar } from "../SpeechControlBar";

const KEY = "cell-a";
const BOTH = "One.\n\nTwo.\n\nThree.\n\n## 80/20\n\nShort.";
const PLAIN = "Only a body.";
const urls = (from: number, to: number) =>
  unitsOf(BOTH)
    .slice(from, to)
    .map((text) => `blob:${text}`);

function Cell() {
  const speech = useSpeechHost({
    voiceFor: voiceForSession,
    languageFor,
    answerWaiting: storeAnswerWaiting,
  });
  return (
    <SpeechControlBar
      sessionId={KEY}
      speech={speech}
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
    />
  );
}

async function renderCell(...answers: string[]) {
  render(<Cell />);
  for (const [i, text] of answers.entries()) await emitUtterance(KEY, `a-${i}`, text);
}

const control = (name: string) => screen.getByTestId(`speech-bar-${name}-${KEY}`);
const press = (name: string) => settle(() => void fireEvent.click(control(name)));

beforeEach(() => {
  resetSpeechHarness();
  act(() => forgetAnswerPane(KEY));
});

describe("SpeechControlBar: the two starts", () => {
  it("play starts a body run", async () => {
    await renderCell(BOTH);
    await press("playpause");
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
    await press("playpause");
    await press("section");
    expect(control("playpause")).toHaveAttribute("data-icon", "pause");
    await endRun();
    expect(played).toEqual([...urls(0, 1), ...urls(3, 5)]);
  });

  it("play holds and resumes a section run, never restarting it as the body", async () => {
    await renderCell(BOTH);
    await press("section");
    await press("playpause");
    expect(control("playpause")).toHaveAttribute("aria-label", "Resume speaking");
    await press("playpause");
    await endCurrentUnit();
    await endRun();
    expect(played).not.toContain(urls(0, 1)[0]);
    expect(played.at(-1)).toBe(urls(4, 5)[0]);
  });

  it("a finished cell's play speaks the body again from its first unit", async () => {
    await renderCell(BOTH);
    await press("section");
    await endRun();
    expect(control("playpause")).toHaveAttribute("data-speech", "heard");
    played.length = 0;
    await press("playpause");
    await endRun();
    expect(played).toEqual(urls(0, 3));
  });

  it("the 80/20 start is disabled without a section", async () => {
    await renderCell();
    expect(control("section")).toBeDisabled();
    await emitUtterance(KEY, "a-0", PLAIN);
    expect(control("section")).toBeDisabled();
    await press("playpause");
    await endRun();
    expect(played).toEqual([`blob:${PLAIN}`]);
  });

  it("the 80/20 start follows the answer under the cursor, not the newest one", async () => {
    await renderCell(BOTH);
    await press("playpause");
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

  it("the 80/20 start follows play in the row", async () => {
    await renderCell(BOTH);
    expect(control("playpause").nextElementSibling).toBe(control("section"));
    // The transport stays on the row until the player takes it.
    for (const name of ["prev-unit", "next-unit", "scrubber"]) {
      expect(control(name)).toBeInTheDocument();
    }
    expect(screen.getByTestId("speech-bar-rate-alpha")).toBeInTheDocument();
  });

  it("the starts are named for the part they speak", async () => {
    await renderCell(BOTH);
    for (const state of ["ready", "heard"]) {
      expect(control("playpause")).toHaveAttribute("data-speech", state);
      expect(control("playpause")).toHaveAccessibleName("Play answer body");
      expect(control("playpause")).toHaveAttribute("title", "Play answer body");
      expect(control("section")).toHaveAccessibleName("Play 80/20 section");
      expect(control("section")).toHaveAttribute("title", "Play 80/20 section");
      if (state === "ready") {
        await press("playpause");
        expect(control("playpause")).toHaveAccessibleName("Pause speaking");
        await endRun();
      }
    }
  });
});
