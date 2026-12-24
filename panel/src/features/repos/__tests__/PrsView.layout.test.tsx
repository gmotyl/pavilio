/** The PRs view's filter bar and rows, measured in real Chromium against the shipped stylesheet. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import ReposTab from "../ReposTab";
import { ME, pr } from "./prFixtures";

// No hyphens: a browser breaks lines at those by itself.
const LONG = "a_very_long_unbroken_name_that_is_wider_than_a_phone_screen_on_its_own";
const REPOS = ["shop-web", `shop-${LONG}`].map((name) => ({ name, path: `/srv/${name}`, present: true }));
// Asked of the viewer, so the default filter (Review requested) lists them.
const PRS = [
  pr({ repo: "shop-web", number: 251, title: `Rename ${LONG}`, author: "anna-k", reviewers: [ME] }),
  pr({ repo: "shop-web", number: 249, title: "Faster gallery", author: "tom-w", head: `feature/SHOP-402-${LONG}`, reviewers: [ME] }),
];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => Response.json(String(url).startsWith("/api/prs") ? { prs: PRS, unavailable: [] } : [])),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const rows = () => within(screen.getByRole("listbox", { name: "Open pull requests" })).getAllByRole("option");

async function renderPane(viewport: number, container: number) {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={["/project/shop/repos?view=prs"]}>
        <ReposTab project="shop" repos={REPOS} />
      </MemoryRouter>
    </Wrapper>,
    { viewport, container },
  );
  await waitFor(() => expect(rows()).toHaveLength(2));
  const group = screen.getByRole("group", { name: "Filter pull requests" });
  const field = within(group).getByRole("textbox");
  const others = [...group.querySelectorAll<HTMLElement>(".prf-chip, select")];
  return { group, field, others };
}

/** The field has the bar's whole first line; presets, repo and author follow in reading order below. */
function expectOrder(group: HTMLElement, field: HTMLElement, others: HTMLElement[]) {
  const pad = parseFloat(getComputedStyle(group).paddingLeft);
  expect(box(field).width).toBeCloseTo(box(group).width - 2 * pad, 0);
  expect(others).toHaveLength(5);
  others.reduce<DOMRect | null>((prev, el) => {
    const b = box(el);
    expect(b.top).toBeGreaterThanOrEqual(box(field).bottom);
    if (prev) expect(b.top >= prev.bottom || b.left >= prev.right).toBe(true);
    return b;
  }, null);
}

// A narrow pane in a wide window gets the phone sizes too: the pane decides, not the window.
it.each([390, 1400])("a 390px pane in a %ipx window: tall field, same order, no horizontal scroll", async (viewport) => {
  const { group, field, others } = await renderPane(viewport, 390);
  expect(box(field).height).toBe(40);
  expect(getComputedStyle(field).fontSize).toBe("16px");
  expectOrder(group, field, others);

  const view = screen.getByTestId("prs-view");
  expect(overflowsX(view)).toBe(false);
  // The long branch name is shown, and wraps.
  fireEvent.change(field, { target: { value: "shop-402" } });
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent(`feature/SHOP-402-${LONG}`);
  expect(overflowsX(view)).toBe(false);
  fireEvent.change(field, { target: { value: "9999" } });
  expect(overflowsX(view)).toBe(false);
});

it("a 1100px pane keeps the compact field on its own line", async () => {
  const { group, field, others } = await renderPane(1100, 1100);
  expect(box(field).height).toBe(34);
  expect(getComputedStyle(field).fontSize).toBe("13.5px");
  expectOrder(group, field, others);
  // Everything else fits on the second line.
  expect(new Set(others.map((el) => Math.round(box(el).top + box(el).height / 2))).size).toBe(1);
});
