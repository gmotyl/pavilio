import { render, type RenderResult } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { page } from "vitest/browser";

const VIEWPORT_HEIGHT = 900;

/** Probe URL on the Google Fonts host that `src/index.css` imports its faces from. */
export const FONT_STYLESHEET = "https://fonts.googleapis.com/css2?family=DM+Sans";

// Faces the panel renders: DM Sans is variable (300..700, both styles), JetBrains Mono ships 400/500/600.
const FACES = [
  '300 16px "DM Sans"',
  '400 16px "DM Sans"',
  '700 16px "DM Sans"',
  'italic 400 16px "DM Sans"',
  '400 16px "JetBrains Mono"',
  '500 16px "JetBrains Mono"',
  '600 16px "JetBrains Mono"',
];

function fontImports(hrefPrefix: string): CSSImportRule[] {
  return [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter((rule): rule is CSSImportRule => rule instanceof CSSImportRule && rule.href.startsWith(hrefPrefix));
}

// A stalled connection (captive portal, blackholed host) leaves the import pending for
// as long as TCP retries, which outlasts any test timeout; past this, measure in fallback fonts.
const FONT_SHEET_DEADLINE_MS = 4000;

/**
 * Web fonts change text metrics, so measure only once they are in. index.css pulls them
 * through a remote @import whose faces register only when it arrives; until then
 * `document.fonts.ready` resolves at once and text measures in a fallback font. Waits for
 * the import to settle (a refused or unresolvable host sets `styleSheet` at once, a stalled
 * one never does, hence the deadline), then loads the faces. Resolves false, without
 * throwing, when the sheet did not settle in time. `importPrefix` and `timeoutMs` are seams
 * for the harness's own test.
 */
export async function webFontsLoaded(
  opts: { importPrefix?: string; timeoutMs?: number } = {},
): Promise<boolean> {
  const { importPrefix = "https://fonts.googleapis.com/", timeoutMs = FONT_SHEET_DEADLINE_MS } = opts;
  const deadline = performance.now() + timeoutMs;
  while (fontImports(importPrefix).some((rule) => rule.styleSheet === null)) {
    if (performance.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // Offline no faces register and `load` resolves empty, so this does not need network.
  await Promise.all(FACES.map((font) => document.fonts.load(font, "Aa0")));
  await document.fonts.ready;
  return true;
}

/**
 * Renders `ui` in a real Chromium viewport `viewport` px wide. `container` pins the
 * subtree into a box of that width, for components whose layout follows their slot
 * rather than the window. Resolves once the web fonts are loaded, or their sheet missed
 * its deadline (text then measures in fallback fonts).
 */
export async function renderAtWidth(
  ui: ReactNode,
  opts: { viewport: number; container?: number },
): Promise<RenderResult> {
  await page.viewport(opts.viewport, VIEWPORT_HEIGHT);
  const tree = opts.container === undefined ? ui : createElement("div", { style: { width: opts.container } }, ui);
  const result = render(tree);
  await webFontsLoaded();
  return result;
}

export function box(el: Element): DOMRect {
  return el.getBoundingClientRect();
}

export function isVisible(el: Element): boolean {
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const { width, height } = box(el);
  return width > 0 && height > 0;
}

export function overflowsX(el: Element): boolean {
  return el.scrollWidth > el.clientWidth;
}
