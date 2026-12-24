/** The PR filter bar and rows, in the PRs view and in the Review view's switcher, measured in real Chromium against the shipped stylesheet. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { cdp, userEvent } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import ReposTab from "../ReposTab";
import { ME, pr } from "./prFixtures";

// Opening a PR mounts its description, which needs the speech host (PrDescription.test).
vi.mock("../PrDescription", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../PrDescription")>()),
  default: () => null,
}));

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

async function renderTab(viewport: number, container: number, view: "prs" | "review") {
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <MemoryRouter initialEntries={[`/project/shop/repos?view=${view}`]}>
        <ReposTab project="shop" repos={REPOS} />
      </MemoryRouter>
    </Wrapper>,
    { viewport, container },
  );
}

async function filterBar() {
  await waitFor(() => expect(rows()).toHaveLength(2));
  const group = screen.getByRole("group", { name: "Filter pull requests" });
  const field = within(group).getByRole("textbox");
  const others = [...group.querySelectorAll<HTMLElement>(".prf-chip, select")];
  return { group, field, others };
}

async function renderPane(viewport: number, container: number) {
  await renderTab(viewport, container, "prs");
  return filterBar();
}

async function openSwitcher(viewport: number, container: number) {
  await renderTab(viewport, container, "review");
  await userEvent.click(screen.getByTestId("pr-switcher"));
  const pop = screen.getByRole("dialog", { name: "Pick a pull request" });
  return { ...(await filterBar()), pop, tab: screen.getByTestId("repos-tab") };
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

it.each([390, 1400])("the switcher in a 390px pane of a %ipx window: inside the tab, tall field, no horizontal scroll", async (viewport) => {
  const { group, field, others, pop, tab } = await openSwitcher(viewport, 390);
  expect(box(field).height).toBe(40);
  expect(getComputedStyle(field).fontSize).toBe("16px");
  expectOrder(group, field, others);

  const list = pop.querySelector(".rv-sw-list") as HTMLElement;
  const expectInside = () => {
    expect(box(pop).left).toBeGreaterThanOrEqual(box(tab).left);
    expect(box(pop).right).toBeLessThanOrEqual(box(tab).right);
    for (const el of [pop, list, tab]) expect(overflowsX(el)).toBe(false);
    // Focusing the field must not have scrolled anything sideways either.
    expect(window.scrollX).toBe(0);
  };
  expectInside();
  await userEvent.fill(field, "shop-402");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toHaveTextContent(`feature/SHOP-402-${LONG}`);
  expectInside();
  await userEvent.fill(field, "9999");
  expect(rows).toThrow();
  expectInside();
});

it("the switcher in a 1100px pane keeps the compact field on its own line", async () => {
  const { group, field, others } = await openSwitcher(1100, 1100);
  expect(box(field).height).toBe(34);
  expect(getComputedStyle(field).fontSize).toBe("13.5px");
  expectOrder(group, field, others);
});

it("real key presses drive the switcher from its field", async () => {
  const { field } = await openSwitcher(1100, 1100);
  const trigger = screen.getByTestId("pr-switcher");
  const popover = () => screen.queryByRole("dialog", { name: "Pick a pull request" });
  // The cursor is already in the field.
  await userEvent.keyboard("249");
  expect(field).toHaveValue("249");
  await userEvent.keyboard("{Escape}");
  expect(field).toHaveValue("");
  expect(popover()).toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  expect(popover()).toBeNull();
  expect(trigger).toHaveFocus();

  await userEvent.click(trigger);
  await userEvent.keyboard("249{Enter}");
  // The press must not go on to click the trigger it moved focus to.
  expect(popover()).toBeNull();
  expect(trigger).toHaveFocus();
  // The router applies the URL in a transition, after the popover has closed.
  await waitFor(() => expect(trigger).toHaveTextContent("#249 Faster gallery"));
});

it("a wide bar on a touch screen has 16px text in a field of the same height", async () => {
  const session = cdp() as unknown as { send(method: string, params: object): Promise<unknown> };
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  try {
    await waitFor(() => expect(matchMedia("(pointer: coarse)").matches).toBe(true));
    const { field } = await renderPane(1100, 1100);
    expect(getComputedStyle(field).fontSize).toBe("16px");
    expect(box(field).height).toBe(34);
  } finally {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  }
});

it("the status region takes no room while there are rows", async () => {
  await renderPane(1100, 1100);
  expect(box(screen.getByRole("status")).height).toBe(0);
  expect(box(screen.getByRole("status").parentElement as HTMLElement).height).toBe(0);
});
