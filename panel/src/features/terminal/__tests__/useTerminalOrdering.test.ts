import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalOrdering } from "../useTerminalOrdering";
import { preferences } from "../../../preferences/declarations";
import { writePreference } from "../../../preferences/store";
import { storageKey } from "../../../preferences/types";
import type { SessionMeta } from "../useTerminalSessions";
import {
  expandPreset,
  getLayoutPresets,
  isValidLayout,
  readingOrder,
  type TileLayout,
} from "../tileLayout";

function session(id: string, project = "tailspin"): SessionMeta {
  return {
    id,
    name: id,
    project,
    cwd: "/tmp",
    pid: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

/**
 * Both halves of the ordering model are `portable: false` — an order and a
 * tiling are lists of LIVE SESSION IDS, which mean nothing on another machine —
 * so they stay in `localStorage`, under the registry's keys rather than the raw
 * `panel-terminal-*` ones.
 */
const GRID_KEY = (scope: string) => storageKey(preferences.terminalGrid, scope);
/** The count-only column model's key: undeclared, unread, and left alone. */
const LEGACY_KEY = (scope: string) => `panel-terminal-layout-${scope}`;

const storeTiles = (scope: string, layout: TileLayout) =>
  writePreference(preferences.terminalGrid, layout, scope);
const storeOrder = (scope: string, order: string[]) =>
  writePreference(preferences.terminalOrder, order, scope);
const storeMinimised = (scope: string, ids: string[]) =>
  writePreference(preferences.terminalMinimised, ids, scope);
const MINIMISED_KEY = (scope: string) => storageKey(preferences.terminalMinimised, scope);
const storedMinimised = (scope: string): unknown => {
  const raw = localStorage.getItem(MINIMISED_KEY(scope));
  return raw === null ? null : JSON.parse(raw);
};

const defaultFor = (ids: string[]): TileLayout =>
  expandPreset(ids, getLayoutPresets(ids.length)[0]);

const idsOf = (layout: TileLayout) => readingOrder(layout).map((t) => t.sessionId);

describe("useTerminalOrdering", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("initialises order and tiles from the scope's stored key", () => {
    const stored: TileLayout = [
      { sessionId: "b", x: 0, y: 0, w: 48, h: 24 },
      { sessionId: "a", x: 0, y: 24, w: 48, h: 24 },
    ];
    storeTiles("tailspin", stored);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b")]),
    );

    expect(result.current.tiles).toEqual(stored);
    expect(result.current.sessionOrder).toEqual(["b", "a"]);
    expect(result.current.orderedSessions.map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("falls back to the default preset when stored tiles are invalid", () => {
    // Leaves the bottom half of the grid uncovered.
    storeTiles("tailspin", [{ sessionId: "a", x: 0, y: 0, w: 48, h: 24 }]);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b")]),
    );

    expect(isValidLayout(result.current.tiles)).toBe(true);
    expect(result.current.tiles).toEqual(defaultFor(["a", "b"]));
  });

  it("ignores a layout written by the column model, and leaves the orphan alone", () => {
    const legacy = JSON.stringify([
      [{ sessionId: "a", weight: 1 }],
      [{ sessionId: "b", weight: 2 }],
    ]);
    localStorage.setItem(LEGACY_KEY("tailspin"), legacy);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b")]),
    );

    expect(result.current.tiles).toEqual(defaultFor(["a", "b"]));
    // The two `removeItem` sweeps of the superseded column-model keys are GONE
    // with the migration, not re-pointed: they were this module's only raw
    // storage, and sweeping two orphans while `panel-terminal-grid-` and every
    // other `// was:` key in `declarations.ts` is left in the browser was never
    // a policy. The registry's is — the old keys are orphaned, read by nothing.
    expect(localStorage.getItem(LEGACY_KEY("tailspin"))).toBe(legacy);
  });

  it("persists tiles under the grid key after a placement", () => {
    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b")]),
    );

    const placed: TileLayout = [
      { sessionId: "b", x: 0, y: 0, w: 48, h: 24 },
      { sessionId: "a", x: 0, y: 24, w: 48, h: 24 },
    ];
    act(() => result.current.placeTiles(placed));

    expect(JSON.parse(localStorage.getItem(GRID_KEY("tailspin"))!)).toEqual(placed);
    expect(result.current.sessionOrder).toEqual(["b", "a"]);
  });

  it("applies a preset and persists it", () => {
    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b"), session("c")]),
    );
    const rows = getLayoutPresets(3).find((p) => p.label === "3 rows")!;

    act(() => result.current.applyPreset(rows));

    expect(result.current.tiles).toEqual(expandPreset(["a", "b", "c"], rows));
    expect(JSON.parse(localStorage.getItem(GRID_KEY("tailspin"))!)).toHaveLength(3);
  });

  it("swaps in another scope's tiles when the scope changes", () => {
    const other: TileLayout = [
      { sessionId: "a", x: 0, y: 0, w: 48, h: 16 },
      { sessionId: "b", x: 0, y: 16, w: 48, h: 32 },
    ];
    storeTiles("northwind", other);

    const { result, rerender } = renderHook(
      ({ scope }: { scope: string }) =>
        useTerminalOrdering(scope, [session("a"), session("b")]),
      { initialProps: { scope: "tailspin" } },
    );

    expect(result.current.tiles).toEqual(defaultFor(["a", "b"]));
    rerender({ scope: "northwind" });
    expect(result.current.tiles).toEqual(other);
  });

  it("renders the default preset when browser storage is unavailable", () => {
    // Asserted reached: this test must never pass without the throw having
    // actually happened.
    const getItem = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });

    try {
      const { result } = renderHook(() =>
        useTerminalOrdering("tailspin", [session("a"), session("b")]),
      );
      expect(getItem).toHaveBeenCalled();
      expect(result.current.tiles).toEqual(defaultFor(["a", "b"]));
    } finally {
      getItem.mockRestore();
    }
  });

  it("keeps one tile per live session under StrictMode's double invoke", () => {
    // A custom shape is stored first: without one the scope sits on the empty-layout
    // sentinel and simply re-defaults, which would not exercise reconciliation.
    storeTiles("tailspin", [
      { sessionId: "a", x: 0, y: 0, w: 48, h: 32 },
      { sessionId: "b", x: 0, y: 32, w: 48, h: 16 },
    ]);

    const { result, rerender } = renderHook(
      ({ list }: { list: SessionMeta[] }) => useTerminalOrdering("tailspin", list),
      { wrapper: StrictMode, initialProps: { list: [session("a"), session("b")] } },
    );

    rerender({ list: [session("a"), session("b"), session("c")] });
    act(() => result.current.syncIds(["a", "b", "c"]));

    expect(isValidLayout(result.current.tiles)).toBe(true);
    expect([...idsOf(result.current.tiles)].sort()).toEqual(["a", "b", "c"]);
  });

  // The counterexample from ADR 0008's amendment: dragging the y=12 seam (spanning
  // x 0..24) down by 24 turns the pre-drag tiling into `postDrag`. Both tile the grid,
  // but `readingOrder` sorts y-major, so b crosses d's row and the two swap.
  const preDrag: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 12 },
    { sessionId: "b", x: 0, y: 12, w: 24, h: 36 },
    { sessionId: "c", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "d", x: 24, y: 24, w: 24, h: 24 },
  ];
  const postDrag: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 36 },
    { sessionId: "b", x: 0, y: 36, w: 24, h: 12 },
    { sessionId: "c", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "d", x: 24, y: 24, w: 24, h: 24 },
  ];
  const quad = () => [session("a"), session("b"), session("c"), session("d")];

  it("keeps a stored order that names exactly the layout's sessions", () => {
    // `postDrag` reads as a, c, d, b — the stored order is the pre-drag one a seam
    // resize promised not to renumber, and it must survive the reload.
    storeTiles("tailspin", (postDrag));
    storeOrder("tailspin", ["a", "c", "b", "d"]);

    const { result } = renderHook(() => useTerminalOrdering("tailspin", quad()));

    expect(idsOf(postDrag)).toEqual(["a", "c", "d", "b"]);
    expect(result.current.sessionOrder).toEqual(["a", "c", "b", "d"]);
    expect(result.current.orderedSessions.map((s) => s.id)).toEqual(["a", "c", "b", "d"]);
    expect(result.current.tiles).toEqual(postDrag);
  });

  it("ignores a stored order that is missing one of the layout's sessions", () => {
    storeTiles("tailspin", (postDrag));
    storeOrder("tailspin", ["a", "c", "b"]);

    const { result } = renderHook(() => useTerminalOrdering("tailspin", quad()));

    expect(result.current.sessionOrder).toEqual(idsOf(postDrag));
  });

  it("ignores a stored order carrying an id the layout does not name", () => {
    storeTiles("tailspin", (postDrag));
    storeOrder("tailspin", ["a", "c", "b", "z"]);

    const { result } = renderHook(() => useTerminalOrdering("tailspin", quad()));

    expect(result.current.sessionOrder).toEqual(idsOf(postDrag));
  });

  it("derives the order from the tiling when no order is stored", () => {
    storeTiles("tailspin", (postDrag));

    const { result } = renderHook(() => useTerminalOrdering("tailspin", quad()));

    expect(result.current.sessionOrder).toEqual(idsOf(postDrag));
  });

  it("carries a seam resize's order across a remount", () => {
    storeTiles("tailspin", (preDrag));

    const first = renderHook(() => useTerminalOrdering("tailspin", quad()));
    expect(first.result.current.sessionOrder).toEqual(["a", "c", "b", "d"]);

    act(() => first.result.current.placeTiles(postDrag, "resize"));
    expect(first.result.current.sessionOrder).toEqual(["a", "c", "b", "d"]);
    first.unmount();

    // A fresh mount reads only localStorage — the seam drag must not renumber here either.
    const second = renderHook(() => useTerminalOrdering("tailspin", quad()));
    expect(second.result.current.tiles).toEqual(postDrag);
    expect(second.result.current.sessionOrder).toEqual(["a", "c", "b", "d"]);
  });

  it("re-defaults instead of reconciling while no custom shape is stored", () => {
    const { result, rerender } = renderHook(
      ({ list }: { list: SessionMeta[] }) => useTerminalOrdering("tailspin", list),
      { initialProps: { list: [session("a"), session("b")] } },
    );

    rerender({ list: [session("a"), session("b"), session("c")] });
    act(() => result.current.syncIds(["a", "b", "c"]));

    expect(result.current.tiles).toEqual(defaultFor(["a", "b", "c"]));
    expect(localStorage.getItem(GRID_KEY("tailspin"))).toBeNull();
  });

  it("minimised ids persist per scope", () => {
    const list = [session("a"), session("b"), session("c")];
    const global = renderHook(() => useTerminalOrdering("__all__", list));
    const project = renderHook(() => useTerminalOrdering("tailspin", list));
    act(() => global.result.current.syncIds(["a", "b", "c"]));
    act(() => project.result.current.syncIds(["a", "b", "c"]));

    act(() => global.result.current.minimise("b"));

    expect(global.result.current.minimisedIds).toEqual(["b"]);
    expect(storedMinimised("__all__")).toEqual(["b"]);
    // Minimising on the global page does not hide the session in its project's tab.
    expect(project.result.current.minimisedIds).toEqual([]);
    expect(storedMinimised("tailspin")).toBeNull();
    // The layout tiles the visible sessions only.
    expect(global.result.current.tiles).toEqual(defaultFor(["a", "c"]));

    act(() => global.result.current.restore("b"));

    expect(global.result.current.minimisedIds).toEqual([]);
    expect(storedMinimised("__all__")).toBeNull();
    expect(global.result.current.tiles).toEqual(defaultFor(["a", "b", "c"]));
  });

  it("useTerminalOrdering filter persists the minimised set for its own scope only", () => {
    const list = [session("a"), session("b"), session("c"), session("d")];
    const global = renderHook(() => useTerminalOrdering("__all__", list));
    const project = renderHook(() => useTerminalOrdering("tailspin", list));
    act(() => global.result.current.syncIds(["a", "b", "c", "d"]));
    act(() => project.result.current.syncIds(["a", "b", "c", "d"]));
    act(() => project.result.current.minimise("d"));

    act(() => global.result.current.filter(["a", "c"]));

    expect(global.result.current.minimisedIds).toEqual(["b", "d"]);
    expect([...(storedMinimised("__all__") as string[])].sort()).toEqual(["b", "d"]);
    expect(global.result.current.tiles).toEqual(defaultFor(["a", "c"]));
    expect(project.result.current.minimisedIds).toEqual(["d"]);
    expect(storedMinimised("tailspin")).toEqual(["d"]);
  });

  it("stored minimised ids are restored and pruned to live sessions", () => {
    // `z` was minimised in an earlier panel run and has since ended.
    storeTiles("tailspin", defaultFor(["b", "c"]));
    storeOrder("tailspin", ["a", "b", "c", "z"]);
    storeMinimised("tailspin", ["a", "z"]);

    const { result, rerender } = renderHook(
      ({ list }: { list: SessionMeta[] }) => useTerminalOrdering("tailspin", list),
      { initialProps: { list: [session("a"), session("b"), session("c")] } },
    );

    expect(result.current.minimisedIds).toEqual(["a"]);
    expect(result.current.tiles).toEqual(defaultFor(["b", "c"]));

    act(() => result.current.syncIds(["a", "b", "c"]));
    expect(result.current.minimisedIds).toEqual(["a"]);
    expect(storedMinimised("tailspin")).toEqual(["a"]);

    // `a` ends while minimised: it leaves the set, and the stored list with it.
    rerender({ list: [session("b"), session("c")] });
    act(() => result.current.syncIds(["b", "c"]));
    expect(result.current.minimisedIds).toEqual([]);
    expect(storedMinimised("tailspin")).toBeNull();
  });

  it("stored minimised ids never hydrate an empty grid", () => {
    // Every stored session minimised: the first comes back rather than the grid
    // rendering nothing.
    storeOrder("tailspin", ["a", "b"]);
    storeMinimised("tailspin", ["a", "b"]);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b")]),
    );

    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(result.current.tiles).toEqual(defaultFor(["a"]));
  });

  it("switching scope loads that scope's minimised ids", () => {
    storeTiles("northwind", defaultFor(["b"]));
    storeOrder("northwind", ["a", "b"]);
    storeMinimised("northwind", ["a"]);

    const { result, rerender } = renderHook(
      ({ scope }: { scope: string }) =>
        useTerminalOrdering(scope, [session("a"), session("b")]),
      { initialProps: { scope: "tailspin" } },
    );

    expect(result.current.minimisedIds).toEqual([]);
    rerender({ scope: "northwind" });

    expect(result.current.minimisedIds).toEqual(["a"]);
    expect(result.current.tiles).toEqual(defaultFor(["b"]));
    // The new scope's list was loaded before any persist ran: neither scope's
    // stored list was overwritten with the other's.
    expect(storedMinimised("northwind")).toEqual(["a"]);
    expect(storedMinimised("tailspin")).toBeNull();
  });

  // The end state alone cannot tell the two apart: a reset deferred to an effect
  // would write the old scope's list into the new scope's key and then clear it
  // again once the reset landed. Only the writes themselves show the leak.
  it("switching scope never writes the old scope's minimised list into the new scope", () => {
    const setItem = vi.spyOn(localStorage, "setItem");
    try {
      const { result, rerender } = renderHook(
        ({ scope }: { scope: string }) =>
          useTerminalOrdering(scope, [session("a"), session("b")]),
        { initialProps: { scope: "tailspin" } },
      );
      act(() => result.current.syncIds(["a", "b"]));
      act(() => result.current.minimise("a"));

      const writesTo = (key: string) =>
        setItem.mock.calls.filter(([k]) => k === key).map(([, v]) => JSON.parse(v));
      // The spy sees the store's writes at all.
      expect(writesTo(MINIMISED_KEY("tailspin"))).toContainEqual(["a"]);

      rerender({ scope: "northwind" });

      expect(result.current.minimisedIds).toEqual([]);
      expect(writesTo(MINIMISED_KEY("northwind"))).toEqual([]);
      expect(storedMinimised("tailspin")).toEqual(["a"]);
    } finally {
      setItem.mockRestore();
    }
  });

  it("the default tiling leaves minimised sessions out when no tiling is stored", () => {
    // Minimised ids but no custom shape: `tiles` is the hook's default preset,
    // which must expand over the visible sessions only.
    storeOrder("tailspin", ["a", "b", "c"]);
    storeMinimised("tailspin", ["b"]);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b"), session("c")]),
    );

    expect(result.current.minimisedIds).toEqual(["b"]);
    expect(result.current.tiles).toEqual(defaultFor(["a", "c"]));
  });

  it("a stored minimised id the layout seats is dropped", () => {
    // `a` is both tiled and listed as minimised — the tiling wins.
    storeTiles("tailspin", defaultFor(["a", "b"]));
    storeOrder("tailspin", ["a", "b", "c"]);
    storeMinimised("tailspin", ["a", "c"]);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b"), session("c")]),
    );

    expect(result.current.minimisedIds).toEqual(["c"]);
    expect(result.current.tiles).toEqual(defaultFor(["a", "b"]));
  });

  it("a stored order carrying minimised ids survives the reload", () => {
    // The layout seats b and c (reading order b, c); the stored order puts c
    // first and keeps the minimised a between them. Minus a, it names the layout
    // exactly, so it is honoured rather than re-derived from the tiling.
    storeTiles("tailspin", defaultFor(["b", "c"]));
    storeOrder("tailspin", ["c", "a", "b"]);
    storeMinimised("tailspin", ["a"]);

    const { result } = renderHook(() =>
      useTerminalOrdering("tailspin", [session("a"), session("b"), session("c")]),
    );

    expect(result.current.sessionOrder).toEqual(["c", "a", "b"]);
    expect(result.current.minimisedIds).toEqual(["a"]);
  });
});
