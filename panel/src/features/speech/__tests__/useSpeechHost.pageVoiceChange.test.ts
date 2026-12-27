/**
 * Unit lengths of a page over a voice change. A page's cached units are played
 * as they were made, whatever the voice does after, so their lengths stay
 * true; a unit the page cache does not hold is made again in the new voice.
 * The real page cache, over a stub of the panel server's routes.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  drain,
  elements,
  languageFor,
  played,
  resetSpeechHarness,
  response,
  setVoiceLanguage,
  synth,
  synthMock,
  unitsOf,
  useWebSocketMock,
} from "./speech.harness";

vi.mock("../synth", () => ({ ...synthMock(), resetSpeechCache: () => {} }));
vi.mock("../../realtime/useWebSocket", () => useWebSocketMock());

import { docSpeechKey } from "../docKey";
import { __resetPageCacheForTests, clearPage, wipeCache } from "../pageCache";
import { type SpeechHost, useSpeechHost } from "../useSpeechHost";
import { storeAnswerWaiting } from "./answerWaitingPort";

/** jsdom has no media engine: a unit's length is what {@link loads} says, and a new source rewinds. */
const lengths = new WeakMap<HTMLMediaElement, number>();
Object.defineProperty(HTMLMediaElement.prototype, "duration", {
  configurable: true,
  get(this: HTMLMediaElement): number {
    return lengths.get(this) ?? NaN;
  },
});
const nativeSrc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src")!;
Object.defineProperty(HTMLMediaElement.prototype, "src", {
  ...nativeSrc,
  set(this: HTMLMediaElement, value: string) {
    this.currentTime = 0;
    lengths.delete(this);
    nativeSrc.set!.call(this, value);
  },
});

const PAGE = docSpeechKey("p/wiki/page.md");
const BASE = "/api/speech/page-cache";
const TEXT = response(3, "Page");
const UNITS = unitsOf(TEXT);

let voice = "voice-one";
/** Whether the server refuses every upload of the first unit it is sent. */
let refusesFirstUnit = false;

/** Body readers resolve on microtasks, as the host suites settle on them. */
const reply = (status: number, body?: unknown): Response =>
  ({
    ok: status < 300,
    status,
    headers: new Headers({ "x-cache-epoch": "boot.0.0" }),
    json: async () => body,
    arrayBuffer: async () => (body instanceof ArrayBuffer ? body : new ArrayBuffer(0)),
  }) as Response;

/** The page-cache routes over one page's units in memory. */
function stubServer(): void {
  const disk = new Map<string, ArrayBuffer>();
  let firstSent: string | undefined;
  global.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.startsWith(BASE)) return reply(200, { utterances: [] });
    const unit = url.slice(BASE.length + 1).split("/")[1];
    switch (init?.method ?? "GET") {
      case "PUT":
        firstSent ??= unit;
        if (refusesFirstUnit && unit === firstSent) return reply(503);
        disk.set(unit, (init?.body as ArrayBuffer).slice(0));
        return reply(204);
      case "DELETE":
        disk.clear();
        return reply(200, { pages: 1, units: 0, bytes: 0 });
      case "POST":
        return reply(200, { removed: 0 });
      default:
        if (unit !== undefined) return disk.has(unit) ? reply(200, disk.get(unit)) : reply(404);
        return reply(200, {
          units: [...disk].map(([hash, bytes]) => ({ hash, bytes: bytes.byteLength })),
          seq: disk.size,
        });
    }
  }) as unknown as typeof fetch;
}

/** Runs it and settles, real tasks included: a hash resolves on a task. */
async function run(action: () => unknown): Promise<void> {
  await act(async () => {
    await action();
    for (let round = 0; round < 10; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await drain();
    }
  });
}

const element = (): HTMLMediaElement => elements[elements.length - 1];
const loads = (seconds: number): Promise<void> =>
  run(() => {
    lengths.set(element(), seconds);
    element().dispatchEvent(new Event("loadedmetadata"));
  });

describe("useSpeechHost — a page's unit lengths after a voice change", () => {
  let host: () => SpeechHost;

  beforeEach(() => {
    resetSpeechHarness();
    __resetPageCacheForTests();
    voice = "voice-one";
    refusesFirstUnit = false;
    stubServer();
    const { result } = renderHook(() =>
      useSpeechHost({ voiceFor: () => voice, languageFor, answerWaiting: storeAnswerWaiting }),
    );
    host = () => result.current;
  });

  const play = (startUnit = 0, text = TEXT): Promise<void> =>
    run(() => host().speakDocument({ key: PAGE, text, startUnit }));
  /** Plays the whole page, every unit twenty seconds long. */
  async function playMeasured(): Promise<void> {
    await play();
    for (const _unit of UNITS) {
      await loads(20);
      await run(() => element().dispatchEvent(new Event("ended")));
    }
  }
  const measured = (): number[] => [...host().unitDurationsFor(PAGE).keys()];
  /** Four seconds into the unit playing, ten seconds back. */
  async function seekBack(): Promise<void> {
    element().currentTime = 4;
    await run(() => host().onSeekBackward(10));
  }

  it("keeps the lengths of cached units, and seeks back by them", async () => {
    await playMeasured();
    voice = "voice-two";
    const requests = synth.requests.length;
    await play(1);
    await seekBack();

    // The old voice's bytes, so the old voice's length.
    expect(synth.requests).toHaveLength(requests);
    expect(played.at(-1)).toBe(`blob:${UNITS[0]}`);
    expect(element().currentTime).toBe(14);
    expect(measured()).toEqual([0, 1, 2]);
  });

  it("a seek over a voice change made mid-run lands by the cached unit's length", async () => {
    await play();
    await loads(20);
    await run(() => element().dispatchEvent(new Event("ended")));
    voice = "voice-two";
    await seekBack();

    expect(element().currentTime).toBe(14);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["cleared", () => clearPage(PAGE)],
    ["wiped", () => wipeCache()],
  ])("drops them once the page's cache was %s", async (_label, empty) => {
    await playMeasured();
    await run(empty);
    voice = "voice-two";
    await play(1);
    expect(measured()).toEqual([]);

    await seekBack();
    expect(synth.requests.at(-1)?.voice).toBe("voice-two");
    expect(element().currentTime).toBe(0);
  });

  it("drops only the length of a unit whose upload failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    refusesFirstUnit = true;
    await playMeasured();
    voice = "voice-two";
    await play(1);

    expect(measured()).toEqual([1, 2]);
    await seekBack();
    expect(element().currentTime).toBe(0);
  });

  it("keeps them when the voice's language changed, and seeks back by them", async () => {
    await playMeasured();
    voice = "voice-two";
    setVoiceLanguage("pl");
    await play(1);
    expect(host().unitsFor(PAGE).map((unit) => unit.lang)).toEqual(["pl", "pl", "pl"]);
    expect(measured()).toEqual([0, 1, 2]);

    await seekBack();
    expect(played.at(-1)).toBe(`blob:${UNITS[0]}`);
    expect(element().currentTime).toBe(14);
  });

  it("drops them when the language changed after the cache was cleared", async () => {
    await playMeasured();
    await run(() => clearPage(PAGE));
    voice = "voice-two";
    setVoiceLanguage("pl");
    await play(1);
    expect(measured()).toEqual([]);

    await seekBack();
    expect(synth.requests.at(-1)?.voice).toBe("voice-two");
    expect(element().currentTime).toBe(0);
  });

  it("drops them all when the new language words a unit differently", async () => {
    const text = `${TEXT}\n\n\`\`\`js\nconst a = 1;\nconst b = 2;\n\`\`\``;
    await play(0, text);
    await loads(20);
    const before = host().unitsFor(PAGE).map((unit) => unit.text);
    voice = "voice-two";
    setVoiceLanguage("pl");
    await play(0, text);

    expect(host().unitsFor(PAGE).map((unit) => unit.text)).not.toEqual(before);
    expect(measured()).toEqual([]);
  });

  it("drops them all when the page was edited", async () => {
    await playMeasured();
    voice = "voice-two";
    await play(0, `${TEXT}\n\n${response(1, "Added")}`);
    expect(measured()).toEqual([]);
  });
});
