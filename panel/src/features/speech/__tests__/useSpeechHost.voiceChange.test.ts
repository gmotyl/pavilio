/**
 * What a voice change does to the unit lengths measured before it: they are
 * lengths of the old voice's audio, and the same answer in the new voice is
 * other audio. The real host, player and bar.
 */
import { act, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  elements,
  emitUtterance,
  endCurrentUnit,
  languageFor,
  played,
  resetSpeechHarness,
  response,
  selectSynth,
  settle,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => synthMock());
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { SpeechControlBar } from "../../terminal/SpeechControlBar";
import { type SpeechHost, useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

/** jsdom has no media engine, so a unit's length is whatever {@link loads} says. */
const lengths = new WeakMap<HTMLMediaElement, number>();
Object.defineProperty(HTMLMediaElement.prototype, "duration", {
  configurable: true,
  get(this: HTMLMediaElement): number {
    return lengths.get(this) ?? NaN;
  },
});
/** A new source starts at its beginning, as in a browser; jsdom keeps the old position. */
const nativeSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src")!;
Object.defineProperty(HTMLMediaElement.prototype, "src", {
  ...nativeSrc,
  set(this: HTMLMediaElement, value: string) {
    this.currentTime = 0;
    lengths.delete(this);
    nativeSrc.set!.call(this, value);
  },
});

const TEXT = response(3, "Answer");
const UNITS = unitsOf(TEXT);
let voice = "voice-one";
let host: SpeechHost;

function Harness() {
  host = useSpeechHost({ voiceFor: () => voice, languageFor, answerWaiting: storeAnswerWaiting });
  return createElement(SpeechControlBar, {
    sessionId: "cell-a",
    speech: host,
    answerOpen: false,
    onToggleAnswer: () => {},
    send: () => true,
  });
}

const element = (): HTMLMediaElement => elements[elements.length - 1];
/** The unit in the element loads and says how long it is. */
async function loads(seconds: number): Promise<void> {
  lengths.set(element(), seconds);
  await act(async () => {
    element().dispatchEvent(new Event("loadedmetadata"));
    await drain();
  });
}
const segments = (): (string | null)[] =>
  UNITS.map((_, index) =>
    screen.getByTestId(`speech-bar-segment-cell-a-${index}`).getAttribute("data-segment"),
  );

describe("useSpeechHost — unit lengths after a voice change", () => {
  beforeEach(async () => {
    resetSpeechHarness();
    // Nothing reads as cached, so a "played" block can only come from a length.
    selectSynth("simple", "never");
    voice = "voice-one";
    render(createElement(Harness));
    await emitUtterance("cell-a", "a-1", TEXT);
    await settle(() => host.onSpeak("cell-a"));
    await loads(20);
    await endCurrentUnit();
    await loads(20);
  });

  /** Plays the measured answer to its end. */
  async function playOut(): Promise<void> {
    await endCurrentUnit();
    await loads(20);
    await endCurrentUnit();
  }

  it("a replay in the new voice does not draw the units ahead of it as played", async () => {
    await playOut();
    voice = "voice-two";
    await settle(() => host.onSpeak("cell-a"));

    expect(segments()).toEqual(["playing", "cold", "cold"]);
  });

  it("seeking back into a unit not heard in the new voice starts it at its beginning", async () => {
    await playOut();
    voice = "voice-two";
    await settle(() => host.onJumpToUnit("cell-a", 1));
    await loads(12);
    element().currentTime = 4;
    await settle(() => host.onSeekBackward(10));

    expect(played.at(-1)).toBe(`blob:${UNITS[0]}`);
    expect(element().currentTime).toBe(0);
  });

  it("seeking back over a voice change mid-run does not land by the old voice's length", async () => {
    voice = "voice-two";
    element().currentTime = 4;
    await settle(() => host.onSeekBackward(10));

    expect(played.at(-1)).toBe(`blob:${UNITS[0]}`);
    expect(element().currentTime).toBe(0);
  });

  it("the same voice keeps the lengths, and seeks by them", async () => {
    element().currentTime = 4;
    await settle(() => host.onSeekBackward(10));

    expect(element().currentTime).toBe(14);
    expect([...host.unitDurationsFor("cell-a")]).toEqual([
      [0, 20],
      [1, 20],
    ]);
  });

  it("the same text in another cell starts measuring again", async () => {
    await emitUtterance("cell-b", "b-1", TEXT);
    // Both cells have played it once: only the cell measured last tells them apart.
    await settle(() => host.onSpeak("cell-b"));
    await settle(() => host.onSpeak("cell-a"));
    await loads(20);
    await settle(() => host.onSpeak("cell-b"));

    expect([...host.unitDurationsFor("cell-b")]).toEqual([]);
  });
});
