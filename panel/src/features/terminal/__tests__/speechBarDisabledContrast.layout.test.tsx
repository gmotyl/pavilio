/**
 * A disabled control on the speech row has to be VISIBLE.
 *
 * The row's own rule says the transport is disabled rather than hidden before
 * the first answer, and says why in as many words: *"Disabled says **not yet**
 * where hiding said **never**."* That sentence has been false in the rendering
 * since the row was built. A disabled row button was `opacity: 0.32`, and
 * over the row's `#17171d` the glyph composites to `rgb(66,65,68)` — a contrast
 * ratio of 1.76:1 against its own background.
 *
 * Measured, not guessed. Greg reported the arrows "disappeared totally" on
 * mobile; at a 390x844 viewport on the live panel they were laid out exactly
 * where the desktop puts them — `x 65, w 44, display grid, visibility visible`,
 * row `scrollWidth === clientWidth`, nothing clipped — and disabled. A phone is
 * simply where 1.76:1 stops being a faint smudge and becomes nothing at all.
 *
 * So the floor is asserted here rather than left to the eye. WCAG 2.1 SC 1.4.11
 * asks **3:1** of a non-text UI component, which is the number this file pins.
 * Disabled still reads as disabled: the enabled glyph is 6.43:1, and the state
 * keeps its other two signals — no hover response, and `cursor: default`.
 *
 * ## What this proves
 *
 * Measured in real Chromium on the rendered row: the glyph's colour and
 * opacity on a disabled and an enabled control, and the row's ground, all as
 * the browser computes them. The composite is the one hand-done step — the
 * same blend the painter makes.
 */
import { cleanup, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderAtWidth } from "../../../test/layoutHarness";
import { makeSpeech } from "../../speech/__tests__/speech.harness";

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

const { SpeechControlBar } = await import("../SpeechControlBar");

/** WCAG 2.1 SC 1.4.11, non-text contrast. */
const UI_CONTRAST_FLOOR = 3;

type Rgb = [number, number, number];

const parseRgb = (value: string): Rgb => {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const parts = value.match(/[\d.]+/g);
  if (!parts || parts.length < 3) throw new Error(`not a colour: ${value}`);
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
};

/** WCAG relative luminance. */
const luminance = ([r, g, b]: Rgb): number => {
  const channel = (raw: number): number => {
    const c = raw / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** What the painter ends up with: the glyph's colour at its opacity, over the row. */
const composite = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)) as Rgb;

/**
 * A silent cell's row: its answer steps are disabled, its eye is enabled, and
 * both are plain row buttons in the secondary ink.
 */
async function renderControl(disabled: boolean): Promise<{ glyph: Rgb; row: Rgb; alpha: number }> {
  cleanup();
  await renderAtWidth(
    <SpeechControlBar
      sessionId="cell-a"
      answerOpen={false}
      onToggleAnswer={() => {}}
      send={() => true}
      speech={makeSpeech()}
    />,
    { viewport: 1280 },
  );
  const button = screen.getByTestId(disabled ? "speech-bar-previous-cell-a" : "speech-bar-eye-cell-a");
  expect((button as HTMLButtonElement).disabled).toBe(disabled);
  const buttonStyle = getComputedStyle(button);
  return {
    glyph: parseRgb(buttonStyle.color),
    row: parseRgb(getComputedStyle(screen.getByTestId("speech-bar-cell-a")).backgroundColor),
    alpha: Number(buttonStyle.opacity),
  };
}

describe("a disabled control on the speech row stays visible", () => {
  it("clears the non-text contrast floor against the row it sits on", async () => {
    const { glyph, row, alpha } = await renderControl(true);

    // The state IS dimmed — this is not a test that deletes the distinction.
    expect(alpha).toBeLessThan(1);

    const painted = composite(glyph, row, alpha);
    expect(contrast(painted, row)).toBeGreaterThanOrEqual(UI_CONTRAST_FLOOR);
  });

  it("still reads as weaker than an enabled control", async () => {
    const disabled = await renderControl(true);
    const enabled = await renderControl(false);

    // "Disabled says not yet" needs BOTH halves: legible, and legibly less.
    // Without this a fix could satisfy the floor by simply deleting the dim.
    const disabledContrast = contrast(
      composite(disabled.glyph, disabled.row, disabled.alpha),
      disabled.row,
    );
    const enabledContrast = contrast(
      composite(enabled.glyph, enabled.row, enabled.alpha),
      enabled.row,
    );
    expect(disabledContrast).toBeLessThan(enabledContrast * 0.75);
  });
});
