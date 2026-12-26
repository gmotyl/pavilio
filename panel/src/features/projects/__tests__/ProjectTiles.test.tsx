import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryDefaults } from "../../../lib/query/queryClient";
import { preferences } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { __resetProjectColorsForTests } from "../../terminal/useProjectColors";
import { ALL_SCOPE } from "../../terminal/allScope";
import {
  _activityListenerCountForTests,
  _resetForTests,
} from "../../terminal/useTerminalActivityChannel";
import { getSessions } from "../../terminal/sessionStore";
import type { SessionMeta } from "../../terminal/useTerminalSessions";
import type { ProjectTile } from "../projectTileModel";
import { ORDER_WAIT_MS, ProjectTiles } from "../ProjectTiles";
import { project, publish, serve, session } from "./projectTile.fixtures";

const MIN = 60_000;
const PROJECTS = [project("northwind"), project("tailspin")];
const SESSIONS = [
  session("n1", "northwind"),
  session("t1", "tailspin", "parser"),
  session("t2", "tailspin", "release"),
  session("t3", "tailspin", "docs"),
];

const onOpen = vi.fn<(tile: ProjectTile) => void>();
const onGoToProjects = vi.fn();

const mount = () =>
  renderWithQuery(<ProjectTiles onOpen={onOpen} onGoToProjects={onGoToProjects} />);
const tile = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name}:`) });
const tileNames = () =>
  screen.getAllByRole("button").map((b) => b.getAttribute("aria-label")!.split(":")[0]);
const dots = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("[data-state]")];
const stateLine = (el: HTMLElement) => within(el).getByTestId("project-tile-line").textContent;

describe("ProjectTiles", () => {
  beforeEach(() => {
    __resetPreferenceStoreForTests();
    __resetProjectColorsForTests();
    onOpen.mockClear();
    onGoToProjects.mockClear();
    serve(SESSIONS, PROJECTS);
  });
  afterEach(() => {
    _resetForTests();
    __resetProjectColorsForTests();
    __resetPreferenceStoreForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows mark, name, dots and state line in that order", async () => {
    writePreference(preferences.projectColor, "#d19a66", "tailspin");
    // Minimised, and still a dot.
    writePreference(preferences.terminalMinimised, ["t3"], "tailspin");
    mount();
    const el = await tile("tailspin");
    publish("t1", "attention", Date.now() - 4 * MIN);
    publish("t2", "attention", Date.now() - 12 * MIN);

    const mark = within(el).getByTestId("project-mark");
    const name = within(el).getByText("tailspin");
    const line = within(el).getByTestId("project-tile-line");
    const inOrder = [mark, name, ...dots(el), line];
    expect(dots(el)).toHaveLength(3);
    for (const [i, node] of inOrder.slice(1).entries()) {
      expect(inOrder[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(mark.dataset.color).toBe("#d19a66");
    expect(name).toHaveStyle({ color: "#d19a66" });
    expect(line).toHaveTextContent("release · 12 min +1");
    expect(el).toHaveAccessibleName("tailspin: release · 12 min +1");
    // The session name gives way; the time and the count do not.
    expect(within(line).getByText("release")).toHaveClass("truncate");
    expect(within(line).getByText(/12 min \+1/)).toHaveClass("shrink-0");

    fireEvent.click(el);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        project: "tailspin",
        line: expect.objectContaining({ kind: "waiting", sessionId: "t2" }),
      }),
    );
  });

  it("marks only a tile with a waiting session as waiting", async () => {
    mount();
    const waiting = await tile("tailspin");
    const other = await tile("northwind");
    publish("t1", "attention", Date.now());
    publish("n1", "busy");

    expect(waiting).toHaveClass("border-(--green)", "bg-[#10241a]");
    expect(within(waiting).getByTestId("project-tile-line")).toHaveClass("text-(--green)");
    expect(other).toHaveClass("border-(--border-subtle)", "bg-(--bg-surface)");
    expect(within(other).getByTestId("project-tile-line")).not.toHaveClass("text-(--green)");
    expect(stateLine(other)).toBe("1 working");

    publish("n1", "idle");
    expect(other).toHaveClass("border-(--border-subtle)", "bg-(--bg-surface)");
    expect(stateLine(other)).toBe("idle");
  });

  it("lays tiles out in two columns on a phone and by width on a desktop", async () => {
    mount();
    await tile("tailspin");
    expect(screen.getByRole("list")).toHaveClass(
      "grid-cols-2",
      "md:grid-cols-[repeat(auto-fill,minmax(240px,1fr))]",
    );
  });

  it("keeps rows between 84 and 150 px", async () => {
    mount();
    await tile("tailspin");
    expect(screen.getByRole("list")).toHaveClass("auto-rows-[minmax(84px,150px)]", "overflow-y-auto");
  });

  it("gives each state its dot, and only attention and busy pulse", async () => {
    mount();
    const el = await tile("tailspin");
    publish("t1", "attention", Date.now());
    publish("t2", "busy");
    const [attention, busy, idle] = dots(el);

    expect(dots(el).map((d) => d.dataset.state)).toEqual(["attention", "busy", "idle"]);
    expect(attention).toHaveClass("bg-[#4ade80]", "animate-[tile-dot-attention_1.6s_ease-in-out_infinite]");
    expect(busy).toHaveClass("bg-[#f87171]", "animate-[tile-dot-busy_1.6s_ease-in-out_infinite]");
    expect(idle).toHaveClass("border-2");
    expect(idle.className).not.toMatch(/bg-|animate-\[/);
  });

  it("stops the pulse under reduced motion", async () => {
    mount();
    const el = await tile("tailspin");
    publish("t1", "attention", Date.now());
    publish("t2", "busy");
    for (const dot of dots(el).slice(0, 2)) expect(dot).toHaveClass("motion-reduce:animate-none");
  });

  it("updates a tile in place when a session changes state", async () => {
    writePreference(preferences.sidebarOrder, { top: ["p:tailspin", "p:northwind"], groups: {} });
    mount();
    const el = await tile("tailspin");
    expect(tileNames()).toEqual(["tailspin", "northwind"]);
    expect(stateLine(el)).toBe("idle");

    publish("t2", "busy");
    expect(stateLine(el)).toBe("1 working");
    publish("n1", "attention", Date.now() - 5 * MIN);
    expect(stateLine(await tile("northwind"))).toBe("n1 · 5 min");
    expect(tileNames()).toEqual(["tailspin", "northwind"]);
    expect(await tile("tailspin")).toBe(el);
  });

  it("refreshes the waiting time every minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    const el = await tile("tailspin");
    publish("t1", "attention", Date.now());
    expect(stateLine(el)).toBe("parser · <1 min");
    act(() => void vi.advanceTimersByTime(MIN));
    expect(stateLine(el)).toBe("parser · 1 min");
    act(() => void vi.advanceTimersByTime(MIN));
    expect(stateLine(el)).toBe("parser · 2 min");
  });

  it("waits for the project list, so that no tile moves when it arrives", async () => {
    writePreference(preferences.sidebarOrder, { top: ["p:tailspin", "p:northwind"], groups: {} });
    let answer!: (response: Response) => void;
    serve(SESSIONS, () => new Promise((resolve) => (answer = resolve)));
    mount();
    await waitFor(() => expect(getSessions()).toHaveLength(SESSIONS.length));
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();

    answer(Response.json(PROJECTS));
    await tile("tailspin");
    expect(tileNames()).toEqual(["tailspin", "northwind"]);
  });

  it("releases its activity listeners and its clock on unmount", async () => {
    // Mounted once before, so that the tab-wide session store has started its own timers.
    const first = mount();
    await tile("tailspin");
    first.unmount();

    const set = vi.spyOn(globalThis, "setInterval");
    const clear = vi.spyOn(globalThis, "clearInterval");
    const { unmount } = mount();
    await tile("tailspin");
    expect(SESSIONS.map((s) => _activityListenerCountForTests(s.id))).toEqual([1, 1, 1, 1]);
    const clocks = set.mock.results.filter((_, i) => set.mock.calls[i][1] === MIN).map((r) => r.value);
    expect(clocks).toHaveLength(1);

    unmount();
    expect(SESSIONS.map((s) => _activityListenerCountForTests(s.id))).toEqual([0, 0, 0, 0]);
    expect(clear.mock.calls.map(([id]) => id)).toContain(clocks[0]);
  });

  it("leaves the stored order of the global view alone", async () => {
    writePreference(preferences.terminalOrder, ["gone", "t2", "t1"], ALL_SCOPE);
    mount();
    await tile("tailspin");
    await act(async () => {});
    expect(readPreference(preferences.terminalOrder, ALL_SCOPE)).toEqual(["gone", "t2", "t1"]);
  });

  it.each([
    ["fails", () => Promise.resolve(new Response("{}", { status: 500 }))],
    ["never arrives", () => new Promise<Response>(() => {})],
  ])("still shows the tiles when the project list %s", async (_, projects) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    writePreference(preferences.sidebarOrder, { top: ["p:tailspin", "p:northwind"], groups: {} });
    serve(SESSIONS, projects);
    // The app's own client: it retries a failed read before giving up on it.
    renderWithQuery(<ProjectTiles onOpen={onOpen} onGoToProjects={onGoToProjects} />, {
      client: new QueryClient({ defaultOptions: queryDefaults }),
    });
    await act(() => vi.advanceTimersByTimeAsync(ORDER_WAIT_MS));
    // No project is known, so all of them come last, in session order.
    expect(tileNames()).toEqual(["northwind", "tailspin"]);
  });

  it("offers Projects when no terminal is open", async () => {
    serve([], PROJECTS);
    mount();
    expect(await screen.findByText("No open terminals")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to Projects" }));
    expect(onGoToProjects).toHaveBeenCalledTimes(1);
  });

  it("does not hold the empty state for the project list", async () => {
    serve([], () => new Promise<Response>(() => {}));
    mount();
    expect(await screen.findByText("No open terminals")).toBeInTheDocument();
  });

  it("says nothing before the session list has loaded", async () => {
    let answer!: (list: SessionMeta[]) => void;
    serve(new Promise((resolve) => (answer = resolve)), PROJECTS);
    mount();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText("No open terminals")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    answer([]);
    await waitFor(() => expect(screen.getByText("No open terminals")).toBeInTheDocument());
  });
});
