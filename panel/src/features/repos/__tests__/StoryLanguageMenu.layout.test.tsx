/** The language menu of real PR rows, in real Chromium: it and its pencil stay inside the page. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import ReposTab from "../ReposTab";
import { pr } from "./prFixtures";

vi.mock("../../realtime/useWebSocket", () => ({ useWebSocket: () => ({ lastMessage: null }) }));

const LONG = { cli: "opencode", model: "openrouter/anthropic/claude-sonnet-5-5-thinking-preview" };

/** With and without the checks glyph; 1 and 2 have no story yet, 3 and 4 have one. */
const ROWS = [
  pr({ number: 1 }),
  pr({ number: 2, checks: "pass" }),
  pr({ number: 3 }),
  pr({ number: 4, checks: "pass" }),
];

const globals = globalThis as { __PAVILIO_PREFS__?: Record<string, unknown> };

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  __resetPreferenceStoreForTests();
  stubFetch({
    "/api/prs": { prs: ROWS, unavailable: [] },
    "/api/files/index": () =>
      jsonResponse([3, 4].map((n) => ({ relativePath: `pavilio/qa/stories/pavilio-pr-${n}.md`, modified: 1 }))),
  });
  writePreference(preferences.reposPrFilter, { preset: "all", author: null, repo: null }, "pavilio");
  writePreference(preferences.projectRunAgents, { "pr.explain": LONG }, "pavilio");
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

/** The Code tab in the page's scroller with ProjectView's padding, beside a sidebar of `sidebar` px. */
async function renderRows(viewport: number, sidebar = 0) {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/project/pavilio/repos?view=prs"]}>
        <div data-testid="scroller" className="overflow-auto" style={{ marginLeft: sidebar, height: 880 }}>
          <div className="p-6">
            <ReposTab project="pavilio" repos={[{ name: "pavilio", path: ROWS[0]!.repoPath, present: true }]} />
          </div>
        </div>
      </MemoryRouter>
    </Wrapper>,
    { viewport },
  );
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Story" })).toHaveLength(2));
  expect(screen.getAllByRole("button", { name: "Explain" })).toHaveLength(2);
  return screen.getByTestId("scroller");
}

const half = (row: HTMLElement) => within(row).getByRole("button", { name: "Story language: English" });

describe("StoryLanguageMenu layout", () => {
  it.each([
    [1280, 260],
    [390, 0],
    [375, 0],
    [360, 0],
    [320, 0],
  ])("menu and pencil stay inside the page on every row: %ipx, sidebar %ipx", async (viewport, sidebar) => {
    const scroller = await renderRows(viewport, sidebar);
    const before = scroller.scrollWidth;
    const left = box(scroller).left;
    const right = left + scroller.clientWidth;
    for (const { number } of ROWS) {
      fireEvent.click(half(screen.getByTestId(`pr-row-pavilio#${number}`)));
      const menu = box(screen.getByRole("menu"));
      const pencil = box(screen.getByRole("menuitem", { name: "Edit Explain's agent" }));
      expect(menu.left, `row ${number}`).toBeGreaterThanOrEqual(left);
      expect(menu.right, `row ${number}`).toBeLessThanOrEqual(right);
      expect(pencil.right).toBeLessThanOrEqual(menu.right);
      // A long agent wraps beside the pencil instead of running under it.
      expect(box(screen.getByText(`${LONG.cli}, ${LONG.model}`)).right).toBeLessThanOrEqual(pencil.left);
      expect(scroller.scrollWidth, `row ${number}`).toBe(before);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    }
  });

  it("hangs leftwards from the half where it fits", async () => {
    await renderRows(1280);
    const row = screen.getByTestId("pr-row-pavilio#4");
    fireEvent.click(half(row));
    expect(box(screen.getByRole("menu")).right).toBeCloseTo(box(half(row)).right, 0);
  });

  it("Explain's own agent is in the accent colour, the default is not", async () => {
    await renderRows(390);
    const row = screen.getByTestId("pr-row-pavilio#1");
    fireEvent.click(half(row));
    const accent = document.createElement("i");
    accent.style.color = "var(--accent)";
    document.body.append(accent);
    const color = (el: Element) => getComputedStyle(el).color;
    expect(color(screen.getByText(/^opencode, /))).toBe(color(accent));

    writePreference(preferences.projectRunAgents, {}, "pavilio");
    expect(color(await screen.findByText("Default agent"))).not.toBe(color(accent));
    accent.remove();
  });
});
