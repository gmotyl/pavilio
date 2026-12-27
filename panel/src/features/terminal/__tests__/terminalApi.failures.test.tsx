import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { installMatchMedia } from "../../../test-utils";
import { __resetAlertsForTests, getAlertsSnapshot } from "../../alerts/store";

/** What each terminal call site does when its request fails, or succeeds with an unreadable body. */

vi.mock("../../projects/useProjects", () => ({
  useProjects: () => [
    { name: "acme", repos: [] },
    { name: "globex", repos: [] },
  ],
}));
const store = vi.hoisted(() => ({ refresh: vi.fn(async () => {}) }));
vi.mock("../sessionStore", async (orig) => ({
  ...(await orig<typeof import("../sessionStore")>()),
  refreshSessions: store.refresh,
}));
const surface = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
vi.mock("../TerminalsSurface", () => ({
  default: (props: Record<string, unknown>) => {
    surface.props = props;
    return null;
  },
}));
vi.mock("../../speech/SpeechHostProvider", () => ({ usePanelSpeech: () => null }));

import { uploadPastedImage } from "../imagePaste";
import { isRestorePending } from "../restorePending";
import { __resetRestoreDialogForTests, RestoreSessionsDialog } from "../RestoreSessionsDialog";
import { useSessionContextMenu } from "../SessionContextMenu";
import { acquireTerminal, destroyTerminal, reconnectSession, __setWebSocketCtorForTests } from "../terminalInstances";
import { TerminalsPage } from "../TerminalsPage";
import { __resetSessionStoreForTests, loadSessionList } from "../sessionStore";
import { __resetOsUsersForTests, useOsUsers } from "../useOsUsers";
import { useTerminalSessions } from "../useTerminalSessions";

const session = { id: "s1", name: "acme-1", project: "acme", cwd: "/tmp", pid: 1, createdAt: "2026-12-26T00:00:00Z" };
const fetchMock = vi.fn();
let warn: MockInstance<typeof console.warn>;

/** The list answers one session; every write answers `write()`. */
function answerWrites(write: () => Response | Promise<Response>): void {
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method ? write() : Response.json([session]),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  store.refresh.mockClear();
  __resetAlertsForTests();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("moving a session", () => {
  function Strip() {
    const { onContextMenu, element } = useSessionContextMenu({ strip: [session], kill: () => {} });
    return (
      <>
        <button onContextMenu={(e) => onContextMenu(e, session)}>chip</button>
        {element}
      </>
    );
  }

  function move(): void {
    render(<Strip />);
    fireEvent.contextMenu(screen.getByText("chip"));
    fireEvent.click(screen.getByText("Move to…"));
    fireEvent.click(within(screen.getByRole("menu", { name: "Move to" })).getByText("globex"));
  }

  const alertText = () => JSON.stringify(getAlertsSnapshot());

  it("a refused move shows the server's reason", async () => {
    answerWrites(() => Response.json({ error: "Unknown or archived project" }, { status: 400 }));
    move();
    await waitFor(() => expect(alertText()).toContain("Unknown or archived project"));
    expect(alertText()).toContain("Couldn't move acme-1");
    expect(store.refresh).not.toHaveBeenCalled();
  });

  it("a refused move without a reason shows its status", async () => {
    answerWrites(() => new Response("{}", { status: 500 }));
    move();
    await waitFor(() => expect(alertText()).toContain("HTTP 500"));
  });

  it("a move whose answer is unreadable still counts", async () => {
    answerWrites(() => new Response(""));
    move();
    await waitFor(() => expect(store.refresh).toHaveBeenCalled());
    expect(alertText()).not.toContain("Couldn't move");
  });
});

describe("closing and renaming", () => {
  type Handlers = {
    close: (id: string) => Promise<unknown>;
    rename: (id: string, patch: { name: string }) => Promise<unknown>;
  };
  const surfaces: [string, () => Promise<Handlers>][] = [
    [
      "project",
      async () => {
        const { result } = renderHook(() => useTerminalSessions("acme"));
        await waitFor(() => expect(result.current.sessions).toHaveLength(1));
        return { close: result.current.deleteSession, rename: result.current.updateSession };
      },
    ],
    [
      "all-sessions",
      async () => {
        render(
          <MemoryRouter>
            <TerminalsPage />
          </MemoryRouter>,
        );
        const { onDeleteSession, onUpdateSession } = surface.props;
        return { close: onDeleteSession, rename: onUpdateSession } as Handlers;
      },
    ],
  ];

  it.each(surfaces)("the %s view reports a refused close or rename with its status", async (_view, mount) => {
    answerWrites(() => Response.json({ error: "Session not found" }, { status: 404 }));
    const { close, rename } = await mount();
    let closed: unknown;
    await act(async () => {
      closed = await close("s1");
      await rename("s1", { name: "api" });
    });
    expect(closed).toBe(false);
    expect(warn.mock.calls.map(([text]) => text)).toEqual([
      expect.stringContaining("DELETE session s1 returned 404"),
      expect.stringContaining("PATCH session s1 returned 404"),
    ]);
  });

  it.each(surfaces)("the %s view accepts an unreadable answer to a close or rename", async (_view, mount) => {
    answerWrites(() => new Response("not json"));
    const { close, rename } = await mount();
    let closed: unknown;
    await act(async () => {
      await rename("s1", { name: "api" });
      closed = await close("s1");
    });
    expect(closed).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(surfaces)("the %s view survives a network failure", async (_view, mount) => {
    answerWrites(() => Promise.reject(new TypeError("Failed to fetch")));
    const { close, rename } = await mount();
    let closed: unknown;
    await act(async () => {
      closed = await close("s1");
      await rename("s1", { name: "api" });
    });
    expect(closed).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

it("a refused create is logged with the server's answer", async () => {
  answerWrites(() => Response.json({ error: "Panel is shutting down" }, { status: 503 }));
  const { result } = renderHook(() => useTerminalSessions("acme"));
  let created: unknown = "unset";
  await act(async () => {
    created = await result.current.createSession();
  });
  expect(created).toBeUndefined();
  expect(warn).toHaveBeenCalledWith(
    '[terminal] POST /api/terminal/sessions failed: 503 {"error":"Panel is shutting down"}',
  );
});

describe("a 2xx answer of the wrong shape", () => {
  it("a restorable answer without sessions offers nothing and is not asked again", async () => {
    __resetSessionStoreForTests();
    __resetRestoreDialogForTests();
    fetchMock.mockImplementation(async (url: string) => Response.json(url.endsWith("/restorable") ? {} : []));
    render(<RestoreSessionsDialog />);
    expect(isRestorePending()).toBe(true);
    await act(async () => {
      await loadSessionList(true);
    });
    await waitFor(() => expect(isRestorePending()).toBe(false));
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/terminal/restorable")).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    __resetRestoreDialogForTests();
    __resetSessionStoreForTests();
  });

  it("an account list that is not an array counts as empty", async () => {
    __resetOsUsersForTests();
    const body = vi.fn(async () => ({ error: "nope" }));
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: body });
    const { result } = renderHook(() => useOsUsers());
    await act(async () => {
      await waitFor(() => expect(body).toHaveBeenCalled());
    });
    expect(result.current.users).toEqual([]);
    __resetOsUsersForTests();
  });

  it("a pasted image whose path is not a string yields null", async () => {
    fetchMock.mockResolvedValue(Response.json({ path: 5 }));
    expect(await uploadPastedImage(new Blob(["x"]), "s1")).toBeNull();
  });
});

describe("reconnect logging", () => {
  const unhandled = vi.fn();

  beforeEach(() => {
    unhandled.mockReset();
    installMatchMedia();
    process.on("unhandledRejection", unhandled);
    __setWebSocketCtorForTests(
      class {
        readyState = 1;
        send() {}
        close() {}
      } as unknown as new (url: string) => WebSocket,
    );
  });

  afterEach(() => {
    process.off("unhandledRejection", unhandled);
    destroyTerminal("s1");
  });

  it("a failing reconnect log never reaches the caller", async () => {
    const live = acquireTerminal("s1");
    const failures: (() => unknown)[] = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(new Response("{}", { status: 500 })),
      () => {
        throw new Error("fetch is gone");
      },
    ];
    for (const fail of failures) {
      const socket = live.ws;
      fetchMock.mockImplementation(fail);
      expect(() => reconnectSession("s1")).not.toThrow();
      expect(live.ws).not.toBe(socket);
    }
    expect(fetchMock).toHaveBeenCalledTimes(failures.length);

    // Reading the metric throws: nothing is sent, and the reconnect goes on.
    const socket = live.ws;
    Object.defineProperty(live, "lastMessageAt", {
      get: () => {
        throw new Error("metric");
      },
      set: () => {},
    });
    expect(() => reconnectSession("s1")).not.toThrow();
    expect(live.ws).not.toBe(socket);
    expect(fetchMock).toHaveBeenCalledTimes(failures.length);

    await new Promise((done) => setTimeout(done, 0));
    expect(unhandled).not.toHaveBeenCalled();
  });
});
