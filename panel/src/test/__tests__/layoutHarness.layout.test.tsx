import { describe, expect, it } from "vitest";
import { box, FONT_STYLESHEET, isVisible, overflowsX, renderAtWidth, webFontsLoaded } from "../layoutHarness";

describe("layout harness", () => {
  it("web fonts are loaded before measuring", async (ctx) => {
    // Offline or stalled, the font stylesheet never arrives and text falls back to system fonts.
    const reachable = await fetch(FONT_STYLESHEET, { mode: "no-cors", signal: AbortSignal.timeout(4000) }).then(
      () => true,
      () => false,
    );
    if (!reachable) ctx.skip(true, "font host unreachable");
    await renderAtWidth(<p>probe</p>, { viewport: 1024 });
    if (!(await webFontsLoaded())) ctx.skip(true, "font stylesheet missed its deadline");
    for (const family of ["DM Sans", "JetBrains Mono"]) {
      const faces = [...document.fonts].filter((f) => f.family.replace(/["']/g, "") === family);
      expect(faces.some((f) => f.status === "loaded"), family).toBe(true);
      expect(document.fonts.check(`16px "${family}"`), family).toBe(true);
    }
  });

  it("gives up on a font stylesheet that never arrives", { timeout: 900 }, async () => {
    const started = performance.now();
    const arrived = await webFontsLoaded({ pending: () => true, timeoutMs: 300 });
    expect(arrived).toBe(false);
    expect(performance.now() - started).toBeLessThan(800);
  });

  it("waits for a stalled font stylesheet once, not per render", { timeout: 900 }, async () => {
    // Own memo, so the default wait that renderAtWidth uses stays untouched for other tests.
    const memo = { gaveUp: false };
    const stalled = { pending: () => true, timeoutMs: 300, memo };
    const first = performance.now();
    expect(await webFontsLoaded(stalled)).toBe(false);
    expect(performance.now() - first).toBeGreaterThanOrEqual(290);
    const second = performance.now();
    expect(await webFontsLoaded(stalled)).toBe(false);
    expect(performance.now() - second).toBeLessThan(50);
  });

  it("renderAtWidth sets the viewport width", async () => {
    await renderAtWidth(<div data-testid="probe" />, { viewport: 390 });
    expect(window.innerWidth).toBe(390);
  });

  it("renderAtWidth wraps the subtree in a fixed-width container", async () => {
    const { getByTestId } = await renderAtWidth(<div data-testid="probe" />, {
      viewport: 1920,
      container: 360,
    });
    const probe = getByTestId("probe");
    expect(window.innerWidth).toBe(1920);
    expect(box(probe).width).toBe(360);
    expect(box(probe.parentElement!).width).toBe(360);
  });

  it("Tailwind utilities are compiled in the layout project", async () => {
    const { getByTestId } = await renderAtWidth(<div data-testid="probe" className="w-10 h-4" />, {
      viewport: 1024,
    });
    const probe = getByTestId("probe");
    expect(box(probe).width).toBe(40);
    expect(isVisible(probe)).toBe(true);
  });

  it("the shipped index.css is loaded", async () => {
    await renderAtWidth(<div />, { viewport: 1024 });
    // A token defined only in src/index.css, so its presence proves the real stylesheet loaded.
    const token = getComputedStyle(document.documentElement).getPropertyValue("--bg-base").trim();
    expect(token).toBe("#121215");
  });

  it("overflowsX reports a child wider than its parent", async () => {
    const { getByTestId } = await renderAtWidth(
      <>
        <div data-testid="tight" style={{ width: 100, overflow: "auto" }}>
          <div style={{ width: 300, height: 10 }} />
        </div>
        <div data-testid="roomy" style={{ width: 400, overflow: "auto" }}>
          <div style={{ width: 300, height: 10 }} />
        </div>
        <div data-testid="hidden" style={{ display: "none" }} />
      </>,
      { viewport: 1024 },
    );
    expect(overflowsX(getByTestId("tight"))).toBe(true);
    expect(overflowsX(getByTestId("roomy"))).toBe(false);
    expect(isVisible(getByTestId("hidden"))).toBe(false);
  });

  it("isVisible is false for visibility:hidden", async () => {
    const { getByTestId } = await renderAtWidth(
      <div data-testid="ghost" style={{ width: 100, height: 10, visibility: "hidden" }} />,
      { viewport: 1024 },
    );
    const ghost = getByTestId("ghost");
    // Still has a box: only the style check can say it is not shown.
    expect(box(ghost).width).toBeGreaterThan(0);
    expect(box(ghost).height).toBeGreaterThan(0);
    expect(isVisible(ghost)).toBe(false);
  });
});
