/**
 * The cell speech row's surface — its place in the cell's column, its seam,
 * its underline, its states — measured in real Chromium against the shipped
 * utilities. Relational like the row's other layout tests: boxes and computed
 * styles are compared with each other, never with literal sizes or colours.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { makeSpeech } from "../../speech/__tests__/speech.harness";
import type { Utterance } from "../../speech/types";
import { emptyUtteranceQueue } from "../../speech/utteranceQueue";
import { CONTROL_CENTRE_Y, CONTROL_SIZE, CONTROL_TOP } from "./bootLegend.fixture";

// Browser-mode mocks must keep every named export, so each spreads the original.
vi.mock("../terminalInstances", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../terminalInstances")>()),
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

const cacheByText = vi.hoisted(() => new Map<string, "cold" | "warming" | "ready">());
vi.mock("../../speech/synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/synth")>()),
  isSpeechSynthesized: () => false,
  speechCacheState: (text: string) => cacheByText.get(text) ?? "cold",
  subscribeSpeechCache: () => () => {},
}));

const { SpeechControlBar } = await import("../SpeechControlBar");

const KEY = "cell-a";
const unit = (i: number) => ({ text: `Unit ${i}.`, chars: 7, source: `Unit ${i}.` }) as never;
const waiting = (id: string) => ({ id, sessionId: KEY, text: id }) as unknown as Utterance;
const UNITS = [unit(1), unit(2), unit(3)];
const QUEUE = { ...emptyUtteranceQueue, current: waiting("u-1"), pending: [waiting("u-2")] };

type Over = {
  state?: "ready" | "empty" | "speaking";
  units?: never[];
  progress?: { unitIndex: number; unitTime: number; unitDuration: number } | null;
  durations?: ReadonlyMap<number, number>;
  answerOpen?: boolean;
};

function bar(over: Over = {}) {
  const silent = over.state === "empty";
  const units = over.units ?? (silent ? [] : (UNITS as never[]));
  const progress = over.progress === undefined ? null : over.progress;
  const durations = over.durations ?? new Map<number, number>();
  return (
    <SpeechControlBar
      sessionId={KEY}
      answerOpen={over.answerOpen ?? false}
      onToggleAnswer={() => {}}
      send={() => true}
      speech={makeSpeech({
        stateFor: () => over.state ?? "ready",
        queueFor: () => (silent ? emptyUtteranceQueue : QUEUE),
        unitsFor: () => units,
        progressFor: () => progress,
        unitDurationsFor: () => durations,
      })}
    />
  );
}

async function renderBar(viewport: number, over: Over = {}, container?: number) {
  cleanup();
  await renderAtWidth(bar(over), { viewport, container });
}

const root = () => screen.getByTestId(`speech-bar-${KEY}`);
const row = () => root().firstElementChild as HTMLElement;
const byId = (id: string) => screen.getByTestId(`${id}-${KEY}`);
const eye = () => byId("speech-bar-eye");
const segment = (i: number) => screen.getByTestId(`speech-bar-segment-${KEY}-${i}`);
const style = (el: Element) => getComputedStyle(el);
const px = (value: string) => Number.parseFloat(value);
/** Whether a computed colour is fully transparent. */
const clear = (colour: string) => /^rgba\(.*,\s*0\)$/.test(colour) || colour === "transparent";

afterEach(() => {
  cacheByText.clear();
});

describe("the cell speech row's surface (real browser)", () => {
  it("sits in flow above the content after it, never over it", async () => {
    cleanup();
    await renderAtWidth(
      <div style={{ display: "flex", flexDirection: "column" }}>
        {bar()}
        <div data-testid="after" style={{ height: 100 }} />
      </div>,
      { viewport: 1280 },
    );
    expect(["absolute", "fixed"]).not.toContain(style(root()).position);
    expect(box(screen.getByTestId("after")).top).toBeCloseTo(box(root()).bottom, 0);
  });

  it("paints the speech surface token", async () => {
    await renderBar(1280);
    const probe = document.createElement("div");
    probe.style.background = "var(--speech-surface)";
    document.body.append(probe);
    expect(style(root()).backgroundColor).toBe(style(probe).backgroundColor);
    probe.remove();
  });

  it("drops the hairline's colour with the pane open and keeps its width", async () => {
    await renderBar(1280);
    const closed = style(root());
    const closedHeight = box(root()).height;
    const width = px(closed.borderBottomWidth);
    expect(width).toBeGreaterThan(0);
    expect(clear(closed.borderBottomColor)).toBe(false);

    await renderBar(1280, { answerOpen: true });
    const open = style(root());
    expect(px(open.borderBottomWidth)).toBe(width);
    expect(clear(open.borderBottomColor)).toBe(true);
    expect(box(root()).height).toBe(closedHeight);
  });

  it("is its padding plus one control tall, with the hairline below the row", async () => {
    // The boot legend's leaders reason from this: a control centred in the row
    // sits at half the row's height, and the bar's hairline is not inside it.
    await renderBar(1280);
    const r = style(row());
    expect(box(row()).height).toBeCloseTo(px(r.paddingTop) + box(eye()).height + px(r.paddingBottom), 1);
    const centre = box(eye()).top + box(eye()).height / 2 - box(row()).top;
    expect(centre).toBeCloseTo(box(row()).height / 2, 1);
    expect(box(root()).height).toBeCloseTo(box(row()).height + px(style(root()).borderBottomWidth), 1);
  });

  it("places its controls where the boot legend's fixture says they are", async () => {
    // BootLegend.test.tsx stubs the play and eye rects from these constants
    // (jsdom lays nothing out); this ties the stub to the measured row.
    await renderBar(1280);
    for (const control of [byId("speech-bar-playpause"), eye()]) {
      const b = box(control);
      const top = b.top - box(root()).top;
      expect(top).toBeCloseTo(CONTROL_TOP, 1);
      expect(b.height).toBeCloseTo(CONTROL_SIZE, 1);
      expect(b.width).toBeCloseTo(CONTROL_SIZE, 1);
      expect(top + b.height / 2).toBeCloseTo(CONTROL_CENTRE_Y, 1);
    }
  });

  it("keeps its height across the first answer, and nothing in the line outgrows it", async () => {
    for (const over of [{ state: "empty" }, {}] as Over[]) {
      await renderBar(1280, over);
      const content = box(row()).height - px(style(row()).paddingTop) - px(style(row()).paddingBottom);
      expect(style(row()).flexWrap).toBe("nowrap");
      for (const child of Array.from(row().children)) {
        expect(box(child).height).toBeLessThanOrEqual(content + 0.5);
      }
    }
    await renderBar(1280, { state: "empty" });
    const silent = box(row()).height;
    await renderBar(1280);
    expect(box(row()).height).toBe(silent);
  });

  it("fits a narrow tile before the first answer as it does after", async () => {
    for (const tile of [424, 380, 350, 320]) {
      await renderBar(1920, { state: "empty" }, tile);
      expect(overflowsX(row()), `silent row overflows a ${tile}px tile`).toBe(false);
      const r = box(row());
      expect(box(eye()).right).toBeLessThanOrEqual(r.right + 0.5);
    }
  });

  it("paints each segment state on its own ground, played as ready", async () => {
    const units = [unit(1), unit(2), unit(3), unit(4), unit(5)] as never[];
    cacheByText.set("Unit 2.", "ready");
    cacheByText.set("Unit 3.", "warming");
    await renderBar(1280, {
      state: "speaking",
      units,
      progress: { unitIndex: 0, unitTime: 0, unitDuration: 4 },
      durations: new Map([[4, 2]]),
    });
    const ground = (i: number) => style(segment(i)).backgroundColor;
    expect([0, 1, 2, 3, 4].map((i) => segment(i).dataset.segment)).toEqual([
      "playing",
      "ready",
      "warming",
      "cold",
      "played",
    ]);
    const [playing, ready, warm, cold, played] = [0, 1, 2, 3, 4].map(ground);
    expect(new Set([playing, ready, warm, cold]).size).toBe(4);
    expect(played).toBe(ready);

    // Each state on its own token, resolved in place: playing is the full
    // segment green, ready/played a softer mix of it, warming the red. Cold has
    // no token; it is pinned by being none of them.
    const probe = (background: string) => {
      const el = document.createElement("div");
      el.style.background = background;
      segment(0).parentElement!.append(el);
      const colour = style(el).backgroundColor;
      el.remove();
      return colour;
    };
    const full = probe("var(--speech-seg)");
    const soft = probe("color-mix(in srgb, var(--speech-seg) 45%, transparent)");
    const red = probe("var(--red)");
    expect(playing).toBe(full);
    expect(ready).toBe(soft);
    expect(played).toBe(soft);
    expect(warm).toBe(red);
    expect([full, soft, red]).not.toContain(cold);
  });

  it("draws a buffered underline as one unbroken line beneath the buttons", async () => {
    for (const u of UNITS) cacheByText.set((u as unknown as { text: string }).text, "ready");
    await renderBar(1280);
    const strip = byId("speech-bar-scrubber");
    const blocks = [0, 1, 2].map(segment);
    expect(box(blocks[0]).left).toBeCloseTo(box(strip).left, 0);
    expect(box(blocks[2]).right).toBeCloseTo(box(strip).right, 0);
    for (let i = 1; i < blocks.length; i += 1) expect(box(blocks[i]).left).toBeCloseTo(box(blocks[i - 1]).right, 0);
    for (const block of blocks) {
      expect(box(block).height).toBeCloseTo(box(strip).height, 0);
      expect(px(style(block).borderTopLeftRadius)).toBe(0);
      // A read-out, not a control: no pointer cursor invites a press.
      expect(style(block).cursor).not.toBe("pointer");
    }
    const lowest = Math.max(...Array.from(row().querySelectorAll("button")).map((b) => box(b).bottom));
    expect(box(strip).top).toBeGreaterThanOrEqual(lowest);
  });

  it("lifts a launcher pill under the pointer", async () => {
    await renderBar(1280, { state: "empty" });
    const pill = screen.getAllByTestId(new RegExp(`^speech-bar-launch-${KEY}-\\d+$`))[0];
    const rest = style(pill).backgroundColor;
    await userEvent.hover(pill);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(style(pill).backgroundColor).not.toBe(rest);
    await userEvent.unhover(pill);
  });

  it("stops the play button's pulse under reduced motion", async () => {
    await renderBar(1280);
    const play = () => byId("speech-bar-playpause");
    expect(play().dataset.pulse).toBe("1");
    expect(style(play()).animationName).not.toBe("none");
    // The Playwright provider's CDP session; its type is not augmented here.
    const session = cdp() as unknown as { send(method: string, params: object): Promise<unknown> };
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      await renderBar(1280);
      expect(play().dataset.pulse).toBe("1");
      expect(style(play()).animationName).toBe("none");
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
});
