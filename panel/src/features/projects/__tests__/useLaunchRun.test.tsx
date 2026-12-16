import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { ReactNode } from "react";

vi.mock("../startTaskRun", () => ({
  startTaskRun: vi.fn(async () => "new-1"),
}));

const drawer = vi.hoisted(() => ({ visible: false }));
vi.mock("../../terminal/useTerminalDrawer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalDrawer")>()),
  useTerminalDrawerVisible: () => drawer.visible,
}));

vi.mock("../../terminal/useTerminalSessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalSessions")>()),
  // A spy that still broadcasts, so a mounted drawer surface really hears it.
  dispatchTerminalFocus: vi.fn(
    (await importOriginal<typeof import("../../terminal/useTerminalSessions")>())
      .dispatchTerminalFocus,
  ),
}));

import { useLaunchRun, useShowTerminal } from "../useLaunchRun";
import { startTaskRun } from "../startTaskRun";
import {
  dispatchTerminalFocus,
  readTerminalFocus,
  useTerminalSessions,
  type SessionMeta,
} from "../../terminal/useTerminalSessions";

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={["/home"]}>{children}</MemoryRouter>
);

function setup() {
  return renderHook(() => ({ launch: useLaunchRun("my proj"), path: useLocation().pathname }), {
    wrapper,
  });
}

describe("useLaunchRun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    drawer.visible = false;
  });

  it("focuses the new session and navigates only without a visible drawer", async () => {
    const { result, rerender } = setup();
    await act(() => result.current.launch("claude 'x'"));
    expect(startTaskRun).toHaveBeenCalledWith({ project: "my proj", runLine: "claude 'x'" });
    expect(dispatchTerminalFocus).toHaveBeenCalledWith("my proj", "new-1");
    expect(result.current.path).toBe("/project/my%20proj/iterm");

    drawer.visible = true;
    const second = setup();
    await act(() => second.result.current.launch("pnpm pull"));
    expect(dispatchTerminalFocus).toHaveBeenCalledTimes(2);
    expect(second.result.current.path).toBe("/home");
    rerender();
  });

  it("rejects with the error", async () => {
    vi.mocked(startTaskRun).mockRejectedValueOnce(new Error("boom"));
    const { result } = setup();
    await expect(result.current.launch("x")).rejects.toThrow("boom");
    expect(dispatchTerminalFocus).not.toHaveBeenCalled();
  });
});

const meta = (id: string): SessionMeta => ({
  id,
  name: id,
  project: "my proj",
  cwd: "/tmp",
  pid: 1,
  createdAt: new Date().toISOString(),
});

/** The drawer's own session list: what `GET /api/terminal/sessions` answers. */
function serveSessions(next: () => Promise<SessionMeta[]>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: next })),
  );
}

function setupShow() {
  return renderHook(() => ({ show: useShowTerminal(), path: useLocation().pathname }), {
    wrapper,
  });
}

describe("useShowTerminal — an existing session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    drawer.visible = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("with the drawer hidden stores the focus and navigates to the project's terminals", () => {
    const { result } = setupShow();

    act(() => result.current.show("my proj", "b2"));

    // The Terminals page the navigation mounts reads the stored focus.
    expect(readTerminalFocus("my proj")).toBe("b2");
    expect(result.current.path).toBe("/project/my%20proj/iterm");
  });

  it("with the drawer visible focuses the existing session in the drawer without navigating", async () => {
    drawer.visible = true;
    serveSessions(async () => [meta("a1"), meta("b2")]);
    const surface = renderHook(() => useTerminalSessions("my proj"));
    await waitFor(() => expect(surface.result.current.focusedId).toBe("a1"));
    const { result } = setupShow();

    act(() => result.current.show("my proj", "b2"));

    await waitFor(() => expect(surface.result.current.focusedId).toBe("b2"));
    expect(result.current.path).toBe("/home");
  });
});

describe("useLaunchRun — with the terminal drawer open", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    drawer.visible = true;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The drawer's surface, settled on an existing session before the launch. */
  async function openDrawer() {
    let list = [meta("a1"), meta("b2")];
    serveSessions(async () => list);
    const surface = renderHook(() => useTerminalSessions("my proj"));
    await waitFor(() => expect(surface.result.current.focusedId).toBe("a1"));
    return {
      surface,
      serverNow: (sessions: SessionMeta[]) => {
        list = sessions;
      },
    };
  }

  it("a launch with the drawer visible focuses the new session in the drawer", async () => {
    const { surface, serverNow } = await openDrawer();
    serverNow([meta("a1"), meta("b2"), meta("new-1")]);
    const { result } = setup();

    await act(() => result.current.launch("claude 'x'"));

    await waitFor(() =>
      expect(surface.result.current.sessions.map((s) => s.id)).toContain("new-1"),
    );
    expect(surface.result.current.focusedId).toBe("new-1");
    expect(result.current.path).toBe("/home");
  });

  it("a launch whose session is not yet listed is focused after the list refresh", async () => {
    const { surface } = await openDrawer();
    // The refresh the focus broadcast triggers is still in flight.
    let answer: (list: SessionMeta[]) => void = () => {};
    serveSessions(() => new Promise((resolve) => (answer = resolve)));
    const { result } = setup();

    await act(() => result.current.launch("claude 'x'"));
    expect(surface.result.current.sessions.map((s) => s.id)).not.toContain("new-1");

    await act(async () => answer([meta("a1"), meta("b2"), meta("new-1")]));
    await waitFor(() =>
      expect(surface.result.current.sessions.map((s) => s.id)).toContain("new-1"),
    );
    expect(surface.result.current.focusedId).toBe("new-1");
  });
});
