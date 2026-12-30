/**
 * What the player's unit steps and underline say about a run whose audio is
 * still arriving, over a cache each test writes. What a press does to the voice
 * is in `SpeechPlayer.controls.test.tsx`; the paint, in the layout suite.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { clearPreference, writePreference } from "../../../preferences/store";
import type { SpeechHost } from "../speechHostTypes";
import { voiceForProject } from "../voices";
import { INERT_ANSWER_WAITING, PlayerHost, setRun } from "./playerHost.harness";
import { makeSpeech } from "./speech.harness";

type Cached = "cold" | "warming" | "ready";
/** Per unit text; `in` limits an entry to one voice, as the real cache's key does. */
const cache = vi.hoisted(() => new Map<string, { state: "warming" | "ready"; in?: string }>());
const pageAudio = vi.hoisted(() => new Map<string, Cached>());
const listeners = vi.hoisted(() => ({ speech: new Set<() => void>(), page: new Set<() => void>() }));
const subscribeTo = vi.hoisted(() => (set: Set<() => void>) => (listener: () => void) => {
  set.add(listener);
  return () => set.delete(listener);
});

vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  speechCacheState: (text: string, { voice }: { voice?: string } = {}): Cached => {
    const entry = cache.get(text);
    return entry && (entry.in ?? voice) === voice ? entry.state : "cold";
  },
  subscribeSpeechCache: subscribeTo(listeners.speech),
}));
vi.mock("../pageCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pageCache")>()),
  pageUnitState: (_key: string, unit: { text: string }) => pageAudio.get(unit.text),
  subscribePageCache: subscribeTo(listeners.page),
}));
vi.mock("../useSpeechHost", async () => (await import("./playerHost.stub")).stubHostModule());
vi.mock("../useMediaSessionTransport", () => ({ useMediaSessionTransport: () => {} }));
vi.mock("../useSpeechKeys", () => ({ useSpeechKeys: () => {} }));

const KEY = "cell-a";
const answerWaiting = { ...INERT_ANSWER_WAITING, transport: vi.fn() };
const UNITS = ["One.", "Two two.", "Three three three.", "Four."].map((text) => ({
  text,
  chars: text.length,
  source: text,
}));
const announce = () => act(() => [...listeners.speech, ...listeners.page].forEach((tell) => tell()));

/** A run with its playhead in `unitIndex`; `played` units have been measured. */
function speak(unitIndex: number | null, played: number[] = [], over: Partial<SpeechHost> = {}) {
  const progress = unitIndex === null ? null : { unitIndex, unitTime: 1, unitDuration: 3 };
  const durations = new Map(played.map((index) => [index, 2 + index]));
  const host = makeSpeech({
    speakingSessionId: KEY,
    unitsFor: () => UNITS,
    progressFor: () => progress,
    unitDurationsFor: () => durations,
    ...over,
  });
  setRun(host);
  return host;
}

const renderPlayer = () =>
  render(
    <MemoryRouter>
      <PlayerHost voiceFor={() => voiceForProject("acme")} answerWaiting={answerWaiting}>{null}</PlayerHost>
    </MemoryRouter>,
  );
const player = () => screen.getByRole("group", { name: "Speech player" });
const step = (name: string) => within(player()).getByRole("button", { name });
const next = () => step("Next sentence");
const blocks = () => [...player().querySelectorAll<HTMLElement>("[data-segment]")];
const states = () => blocks().map((el) => el.dataset.segment);

beforeEach(() => void renderPlayer());
afterEach(() => {
  setRun({});
  cache.clear();
  pageAudio.clear();
  clearPreference(preferences.speechVoiceByProject);
});

describe("the buffering underline", () => {
  it("has one equal block per unit, whatever is known of their lengths", () => {
    for (const played of [[], [0, 1]]) {
      speak(1, played);
      expect(blocks().map((el) => el.style.width)).toEqual(["25%", "25%", "25%", "25%"]);
    }
  });

  it("carries the five segment states", () => {
    cache.set("Two two.", { state: "ready" }).set("Three three three.", { state: "warming" });
    speak(0, [3]);
    expect(states()).toEqual(["playing", "ready", "warming", "played"]);
    cache.clear();
    announce();
    expect(states()).toEqual(["playing", "cold", "cold", "played"]);
  });

  it("played and playing win over what the cache says", () => {
    for (const { text } of UNITS) cache.set(text, { state: "warming" });
    speak(1, [0]);
    expect(states()).toEqual(["played", "playing", "warming", "warming"]);
    for (const { text } of UNITS) cache.set(text, { state: "ready" });
    speak(1, [0]);
    expect(states()).toEqual(["played", "playing", "ready", "ready"]);
  });

  it("settles block by block as audio lands, with no progress tick", () => {
    // `subscribeProgress` publishes nothing through a pause or a stall, while
    // synthesis goes on: the cache's own notification moves the blocks.
    for (const { text } of UNITS.slice(1, 3)) cache.set(text, { state: "warming" });
    speak(0);
    expect(states()).toEqual(["playing", "warming", "warming", "cold"]);
    cache.set("Two two.", { state: "ready" });
    announce();
    expect(states()).toEqual(["playing", "ready", "warming", "cold"]);
  });

  it("reads the cache in the source's voice, and again when that changes", () => {
    const emma = "en-US-EmmaMultilingualNeural";
    cache.set("Two two.", { state: "ready", in: emma });
    speak(0);
    expect(states()[1]).toBe("cold");
    act(() => writePreference(preferences.speechVoiceByProject, { acme: { edge: emma } }));
    expect(states()[1]).toBe("ready");
  });

  it("is a graphic, not a row of buttons: one named image, no tab stop, no press", () => {
    const host = speak(1);
    expect(blocks()[0].parentElement).toHaveAttribute("role", "img");
    expect(blocks()[0].parentElement).toHaveAccessibleName("Sentence 2 of 4");
    for (const block of blocks()) {
      for (const name of ["role", "tabindex", "aria-label"]) expect(block).not.toHaveAttribute(name);
      fireEvent.mouseDown(block, { clientX: 150 });
      fireEvent.mouseUp(block, { clientX: 200 });
      fireEvent.click(block);
    }
    for (const act of [host.onJumpToUnit, host.onPause, host.onResume, host.onSpeak]) {
      expect(act).not.toHaveBeenCalled();
    }
  });
});

it("a run waiting for its next unit looks stalled, and can still be held", () => {
  const host = speak(1, [], { stateFor: () => "stalled" });
  expect(step("Pause")).toHaveAttribute("data-speech", "stalled");
  fireEvent.click(step("Pause"));
  expect(host.onPause).toHaveBeenCalledExactlyOnceWith(KEY);
});

it("play/pause is a press of a cell's transport, and of no page's", () => {
  answerWaiting.transport.mockClear();
  speak(1, [], { speakingSessionId: "doc:acme/page.md" });
  fireEvent.click(step("Pause"));
  expect(answerWaiting.transport).not.toHaveBeenCalled();
  speak(1);
  fireEvent.click(step("Pause"));
  expect(answerWaiting.transport).toHaveBeenCalledExactlyOnceWith(KEY);
});

describe("the unit steps", () => {
  it("call the host for the source, and stop at the ends", () => {
    let host = speak(1);
    fireEvent.click(next());
    fireEvent.click(step("Previous sentence"));
    expect(host.onNextUnit).toHaveBeenCalledExactlyOnceWith(KEY);
    expect(host.onPrevUnit).toHaveBeenCalledExactlyOnceWith(KEY);
    host = speak(0);
    expect(step("Previous sentence")).toBeDisabled();
    expect(next()).toBeEnabled();
    speak(3);
    expect(step("Previous sentence")).toBeEnabled();
    expect(next()).toBeDisabled();
  });

  it("next is marked while the unit after the playhead loads, and still works", () => {
    const host = speak(0);
    expect(next()).not.toHaveAttribute("data-loading");
    cache.set("Two two.", { state: "warming" });
    announce();
    expect(next()).toHaveAttribute("data-loading", "true");
    expect(step("Previous sentence")).not.toHaveAttribute("data-loading");
    fireEvent.click(next());
    expect(host.onNextUnit).toHaveBeenCalledWith(KEY);
    cache.set("Two two.", { state: "ready" });
    announce();
    expect(next()).not.toHaveAttribute("data-loading");
  });

  it("no other unit marks next", () => {
    for (const { text } of [UNITS[0], UNITS[2], UNITS[3]]) cache.set(text, { state: "warming" });
    speak(0);
    expect(next()).not.toHaveAttribute("data-loading");
    speak(3);
    expect(next()).not.toHaveAttribute("data-loading");
  });

  it("a page's units are asked of the page cache", () => {
    speak(0, [], { speakingSessionId: "doc:acme/page.md" });
    expect(next()).not.toHaveAttribute("data-loading");
    pageAudio.set("Two two.", "warming");
    announce();
    expect(next()).toHaveAttribute("data-loading", "true");
  });

  it("the player leaves both caches when the run ends", () => {
    const before = [listeners.speech.size, listeners.page.size];
    speak(0);
    expect(listeners.speech.size).toBeGreaterThan(before[0]);
    expect(listeners.page.size).toBeGreaterThan(before[1]);
    setRun({});
    expect([listeners.speech.size, listeners.page.size]).toEqual(before);
  });
});
