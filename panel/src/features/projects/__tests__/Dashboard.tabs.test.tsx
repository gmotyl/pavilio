import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const socket = vi.hoisted(() => ({ open: false, sent: [] as string[] }));
vi.mock("../../terminal/terminalInstances", () => ({
  sendDismiss: (id: string) => {
    if (socket.open) socket.sent.push(id);
    return socket.open;
  },
  destroyTerminal: () => {},
  reconnectOnActivate: () => {},
  reconnectAllDisconnected: () => 0,
}));
vi.mock("../../mobile-access/MobileAccessButton", () => ({ MobileAccessButton: () => null }));
// The project's terminals are the real surface; only its cells and chrome are stubs.
vi.mock("../../speech/SpeechHostProvider", () => ({ usePanelSpeech: () => ({}) }));
vi.mock("../../terminal/TerminalLayoutGrid", () => ({
  TerminalLayoutGrid: (props: { focusedId: string | null; minimisedIds: string[] }) => (
    <div data-testid="grid" data-focused={props.focusedId} data-minimised={props.minimisedIds.join()} />
  ),
}));
vi.mock("../../terminal/TerminalToolbar", () => ({ TerminalToolbar: () => null }));
vi.mock("../../terminal/TerminalMobileRail", () => ({ TerminalMobileRail: () => null }));
vi.mock("../../terminal/TerminalSpine", () => ({ TerminalSpine: () => null }));
vi.mock("../../terminal/TerminalShortcutBar", () => ({ TerminalShortcutBar: () => null }));
vi.mock("../../terminal/TerminalSpineDrawer", () => ({ TerminalSpineDrawer: () => null }));

import { preferences } from "../../../preferences/declarations";
import {
  __resetPreferenceStoreForTests,
  readPreference,
  writePreference,
} from "../../../preferences/store";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { installMatchMedia } from "../../../test-utils";
import { HAMBURGER, leftPadding } from "../../shell/__tests__/hamburgerGeometry";
import ProjectTerminalsSurface from "../../terminal/ProjectTerminalsSurface";
import { _resetForTests } from "../../terminal/useTerminalActivityChannel";
import Dashboard from "../Dashboard";
import { project, publish, serve, session } from "./projectTile.fixtures";

const SESSIONS = [session("t1", "tailspin"), session("t2", "tailspin"), session("n1", "northwind")];

function Location() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate("/")}>Home</button>
    </>
  );
}

function Terminals() {
  return <ProjectTerminalsSurface projectName={useParams().name!} active={false} />;
}

const mount = (at = "/") =>
  renderWithQuery(
    <MemoryRouter initialEntries={[at]}>
      <Location />
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/project/:name/iterm" element={<Terminals />} />
      </Routes>
    </MemoryRouter>,
  );

const tab = (name: string) => screen.getByRole("tab", { name });
const selected = () => screen.getByRole("tab", { selected: true }).textContent;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const at = () => screen.getByTestId("location").textContent;
const nativeMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");

describe("Home tabs", () => {
  beforeEach(() => {
    __resetPreferenceStoreForTests();
    installMatchMedia();
    socket.open = false;
    socket.sent.length = 0;
    serve(SESSIONS, [project("tailspin"), project("northwind")]);
  });
  afterEach(() => {
    if (nativeMatchMedia) Object.defineProperty(window, "matchMedia", nativeMatchMedia);
    else delete (window as { matchMedia?: unknown }).matchMedia;
    _resetForTests();
    __resetPreferenceStoreForTests();
    vi.unstubAllGlobals();
  });

  it.each([true, false])("opens on Tiles on a phone and on a desktop (phone: %s)", async (mobile) => {
    installMatchMedia({ mobile });
    mount();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Tiles", "Projects"]);
    expect(selected()).toBe("Tiles");
    expect(await screen.findByTestId("project-tile-tailspin")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
  });

  it("treats an unknown tab as Tiles", async () => {
    mount("/?tab=else");
    expect(selected()).toBe("Tiles");
    expect(await screen.findByTestId("project-tile-tailspin")).toBeInTheDocument();
  });

  it("shows Actions and projects under Projects and returns with Back", async () => {
    mount();
    fireEvent.click(tab("Projects"));
    expect(at()).toBe("/?tab=projects");
    expect(selected()).toBe("Projects");
    expect(screen.getByTestId("actions-section-head")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Projects" })).toBeInTheDocument();
    expect(await screen.findByTestId("dashboard-project-card-tailspin")).toBeInTheDocument();
    expect(screen.queryByTestId("project-tile-tailspin")).toBeNull();
    // A second tap adds no history entry, so one Back is enough.
    fireEvent.click(tab("Projects"));

    press("Back");
    expect(at()).toBe("/");
    expect(selected()).toBe("Tiles");
    expect(await screen.findByTestId("project-tile-tailspin")).toBeInTheDocument();
  });

  it("does not remember the last tab", () => {
    const first = mount();
    fireEvent.click(tab("Projects"));
    press("Home");
    expect(selected()).toBe("Tiles");
    fireEvent.click(tab("Projects"));
    first.unmount();
    mount();
    expect(selected()).toBe("Tiles");
  });

  it("moves between tabs with the arrow keys", () => {
    mount();
    expect(screen.getByRole("tablist", { name: "Home" })).toBeInTheDocument();
    expect(tab("Tiles")).toHaveAttribute("tabindex", "0");
    expect(tab("Projects")).toHaveAttribute("tabindex", "-1");
    tab("Tiles").focus();

    fireEvent.keyDown(tab("Tiles"), { key: "ArrowRight" });
    expect(selected()).toBe("Projects");
    expect(tab("Projects")).toHaveFocus();
    expect(tab("Projects")).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tabpanel", { name: "Projects" })).toBeInTheDocument();
    fireEvent.keyDown(tab("Projects"), { key: "ArrowLeft" });
    expect(selected()).toBe("Tiles");
    expect(tab("Tiles")).toHaveFocus();
  });

  it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"])("leaves an arrow with %s to the browser", (modifier) => {
    mount();
    tab("Tiles").focus();
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      // `fireEvent` returns false when the page prevented the default.
      expect(fireEvent.keyDown(tab("Tiles"), { key, [modifier]: true })).toBe(true);
    }
    expect(at()).toBe("/");
    expect(tab("Tiles")).toHaveFocus();
  });

  it("starts the tabs past the corner menu button on a phone", () => {
    mount();
    const row = screen.getByRole("tablist").parentElement!;
    expect(leftPadding(row)).toBeGreaterThanOrEqual(HAMBURGER.left + HAMBURGER.width);
  });

  it("goes to Projects from the empty state", async () => {
    serve([], [project("tailspin")]);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Go to Projects" }));
    expect(at()).toBe("/?tab=projects");
    expect(selected()).toBe("Projects");
  });

  it("keeps waiting to dismiss after Home unmounts", async () => {
    mount();
    const tile = await screen.findByTestId("project-tile-tailspin");
    publish("t2", "attention", Date.now());
    fireEvent.click(tile);
    expect(at()).toBe("/project/tailspin/iterm");
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(socket.sent).toEqual([]);

    socket.open = true;
    await waitFor(() => expect(socket.sent).toEqual(["t2"]));
  });

  it("restores a minimised waiting session", async () => {
    writePreference(preferences.terminalOrder, ["t1", "t2"], "tailspin");
    writePreference(preferences.terminalMinimised, ["t2"], "tailspin");
    mount();
    const tile = await screen.findByTestId("project-tile-tailspin");
    publish("t2", "attention", Date.now());
    fireEvent.click(tile);

    const grid = await screen.findByTestId("grid");
    await waitFor(() => expect(grid.dataset.minimised).toBe(""));
    expect(grid.dataset.focused).toBe("t2");
    await act(async () => {});
    expect(readPreference(preferences.terminalMinimised, "tailspin")).toEqual([]);
  });
});
