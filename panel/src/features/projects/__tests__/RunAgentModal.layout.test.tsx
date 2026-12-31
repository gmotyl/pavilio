/** The agent window's boxes in real Chromium: the phone width, a long model name, a low viewport. */
import { fireEvent, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { RunAgentModal } from "../RunAgentModal";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

const GUTTER = 16;
const LONG_MODEL = "m".repeat(70);

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  writePreference(preferences.projectDefaultAgent, { cli: "claude", model: LONG_MODEL }, "pavilio");
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
});

const open = (viewport: number) =>
  renderAtWidth(<RunAgentModal project="pavilio" button="todo.grill" onClose={() => {}} />, { viewport });
const dialog = () => screen.getByRole("dialog");

describe("RunAgentModal layout", () => {
  it("stacks the fields at 390px and keeps the gutter", async () => {
    await open(390);
    fireEvent.click(screen.getByRole("button", { name: "claude" }));
    for (const name of ["Model", "Effort"]) {
      const label = box(screen.getByText(name));
      const control = box(screen.getByLabelText(name));
      expect(control.top).toBeGreaterThanOrEqual(label.bottom);
      expect(control.left).toBeCloseTo(label.left, 0);
    }
    expect(box(dialog()).left).toBeCloseTo(GUTTER, 0);
    expect(box(dialog()).right).toBeCloseTo(390 - GUTTER, 0);
  });

  it.each([390, 1280])("wraps a long model name on the Now line at %ipx", async (viewport) => {
    await open(viewport);
    const summary = screen.getByText(`claude, ${LONG_MODEL}`);
    expect(box(summary).right).toBeLessThanOrEqual(box(dialog()).right - GUTTER);
    expect(overflowsX(dialog())).toBe(false);
  });

  it("scrolls inside a low viewport", async () => {
    await open(390);
    fireEvent.click(screen.getByRole("button", { name: "claude" }));
    await page.viewport(390, 260);
    expect(box(dialog()).top).toBeGreaterThanOrEqual(GUTTER);
    expect(box(dialog()).bottom).toBeLessThanOrEqual(260 - GUTTER);

    dialog().scrollTop = dialog().scrollHeight;
    expect(box(screen.getByRole("button", { name: "Save" })).bottom).toBeLessThanOrEqual(box(dialog()).bottom);
    dialog().scrollTop = 0;
    expect(box(screen.getByRole("heading")).top).toBeGreaterThanOrEqual(box(dialog()).top);
  });
});
