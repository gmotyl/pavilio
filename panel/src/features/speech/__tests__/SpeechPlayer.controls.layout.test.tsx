/**
 * The player's controls in real Chromium against the shipped stylesheet: their
 * fit, their states and the underline's paint. Boxes and
 * computed styles are compared with each other.
 */
import { screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { box, isVisible, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import type { SpeechHost } from "../speechHostTypes";
import type { Utterance } from "../types";
import { emptyUtteranceQueue } from "../utteranceQueue";
import { PlayerHost, setRun } from "./playerHost.harness";

// Browser-mode mocks must keep every named export, so each spreads the original.
const cache = vi.hoisted(() => new Map<string, "warming" | "ready">());
vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  speechCacheState: (text: string) => cache.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));
vi.mock("../useSpeechHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useSpeechHost")>()),
  ...(await import("./playerHost.stub")).stubHostModule(),
}));
vi.mock("../useMediaSessionTransport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../useMediaSessionTransport")>()),
  useMediaSessionTransport: () => {},
}));

const KEY = "cell-a";
const UNITS = ["One.", "Two.", "Three.", "Four.", "Five."].map((text) => ({ text, chars: 5, source: text }));
const waiting: Utterance = { id: "a-2", sessionId: KEY, text: "Later.", at: 2 };

function speak(unitIndex: number, played: number[] = [], over: Partial<SpeechHost> = {}) {
  const progress = { unitIndex, unitTime: 0, unitDuration: 2 };
  const durations = new Map(played.map((index) => [index, 2]));
  const queue = { ...emptyUtteranceQueue, pending: [waiting, { ...waiting, id: "a-3" }] };
  setRun({
    speakingSessionId: KEY,
    unitsFor: () => UNITS,
    progressFor: () => progress,
    unitDurationsFor: () => durations,
    queueFor: () => queue,
    ...over,
  });
}

const renderPlayer = (viewport: number) =>
  renderAtWidth(
    <MemoryRouter>
      <PlayerHost sessionOf={() => ({ name: "A long terminal title ".repeat(5), project: "acme" })}>{null}</PlayerHost>
    </MemoryRouter>,
    { viewport },
  );
const player = () => screen.getByRole("group", { name: "Speech player" });
const line = () => player().firstElementChild as HTMLElement;
const control = (name: string | RegExp) => within(player()).getByRole("button", { name });
const blocks = () => [...player().querySelectorAll<HTMLElement>("[data-segment]")];
const ink = (el: Element) => getComputedStyle(el).color;
const ground = (el: Element) => getComputedStyle(el).backgroundColor;

beforeEach(() => cache.clear());
afterEach(() => setRun({}));

it("every control fits and takes the press", async () => {
  for (const width of [768, 1280]) {
    const view = await renderPlayer(width);
    speak(1);
    const own = box(player());
    expect(own.left).toBeGreaterThanOrEqual(0);
    expect(own.right).toBeLessThanOrEqual(width);
    expect(overflowsX(line()), `at ${width}px`).toBe(false);

    const controls = ["Previous sentence", "Pause", "Next sentence", /speed/].map(control);
    for (const button of controls) {
      const b = box(button);
      // The disc is 36px, in a 40px square of its own.
      const side = button.title === "Pause" ? 36 : 40;
      expect([b.width, b.height], `${button.title} at ${width}px`).toEqual([side, side]);
      expect(button.contains(document.elementFromPoint(b.left + side / 2, b.top + side / 2))).toBe(true);
    }
    const gaps = controls.slice(1).map((b, i) => box(b).left - box(controls[i]).right);
    [4, 4, 2].forEach((gap, i) => expect(gaps[i], `gap ${i} at ${width}px`).toBeCloseTo(gap, 1));

    // The title gives way, not the controls; the count is last.
    const label = box(control(/^Go to/));
    expect(label.width).toBeGreaterThan(26);
    expect(label.right).toBeLessThanOrEqual(box(controls[0]).left);
    const count = screen.getByText("+2");
    expect(isVisible(count)).toBe(true);
    expect(box(count).left).toBeGreaterThanOrEqual(box(controls[3]).right);
    expect(box(count).right).toBeLessThanOrEqual(own.right);
    view.unmount();
  }
});

it("a step at a dead end is dimmed, and next changes colour while it loads", async () => {
  await renderPlayer(1280);
  speak(0);
  const previous = control("Previous sentence");
  const idle = ink(control("Next sentence"));
  expect(Number(getComputedStyle(previous).opacity)).toBeLessThan(1);
  expect(ink(previous)).not.toBe(idle);

  cache.set("Two.", "warming");
  speak(0);
  const loading = control("Next sentence");
  await vi.waitFor(() => expect(ink(loading)).not.toBe(idle));
  expect(ink(loading)).not.toBe(ink(previous));
});

it("the underline is one unbroken line along the bottom edge, under the buttons", async () => {
  await renderPlayer(1280);
  for (const { text } of UNITS) cache.set(text, "ready");
  speak(0);
  const strip = blocks()[0].parentElement!;
  const inner = player().getBoundingClientRect();
  expect(box(strip).bottom).toBeCloseTo(inner.bottom - 1, 0);
  expect(box(strip).left).toBeCloseTo(inner.left + 1, 0);
  expect(box(strip).right).toBeCloseTo(inner.right - 1, 0);
  expect(box(strip).top).toBeGreaterThanOrEqual(box(control("Pause")).bottom);
  blocks().forEach((block, i, all) => {
    expect(box(block).height).toBeCloseTo(box(strip).height, 0);
    expect(getComputedStyle(block).cursor).not.toBe("pointer");
    if (i > 0) expect(box(block).left).toBeCloseTo(box(all[i - 1]).right, 0);
  });
});

it("each segment state has its own ground, played as ready", async () => {
  cache.set("Two.", "ready").set("Three.", "warming");
  await renderPlayer(1280);
  speak(0, [4]);
  expect(blocks().map((el) => el.dataset.segment)).toEqual(["playing", "ready", "warming", "cold", "played"]);
  const [playing, ready, warming, cold, played] = blocks().map(ground);
  expect(played).toBe(ready);

  // Each on its own token, resolved in place; cold has none, and is none of them.
  const probe = document.createElement("div");
  blocks()[0].parentElement!.append(probe);
  const token = (background: string) => {
    probe.style.background = background;
    return ground(probe);
  };
  const tokens = [
    token("var(--speech-seg)"),
    token("color-mix(in srgb, var(--speech-seg) 45%, transparent)"),
    token("var(--red)"),
  ];
  probe.remove();
  expect([playing, ready, warming]).toEqual(tokens);
  expect(new Set([...tokens, cold]).size).toBe(4);
});
