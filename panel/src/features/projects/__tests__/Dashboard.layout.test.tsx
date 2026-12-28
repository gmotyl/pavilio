/** Home inside the real shell, in real Chromium: the height chain and the corner menu button. */
import { fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { queryClient } from "../../../lib/query/queryClient";
import { preferences } from "../../../preferences/declarations";
import { __resetPreferenceStoreForTests, writePreference } from "../../../preferences/store";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import { FloatingActionProvider, Layout } from "../../shell/Layout";
import { __resetSessionStoreForTests } from "../../terminal/sessionStore";
import { TerminalDrawerProvider } from "../../terminal/useTerminalDrawer";
import { _resetForTests } from "../../terminal/useTerminalActivityChannel";
import Dashboard from "../Dashboard";
import { project, serve, session } from "./projectTile.fixtures";

vi.mock("../../shell/LeftSidebar", () => ({ default: () => null }));
vi.mock("../../shell/RightSidebar", () => ({ default: () => null }));

const names = (count: number) =>
  Array.from({ length: count }, (_, i) => `tailspin-${String(i + 1).padStart(2, "0")}`);

async function renderHome(count: number, width: number, height: number, at = "/") {
  serve(names(count).map((name) => session(`${name}-s`, name)), names(count).map(project));
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={[at]}>
        <FloatingActionProvider>
          <TerminalDrawerProvider>
            <Layout>
              <Dashboard />
            </Layout>
          </TerminalDrawerProvider>
        </FloatingActionProvider>
      </MemoryRouter>
    </Wrapper>,
    { viewport: width },
  );
  await page.viewport(width, height);
}

async function tiles() {
  await screen.findByTestId("project-tile-tailspin-01");
  return screen.getAllByTestId(/^project-tile-tailspin/);
}
const pageScroller = () => screen.getByTestId("layout-main").querySelector<HTMLElement>("[data-page-scroller]")!;
const scrolls = (el: HTMLElement) => el.scrollHeight > el.clientHeight;

beforeEach(() => {
  (globalThis as { __PAVILIO_PREFS__?: object }).__PAVILIO_PREFS__ = { version: 1 };
});
afterEach(() => {
  __resetSessionStoreForTests();
  __resetPreferenceStoreForTests();
  localStorage.clear();
  queryClient.clear();
  _resetForTests();
  vi.unstubAllGlobals();
});

it("puts the corner menu button and the tabs in one row on a phone", async () => {
  await renderHome(1, 390, 760);
  const menu = box(screen.getByTestId("sidebar-hamburger"));
  const tabs = box(screen.getByRole("tablist"));
  expect(tabs.left).toBeGreaterThanOrEqual(menu.right);
  expect(tabs.top).toBeLessThan(menu.top);
  expect(tabs.bottom).toBeGreaterThan(menu.bottom);
  expect(tabs.right).toBeLessThanOrEqual(390);
});

it("shows twelve tiles on a phone with nothing to scroll", async () => {
  await renderHome(12, 390, 760);
  const all = await tiles();
  expect(new Set(all.map((t) => box(t).left)).size).toBe(2);
  expect(box(all[0]).height).toBeGreaterThanOrEqual(84);
  expect(box(all[11]).bottom).toBeLessThanOrEqual(760);
  expect(scrolls(screen.getByRole("list"))).toBe(false);
  expect(scrolls(pageScroller())).toBe(false);
});

it.each([
  ["a phone", 390, 760, 30],
  ["a desktop", 1280, 720, 60],
])("scrolls only the list of tiles on %s, at 84 px rows", async (_, width, height, count) => {
  await renderHome(count, width, height);
  const all = await tiles();
  expect(box(all[0]).height).toBe(84);
  const list = screen.getByRole("list");
  expect(scrolls(list)).toBe(true);
  expect(box(list).bottom).toBe(height);
  expect(scrolls(pageScroller())).toBe(false);
});

it("fits the tiles under the bar and the tabs on a desktop", async () => {
  writePreference(preferences.leftSidebarExpanded, false);
  await renderHome(6, 1280, 720);
  const all = await tiles();
  expect(new Set(all.map((t) => box(t).left)).size).toBeGreaterThan(2);
  for (const t of all) {
    expect(box(t).width).toBeGreaterThanOrEqual(240);
    expect(box(t).height).toBe(150);
  }
  expect(scrolls(pageScroller())).toBe(false);
  // The menu button stays in the breadcrumb bar's row, clear of the tabs.
  expect(box(screen.getByRole("tablist")).top).toBeGreaterThanOrEqual(
    box(screen.getByTestId("sidebar-hamburger")).bottom,
  );
});

it("scrolls the Projects tab with the page and keeps the tabs in place", async () => {
  await renderHome(30, 390, 760, "/?tab=projects");
  await screen.findByTestId("dashboard-project-card-tailspin-01");
  const scroller = pageScroller();
  expect(scrolls(scroller)).toBe(true);
  const top = box(screen.getByRole("tablist")).top;
  scroller.scrollTop = 400;
  expect(box(screen.getByRole("tablist")).top).toBe(top);
  // The tiles start at the top again.
  fireEvent.click(screen.getByRole("tab", { name: "Tiles" }));
  await tiles();
  expect(scroller.scrollTop).toBe(0);
});
