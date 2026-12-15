/**
 * The cell header's project tile: a button that opens the session's project
 * tabs (the same list the project page's breadcrumb menu offers) and
 * navigates to the picked one.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TerminalLayoutGrid } from "../TerminalLayoutGrid";
import type { SessionMeta } from "../useTerminalSessions";
import { INERT_SPEECH } from "./speech.harness";
import { installMatchMedia } from "../../../test-utils";

vi.mock("../useTerminalConnection", () => ({
  useTerminalConnection: () => "connected",
}));
vi.mock("../TerminalActivityLed", () => ({
  TerminalActivityLed: () => <span data-testid="activity-led" />,
}));
vi.mock("../TerminalView", () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-view-${sessionId}`} />
  ),
}));

// The projects list the tile reads `hasRepos` / `hasWiki` from.
const projectsList = vi.hoisted(() => ({
  value: [] as { name: string; hasWiki: boolean; repos: { name: string }[] }[],
}));
vi.mock("../../projects/useProjects", async (orig) => ({
  ...(await orig<typeof import("../../projects/useProjects")>()),
  useProjects: () => projectsList.value,
}));

beforeAll(() => {
  installMatchMedia();
});
beforeEach(() => {
  installMatchMedia();
  projectsList.value = [
    { name: "ch", hasWiki: false, repos: [{ name: "ch-repo" }] },
  ];
});

function makeSession(id: string, project = "ch"): SessionMeta {
  return { id, name: id, project, cwd: "/tmp", pid: 1, createdAt: "2026-12-06T00:00:00Z" };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

function renderGrid(sessions = [makeSession("t-a"), makeSession("t-b")]) {
  const onFocus = vi.fn();
  const result = render(
    <MemoryRouter initialEntries={["/terminals"]}>
      <TerminalLayoutGrid
        sessions={sessions}
        focusedId={sessions[1]?.id ?? sessions[0].id}
        maximized={false}
        onFocus={onFocus}
        onExit={vi.fn()}
        speech={INERT_SPEECH}
      />
      <LocationProbe />
    </MemoryRouter>,
  );
  return { onFocus, ...result };
}

const tile = (id: string) => screen.getByTestId(`terminal-cell-project-tabs-${id}`);
const menu = () => screen.queryByRole("menu", { name: /tabs/i });
const menuLinks = () =>
  within(menu()!).getAllByRole("link").map((a) => a.textContent ?? "");

describe("TerminalLayoutGrid — project tile tabs menu", () => {
  it("header project tile opens the project's tabs menu", () => {
    renderGrid();
    expect(menu()).toBeNull();
    expect(tile("t-a")).toHaveAccessibleName("Open ch tabs");

    fireEvent.click(tile("t-a"));

    expect(menu()).not.toBeNull();
    expect(tile("t-a")).toHaveAttribute("aria-expanded", "true");
    // The same list `useProjectTabs` builds for a live project with repos.
    expect(menuLinks()).toEqual([
      "", // iterm renders an icon only
      "Overview",
      "plans",
      "Todo",
      "context",
      "notes",
      "memo",
      "progress",
      "mockups",
      "Code",
      "QA",
    ]);
    // The user is on a terminal, not on a project tab: nothing is active.
    for (const link of within(menu()!).getAllByRole("link")) {
      expect(link).not.toHaveAttribute("aria-current");
      expect(link.style.background).toBe("transparent");
    }
  });

  it("picking a tab navigates to it and closes the menu", () => {
    renderGrid();
    fireEvent.click(tile("t-a"));
    const memo = within(menu()!).getByRole("link", { name: "memo" });
    expect(memo).toHaveAttribute("href", "/project/ch/memo");

    fireEvent.click(memo);

    expect(screen.getByTestId("location").textContent).toBe("/project/ch/memo");
    expect(menu()).toBeNull();
  });

  it("the menu follows the project's wiki and repos", () => {
    projectsList.value = [{ name: "lore", hasWiki: true, repos: [] }];
    renderGrid([makeSession("w-a", "lore")]);

    fireEvent.click(tile("w-a"));

    const links = menuLinks();
    expect(links).toContain("wiki");
    expect(links).not.toContain("Code");
  });

  it("pressing the tile starts no drag and does not focus the cell", () => {
    const { onFocus } = renderGrid();

    // `fireEvent` returns false when a handler called preventDefault.
    expect(fireEvent.dragStart(tile("t-a"))).toBe(false);
    fireEvent.mouseDown(tile("t-a"));
    fireEvent.click(tile("t-a"));

    expect(onFocus).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
    // Clicks inside the open menu do not reach the cell either.
    fireEvent.click(menu()!);
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("outside click and Escape close the menu", () => {
    const { onFocus } = renderGrid();

    fireEvent.click(tile("t-a"));
    fireEvent.click(screen.getByTestId("terminal-cell-project-tabs-backdrop"));
    expect(menu()).toBeNull();
    expect(onFocus).not.toHaveBeenCalled();

    fireEvent.click(tile("t-a"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(menu()).toBeNull();

    expect(screen.getByTestId("location").textContent).toBe("/terminals");
  });

  it("right-click on a menu link does not open the session context menu", () => {
    renderGrid();
    fireEvent.click(tile("t-a"));
    const memo = within(menu()!).getByRole("link", { name: "memo" });

    // `fireEvent` returns true when nothing called preventDefault: the
    // browser's own link menu is left alone.
    expect(fireEvent.contextMenu(memo)).toBe(true);

    expect(screen.queryByRole("menu", { name: "Session menu" })).toBeNull();
  });

  it("dragstart on a menu link does not start a cell drag", () => {
    renderGrid();
    fireEvent.click(tile("t-a"));
    const memo = within(menu()!).getByRole("link", { name: "memo" });
    const setData = vi.fn();

    fireEvent.dragStart(memo, {
      dataTransfer: { effectAllowed: "", dropEffect: "", setData },
    });

    // The header's handler writes the session id as the drag payload.
    expect(setData).not.toHaveBeenCalled();
  });

  it("the list waits for the projects list instead of shifting", () => {
    projectsList.value = [];
    renderGrid();

    fireEvent.click(tile("t-a"));

    // Not loaded yet: no list, so no rows can pop in under the finger.
    expect(tile("t-a")).toHaveAttribute("aria-expanded", "true");
    expect(menu()).toBeNull();
    // Still closable meanwhile.
    fireEvent.click(screen.getByTestId("terminal-cell-project-tabs-backdrop"));
    expect(tile("t-a")).toHaveAttribute("aria-expanded", "false");
  });

  it("the menu's height is clamped to the space below the tile", () => {
    renderGrid();
    fireEvent.click(tile("t-a"));
    const top = parseFloat(menu()!.style.top);
    // 8px of air below the menu.
    expect(menu()!.style.maxHeight).toBe(`calc(100vh - ${top + 8}px)`);
  });
});
