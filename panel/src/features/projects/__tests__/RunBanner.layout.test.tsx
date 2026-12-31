/** The run banner in real Chromium: pencils joined to their buttons, nothing wider than a phone. */
import { screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { RunBanner } from "../RunBanner";

beforeEach(() => {
  (globalThis as { __PAVILIO_PREFS__?: object }).__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal("fetch", vi.fn(async () => new Response('{"ok":true}')));
});
afterEach(() => {
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

it.each([
  ["expanded", true, 2],
  ["collapsed", false, 2],
  ["done", true, 0],
])("fits a phone with pencils joined to their buttons: %s", async (_, expanded, remaining) => {
  const agent = { cli: "opencode", model: `openai/${"gpt-6.1-sol-".repeat(6)}`, effort: "high" };
  writePreference(preferences.projectDefaultAgent, agent, "pavilio");
  writePreference(preferences.projectRunAgents, { "plan.archive": { ...agent, cli: "gone" } }, "pavilio");
  writePreference(preferences.plansBannerExpanded, expanded);
  await renderAtWidth(
    <MemoryRouter>
      <RunBanner
        status={{ changeId: "live-change", total: 6, remaining }}
        project="pavilio"
        path="projects/pavilio/tasks.md"
        onRun={vi.fn()}
        onArchive={vi.fn()}
      />
    </MemoryRouter>,
    { viewport: 390, container: 358 },
  );

  const banner = document.querySelector(".run-banner")!;
  expect(overflowsX(banner)).toBe(false);
  for (const name of remaining ? ["run", "archive"] : ["archive"]) {
    const button = box(screen.getByTestId(`run-banner-${name}`));
    const pencil = box(screen.getByTestId(`agent-pencil-plan.${name}`));
    expect(pencil.left).toBeCloseTo(button.right, 0);
    expect(pencil.height).toBeCloseTo(button.height, 0);
    expect(pencil.right).toBeLessThanOrEqual(box(banner).right);
  }
});
