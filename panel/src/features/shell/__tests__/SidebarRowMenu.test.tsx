import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const env = vi.hoisted(() => ({ mobile: false }));
vi.mock("../useIsMobile", () => ({ useIsMobile: () => env.mobile }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("../../projects/useProjects", () => ({ refreshProjects: refresh }));
const alertErr = vi.hoisted(() => vi.fn());
vi.mock("../../alerts/store", () => ({ alerts: { error: alertErr } }));

import { useSidebarRowMenu } from "../SidebarRowMenu";
import type { SidebarOrder } from "../sidebarOrder";

const ORDER: SidebarOrder = {
  top: ["g:Fabrikam", "p:pavilio"],
  groups: { Fabrikam: ["wingtip", "anytts"] },
};

function Harness({
  setOrder = () => {},
  setCollapsed = () => {},
  collapsed = {},
}: {
  setOrder?: (o: SidebarOrder) => void;
  setCollapsed?: (c: Record<string, boolean>) => void;
  collapsed?: Record<string, boolean>;
}) {
  const m = useSidebarRowMenu({
    groups: ["Fabrikam", "Motyl OSS"],
    order: ORDER,
    setOrder,
    collapsed,
    setCollapsed,
  });
  return (
    <>
      <div data-testid="wingtip" onContextMenu={(e) => m.onProjectContextMenu(e, "wingtip", "Fabrikam")} />
      <div
        data-testid="northwind-wiki"
        onContextMenu={(e) => m.onProjectContextMenu(e, "northwind-wiki", "northwind", { groupWiki: true })}
      />
      <div data-testid="pavilio" onContextMenu={(e) => m.onProjectContextMenu(e, "pavilio", null)} />
      <div data-testid="g" onContextMenu={(e) => m.onGroupContextMenu(e, "Fabrikam", () => {})} />
      {m.element}
    </>
  );
}

const items = () => screen.getAllByRole("menuitem").map((el) => el.textContent?.trim());
const item = (label: string) =>
  screen.getAllByRole("menuitem").find((el) => el.textContent?.includes(label))!;

beforeEach(() => {
  env.mobile = false;
  refresh.mockClear();
  alertErr.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function prompt(value: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
}

describe("SidebarRowMenu", () => {
  it("group wiki row menu omits group actions", () => {
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("northwind-wiki"));
    expect(
      screen.queryAllByRole("menuitem").filter((el) => el.textContent?.includes("Group")),
    ).toEqual([]);
    expect(screen.queryByRole("menu", { name: "Group" })).toBeNull();
    expect(screen.queryByText("Remove from group")).toBeNull();
  });

  it("project menu lists groups with current checked", () => {
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("wingtip"));
    fireEvent.click(item("Group"));
    const sub = screen.getByRole("menu", { name: "Group" });
    const rows = [...sub.querySelectorAll('[role="menuitem"],[role="menuitemradio"]')].map((e) => e.textContent?.trim());
    expect(rows).toEqual(["✓Fabrikam", "Motyl OSS", "New group…", "Remove from group"]);
    expect(screen.getByRole("menuitemradio", { name: /Fabrikam/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: /Motyl OSS/ }).getAttribute("aria-checked")).toBe("false");
  });

  it("group menu offers rename and collapse", () => {
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("g"));
    expect(items()).toEqual(["Rename…", "Collapse"]);
    cleanup();
    render(<Harness collapsed={{ Fabrikam: true }} />);
    fireEvent.contextMenu(screen.getByTestId("g"));
    expect(items()).toEqual(["Rename…", "Expand"]);
  });

  it("new group sends put with the name", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("pavilio"));
    fireEvent.click(item("Group"));
    fireEvent.click(item("New group…"));
    prompt("Tooling");
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/projects/pavilio/group");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ group: "Tooling" });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("remove from group sends null and is disabled when ungrouped", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("pavilio"));
    fireEvent.click(item("Group"));
    expect(item("Remove from group").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item("Remove from group"));
    expect(fetchMock).not.toHaveBeenCalled();
    cleanup();
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("wingtip"));
    fireEvent.click(item("Group"));
    fireEvent.click(item("Remove from group"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/projects/wingtip/group");
    expect(JSON.parse(String(init.body))).toEqual({ group: null });
  });

  it("rename calls endpoint and moves order keys", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const setOrder = vi.fn();
    const setCollapsed = vi.fn();
    render(<Harness setOrder={setOrder} setCollapsed={setCollapsed} collapsed={{ Fabrikam: true }} />);
    fireEvent.contextMenu(screen.getByTestId("g"));
    fireEvent.click(item("Rename…"));
    prompt("Fabrikam Ltd");
    await waitFor(() => expect(setOrder).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/projects/groups/rename");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ from: "Fabrikam", to: "Fabrikam Ltd" });
    expect(setOrder.mock.calls[0][0]).toEqual({
      top: ["g:Fabrikam Ltd", "p:pavilio"],
      groups: { "Fabrikam Ltd": ["wingtip", "anytts"] },
    });
    expect(setCollapsed).toHaveBeenCalledWith({ "Fabrikam Ltd": true });
    expect(refresh).toHaveBeenCalled();
  });

  it("rename collision alerts", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "exists" }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const setOrder = vi.fn();
    const setCollapsed = vi.fn();
    render(<Harness setOrder={setOrder} setCollapsed={setCollapsed} />);
    fireEvent.contextMenu(screen.getByTestId("g"));
    fireEvent.click(item("Rename…"));
    prompt("Motyl OSS");
    await waitFor(() => expect(alertErr).toHaveBeenCalled());
    expect(String(alertErr.mock.calls[0][0])).toMatch(/Motyl OSS/);
    expect(setOrder).not.toHaveBeenCalled();
    expect(setCollapsed).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("no row menus on mobile", () => {
    env.mobile = true;
    render(<Harness />);
    fireEvent.contextMenu(screen.getByTestId("wingtip"));
    fireEvent.contextMenu(screen.getByTestId("g"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
