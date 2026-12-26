/** The tiles measured in real Chromium against the shipped stylesheet. */
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cdp } from "vitest/browser";
import { queryClient } from "../../../lib/query/queryClient";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { box, overflowsX, renderAtWidth } from "../../../test/layoutHarness";
import { __resetSessionStoreForTests } from "../../terminal/sessionStore";
import { _resetForTests } from "../../terminal/useTerminalActivityChannel";
import { ProjectTiles } from "../ProjectTiles";
import { project, publish, serve, session } from "./projectTile.fixtures";

const names = (count: number) =>
  Array.from({ length: count }, (_, i) => `tailspin-${String(i + 1).padStart(2, "0")}`);

/** `count` one-session projects in a box as high as a 760 px phone leaves under the tab row. */
async function renderTiles(count: number, { viewport = 390, height = 708 } = {}) {
  serve(names(count).map((name) => session(`${name}-s`, name)), names(count).map(project));
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <div className="flex flex-col" style={{ height }}>
        <ProjectTiles onOpen={() => {}} onGoToProjects={() => {}} />
      </div>
    </Wrapper>,
    { viewport },
  );
  await screen.findByTestId("project-tile-tailspin-01");
  return { list: screen.getByRole("list"), tiles: screen.getAllByRole("button") };
}

const columns = (tiles: HTMLElement[]) => new Set(tiles.map((t) => box(t).left)).size;
const scrolls = (list: HTMLElement) => list.scrollHeight > list.clientHeight;

const media = (value: string) =>
  (cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> }).send(
    "Emulation.setEmulatedMedia",
    { features: [{ name: "prefers-reduced-motion", value }] },
  );

beforeEach(() => {
  (globalThis as { __PAVILIO_PREFS__?: object }).__PAVILIO_PREFS__ = { version: 1 };
});
afterEach(async () => {
  await media("");
  __resetSessionStoreForTests();
  queryClient.clear();
  _resetForTests();
  vi.unstubAllGlobals();
});

it("gives six tiles two columns of 150 px rows on a phone", async () => {
  const { list, tiles } = await renderTiles(6);
  expect(columns(tiles)).toBe(2);
  for (const t of tiles) expect(box(t).height).toBe(150);
  expect(scrolls(list)).toBe(false);
});

it("shrinks twelve tiles to fit a phone without scrolling", async () => {
  const { list, tiles } = await renderTiles(12);
  expect(columns(tiles)).toBe(2);
  expect(scrolls(list)).toBe(false);
  const { height } = box(tiles[0]);
  expect(height).toBeGreaterThan(84);
  expect(height).toBeLessThan(150);
});

it("scrolls at 84 px rows, with the content still inside the tile", async () => {
  const { list, tiles } = await renderTiles(20);
  expect(scrolls(list)).toBe(true);
  for (const t of tiles) {
    expect(box(t).height).toBe(84);
    expect(t.scrollHeight).toBeLessThanOrEqual(t.clientHeight);
  }
});

it("fits as many columns of 240 px as a desktop has", async () => {
  const { tiles } = await renderTiles(12, { viewport: 1280 });
  // 1280 less the 24 px sides, 250 px a column with its gap.
  expect(columns(tiles)).toBe(4);
  expect(box(tiles[0]).width).toBeGreaterThanOrEqual(240);
});

it.each([
  [84, 390],
  [100, 390],
  [128, 390],
  [150, 390],
  [84, 1280],
])("keeps 25 sessions and the state line inside a %i px tile (viewport %i px)", async (row, viewport) => {
  const ids = Array.from({ length: 25 }, (_, i) => `s${i}`);
  serve(ids.map((id) => session(id, "tailspin")), [project("tailspin")]);
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      {/* 28 px is the list's own padding. */}
      <div className="flex flex-col" style={{ height: row + 28 }}>
        <ProjectTiles onOpen={() => {}} onGoToProjects={() => {}} />
      </div>
    </Wrapper>,
    { viewport },
  );
  const tile = box(await screen.findByTestId("project-tile-tailspin"));
  expect(tile.height).toBe(row);
  publish("s0", "attention", Date.now());

  const line = box(screen.getByTestId("project-tile-line"));
  expect(line.height).toBe(16);
  expect(line.bottom).toBeLessThanOrEqual(tile.bottom - 9);

  const area = screen.getByTestId("project-tile-dots");
  expect(getComputedStyle(area).overflow).toBe("hidden");
  const clip = box(area);
  expect(clip.left).toBeGreaterThanOrEqual(tile.left);
  expect(clip.right).toBeLessThanOrEqual(tile.right);
  // Only the 5 px kept for the rings may reach over the line.
  expect(clip.bottom - 5).toBeLessThanOrEqual(line.top);

  const dots = [...area.children].map(box);
  const shown = dots.filter((d) => d.top < clip.bottom && d.left < clip.right);
  expect(shown.length).toBeGreaterThan(5);
  // A dot shows whole with its ring, or not at all.
  for (const d of shown) {
    expect(d.left - 5).toBeGreaterThanOrEqual(clip.left);
    expect(d.right + 5).toBeLessThanOrEqual(clip.right);
    expect(d.top - 5).toBeGreaterThanOrEqual(clip.top);
    expect(d.bottom + 5).toBeLessThanOrEqual(clip.bottom);
  }
  // Nor does the ring of a hidden one.
  for (const d of dots.slice(shown.length)) expect(d.top - 5).toBeGreaterThanOrEqual(clip.bottom);
});

it("cuts a long session name and keeps the time and the count in sight", async () => {
  serve(
    [session("a", "tailspin", "a very long session name that cannot fit in a tile"), session("b", "tailspin")],
    [project("tailspin")],
  );
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <ProjectTiles onOpen={() => {}} onGoToProjects={() => {}} />
    </Wrapper>,
    { viewport: 390 },
  );
  const tile = await screen.findByTestId("project-tile-tailspin");
  publish("a", "attention", Date.now() - 12 * 60_000);
  publish("b", "attention", Date.now());

  const [name, rest] = screen.getByTestId("project-tile-line").children;
  expect(overflowsX(name)).toBe(true);
  expect(rest.textContent).toBe(" · 12 min +1");
  expect(box(rest).right).toBeLessThanOrEqual(box(tile).right - 12);
});

it("pulses attention by 5 px and busy by 3 px every 1.6 s, and nothing under reduced motion", async () => {
  serve(["a", "b", "c"].map((id) => session(id, "tailspin")), [project("tailspin")]);
  const { wrapper: Wrapper } = queryWrapper();
  await renderAtWidth(
    <Wrapper>
      <ProjectTiles onOpen={() => {}} onGoToProjects={() => {}} />
    </Wrapper>,
    { viewport: 390 },
  );
  const tile = await screen.findByTestId("project-tile-tailspin");
  publish("a", "attention", Date.now());
  publish("b", "busy");
  const [attention, busy, idle] = tile.querySelectorAll("[data-state]");

  /** The dot's ring at the middle of its pulse. */
  const ring = (dot: Element) => {
    const [pulse] = dot.getAnimations();
    expect(pulse.effect!.getTiming().duration).toBe(1600);
    pulse.pause();
    pulse.currentTime = 800;
    return getComputedStyle(dot).boxShadow;
  };
  expect(getComputedStyle(attention).backgroundColor).toBe("rgb(74, 222, 128)");
  expect(ring(attention)).toBe("rgba(74, 222, 128, 0.22) 0px 0px 0px 5px");
  expect(getComputedStyle(busy).backgroundColor).toBe("rgb(248, 113, 113)");
  expect(ring(busy)).toBe("rgba(248, 113, 113, 0.2) 0px 0px 0px 3px");
  expect(getComputedStyle(idle).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(getComputedStyle(idle).borderTopWidth).toBe("2px");
  expect(idle.getAnimations()).toHaveLength(0);

  await media("reduce");
  for (const dot of [attention, busy]) expect(getComputedStyle(dot).animationName).toBe("none");
});
