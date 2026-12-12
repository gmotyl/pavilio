import { render, type RenderResult } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { page } from "vitest/browser";

const VIEWPORT_HEIGHT = 900;

/**
 * Renders `ui` in a real Chromium viewport `viewport` px wide. `container` pins the
 * subtree into a box of that width, for components whose layout follows their slot
 * rather than the window.
 */
export async function renderAtWidth(
  ui: ReactNode,
  opts: { viewport: number; container?: number },
): Promise<RenderResult> {
  await page.viewport(opts.viewport, VIEWPORT_HEIGHT);
  const tree = opts.container === undefined ? ui : createElement("div", { style: { width: opts.container } }, ui);
  return render(tree);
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
