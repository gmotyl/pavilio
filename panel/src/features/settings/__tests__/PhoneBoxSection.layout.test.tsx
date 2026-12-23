/** The section on a narrow phone, measured in real Chromium against the shipped stylesheet. */
import { screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import { PhoneBoxSection } from "../PhoneBoxSection";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps its controls inside the card's padding at 360 px", async () => {
  const status = { hasKey: true, hasPin: true, detectedHost: "192.0.2.1", lastSuccessAt: null, lastError: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/status") ? Response.json(status) : new Response("x"))));
  // The page's own padding, as in Settings.
  await renderAtWidth(<div className="p-6"><PhoneBoxSection /></div>, { viewport: 360 });
  await waitFor(() => screen.getByText("Saved"));

  const card = screen.getByTestId("phonebox-enabled").closest("div")!;
  const inner = box(card).right - parseFloat(getComputedStyle(card).paddingRight);
  for (const el of card.querySelectorAll("input, button")) expect(box(el).right).toBeLessThanOrEqual(inner);
});
