/**
 * The cell speech row's surface — its place in the cell's column, its seam,
 * its states — measured in real Chromium against the shipped
 * utilities. Relational like the row's other layout tests: boxes and computed
 * styles are compared with each other, never with literal sizes or colours.
 */
import { cleanup, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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

const { SpeechControlBar } = await import("../SpeechControlBar");

const KEY = "cell-a";
const unit = (i: number) => ({ text: `Unit ${i}.`, chars: 7, source: `Unit ${i}.` }) as never;
const waiting = (id: string) => ({ id, sessionId: KEY, text: id }) as unknown as Utterance;
const UNITS = [unit(1), unit(2), unit(3)];
const QUEUE = { ...emptyUtteranceQueue, current: waiting("u-1"), pending: [waiting("u-2")] };

type Over = {
  state?: "ready" | "empty";
  answerOpen?: boolean;
};

function bar(over: Over = {}) {
  const silent = over.state === "empty";
  const units = silent ? [] : (UNITS as never[]);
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
const style = (el: Element) => getComputedStyle(el);
const px = (value: string) => Number.parseFloat(value);
/** Whether a computed colour is fully transparent. */
const clear = (colour: string) => /^rgba\(.*,\s*0\)$/.test(colour) || colour === "transparent";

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
    for (const control of [byId("speech-bar-play"), eye()]) {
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
    const play = () => byId("speech-bar-play");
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
