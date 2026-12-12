import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useEffect, useRef } from "react";

// The activity channel dials a WebSocket at import time; a socket that never
// closes keeps its reconnect timer out of the timer table.
vi.hoisted(() => {
  class QuietSocket {
    static OPEN = 1;
    readyState = 0;
    onopen: unknown = null;
    onmessage: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    close(): void {}
    send(): void {}
  }
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = QuietSocket;
});

import { TerminalsSurface } from "../TerminalsSurface";
import { useTerminalOrdering } from "../useTerminalOrdering";
import {
  __resetAnswerWaitingForTests,
  dispatch,
  getAnswerWaiting,
  isAnswerHeld,
} from "../answerWaiting";
import {
  _applyEventForTests,
  _resetForTests as resetActivity,
  type ActivityState,
} from "../useTerminalActivityChannel";
import type { LayoutPreset, TileLayout } from "../tileLayout";
import type { TerminalHandle } from "../TerminalView";
import type { SessionMeta } from "../useTerminalSessions";
import { INERT_SPEECH } from "./speech.harness";
import { forgetAnswerPane, getAnswerPaneState, setAnswerPaneOpen } from "../answerPaneState";
import { installMatchMedia } from "../../../test-utils";

const gridProps = vi.fn();
const toolbarProps = vi.fn();
vi.mock("../TerminalToolbar", () => ({
  TerminalToolbar: (props: Record<string, unknown>) => {
    toolbarProps(props);
    return <div />;
  },
}));
const railProps = vi.fn();
vi.mock("../TerminalMobileRail", () => ({
  TerminalMobileRail: (props: Record<string, unknown>) => {
    railProps(props);
    return <div />;
  },
}));

// The pool is the unit under test elsewhere; here we only assert the surface
// routes each gesture to the right entry point.
const sendDismiss = vi.fn();
const reconnectOnActivate = vi.fn();
const reconnectSession = vi.fn();
const reconnectAllDisconnected = vi.fn(() => 0);
vi.mock("../terminalInstances", () => ({
  sendDismiss: (id: string) => sendDismiss(id),
  reconnectOnActivate: (id: string) => reconnectOnActivate(id),
  reconnectSession: (id: string, trigger?: string) =>
    reconnectSession(id, trigger),
  reconnectAllDisconnected: () => reconnectAllDisconnected(),
}));
vi.mock("../TerminalSpine", () => ({ TerminalSpine: () => <div /> }));
// Off by default. When on, the grid mounts a stand-in for each visible cell's
// speech bar, which pushes its voice state on mount and `false` on unmount.
const cells = { mount: false, reading: new Set<string>() };
function CellVoice({ id }: { id: string }) {
  useEffect(() => {
    dispatch(id, { type: "speaking", speaking: cells.reading.has(id) });
    return () => {
      dispatch(id, { type: "speaking", speaking: false });
    };
  }, [id]);
  return null;
}
vi.mock("../TerminalLayoutGrid", () => ({
  TerminalLayoutGrid: (props: Record<string, unknown>) => {
    gridProps(props);
    const hidden = (props.minimisedIds as string[] | undefined) ?? [];
    const visible = (props.sessions as SessionMeta[])
      .map((s) => s.id)
      .filter((id) => !hidden.includes(id));
    return (
      <div data-testid="grid">
        {cells.mount && visible.map((id) => <CellVoice key={id} id={id} />)}
      </div>
    );
  },
}));
const shortcutBarProps = vi.fn();
vi.mock("../TerminalShortcutBar", () => ({
  TerminalShortcutBar: (props: Record<string, unknown>) => {
    shortcutBarProps(props);
    return <div data-testid="shortcut-bar" />;
  },
}));
vi.mock("../TerminalSpineDrawer", () => ({
  TerminalSpineDrawer: () => <div data-testid="spine-drawer" />,
}));

function Harness({
  tiles,
  onPlace,
  onApplyPreset,
  focusedId = null,
  sessions = [],
  handles,
  onFocus = () => {},
  maximized = false,
  onToggleMaximize = () => {},
  minimisedIds,
  onMinimise,
  onRestore,
  onFilter,
  drawerOpen = false,
}: {
  onFilter?: (keep: string[]) => void;
  drawerOpen?: boolean;
  tiles?: TileLayout;
  onPlace?: (layout: TileLayout) => void;
  onApplyPreset?: (preset: LayoutPreset) => void;
  focusedId?: string | null;
  sessions?: SessionMeta[];
  handles?: Map<string, TerminalHandle>;
  onFocus?: (id: string | null) => void;
  maximized?: boolean;
  onToggleMaximize?: () => void;
  minimisedIds?: string[];
  onMinimise?: (id: string) => void;
  onRestore?: (id: string) => void;
}) {
  const ref = useRef<Map<string, TerminalHandle>>(handles ?? new Map());
  return (
    <TerminalsSurface
      currentProject="tailspin"
      repos={[]}
      sessions={sessions}
      focusedId={focusedId}
      onFocus={onFocus}
      onDeleteSession={() => {}}
      onUpdateSession={() => {}}
      allSessions={[]}
      maximized={maximized}
      onToggleMaximize={onToggleMaximize}
      drawerOpen={drawerOpen}
      onSetDrawerOpen={() => {}}
      terminalHandlesRef={ref}
      onCreateTerminal={() => {}}
      onNavTo={() => {}}
      tiles={tiles}
      onPlace={onPlace}
      onApplyPreset={onApplyPreset}
      minimisedIds={minimisedIds}
      onMinimise={onMinimise}
      onRestore={onRestore}
      onFilter={onFilter}
      speech={INERT_SPEECH}
    />
  );
}

describe("TerminalsSurface", () => {
  it("passes the tiling and the placement callback through to TerminalLayoutGrid", () => {
    const tiles = [
      { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
      { sessionId: "b", x: 24, y: 0, w: 24, h: 48 },
    ];
    const onPlace = vi.fn();

    render(<Harness tiles={tiles} onPlace={onPlace} />);

    const props = gridProps.mock.calls.at(-1)?.[0];
    expect(props.tiles).toBe(tiles);
    expect(props.onPlace).toBe(onPlace);
  });

  // The cell header's maximise is back and flips the same surface-wide Max
  // flag as the toolbar; the grid focuses the pressed cell before toggling, so
  // Max shows that cell rather than whichever one had focus.
  it("hands the same maximize callback to the toolbar and the grid", () => {
    render(<Harness />);

    const toolbar = toolbarProps.mock.calls.at(-1)?.[0];
    const grid = gridProps.mock.calls.at(-1)?.[0];
    expect(typeof toolbar.onToggleMaximize).toBe("function");
    expect(toolbar.maximized).toBe(false);
    expect(grid.maximized).toBe(false);
    expect(grid.onToggleMaximize).toBe(toolbar.onToggleMaximize);
  });

  it("wires sessions.length and onApplyPreset into the toolbar's LayoutPresetMenu", () => {
    const onApplyPreset = vi.fn();
    render(<Harness onApplyPreset={onApplyPreset} />);

    const props = toolbarProps.mock.calls.at(-1)?.[0];
    expect(props.sessions).toEqual([]);
    expect(props.onApplyPreset).toBe(onApplyPreset);
  });
});

/**
 * Mockup S: on a phone the global corner ☰ is the one menu, so the surface
 * mounts no spine drawer there — not even with the drawer flag set — and the
 * rail gets no handle to open one. The desktop spine and its drawer stay.
 */
describe("TerminalsSurface mobile menu", () => {
  const nativeMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  afterEach(() => {
    if (nativeMatchMedia)
      Object.defineProperty(window, "matchMedia", nativeMatchMedia);
    else delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("terminals surface mounts no spine drawer on mobile", () => {
    installMatchMedia({ mobile: true });
    render(<Harness drawerOpen />);

    expect(screen.queryByTestId("spine-drawer")).not.toBeInTheDocument();
    expect(railProps.mock.calls.at(-1)?.[0]).not.toHaveProperty("onOpenDrawer");
  });

  it("the desktop spine still opens the drawer", () => {
    installMatchMedia({ mobile: false });
    render(<Harness drawerOpen />);

    expect(screen.getByTestId("spine-drawer")).toBeInTheDocument();
  });
});

describe("TerminalsSurface reconnect wiring", () => {
  beforeEach(() => {
    sendDismiss.mockClear();
    reconnectOnActivate.mockClear();
    reconnectSession.mockClear();
    reconnectAllDisconnected.mockClear();
    reconnectAllDisconnected.mockReturnValue(0);
    gridProps.mockClear();
    toolbarProps.mockClear();
    railProps.mockClear();
  });

  /** The onFocus every surface is handed — TerminalsSurface's handleFocus. */
  function handleFocus(): (id: string | null) => void {
    return gridProps.mock.calls.at(-1)![0].onFocus as (
      id: string | null,
    ) => void;
  }

  it("focusing a disconnected session reconnects it", () => {
    render(<Harness />);

    handleFocus()("s1");

    // The pool's own guard decides; the surface asks unconditionally, after
    // the attention LED is dismissed as before.
    expect(sendDismiss).toHaveBeenCalledWith("s1");
    expect(reconnectOnActivate).toHaveBeenCalledWith("s1");
  });

  it("focusing a connected session does not reconnect", () => {
    // Guarded in the pool, so the surface's contract is only that it asks with
    // the id it focused — never that it reconnects something else.
    render(<Harness />);

    handleFocus()("s2");

    expect(reconnectOnActivate).toHaveBeenCalledTimes(1);
    expect(reconnectOnActivate).toHaveBeenCalledWith("s2");
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it("clearing focus does not reconnect", () => {
    render(<Harness />);

    handleFocus()(null);

    expect(reconnectOnActivate).not.toHaveBeenCalled();
    expect(sendDismiss).not.toHaveBeenCalled();
  });

  it("the Reconnect control reconnects every disconnected session", () => {
    reconnectAllDisconnected.mockReturnValue(2);
    render(<Harness focusedId="s1" />);

    (toolbarProps.mock.calls.at(-1)![0].onReconnect as () => void)();

    expect(reconnectAllDisconnected).toHaveBeenCalledTimes(1);
    // The focused session is already in the fan-out — reconnecting it again
    // would double its log line.
    expect(reconnectSession).not.toHaveBeenCalled();
  });

  it("the Reconnect control falls back to the focused session when nothing is disconnected", () => {
    render(<Harness focusedId="s1" />);

    (toolbarProps.mock.calls.at(-1)![0].onReconnect as () => void)();

    expect(reconnectAllDisconnected).toHaveBeenCalledTimes(1);
    expect(reconnectSession).toHaveBeenCalledWith("s1", undefined);
  });

  it("the mobile rail Reconnect uses the same fan-out", () => {
    reconnectAllDisconnected.mockReturnValue(3);
    render(<Harness focusedId="s1" />);

    (railProps.mock.calls.at(-1)![0].onReconnect as () => void)();

    expect(reconnectAllDisconnected).toHaveBeenCalledTimes(1);
    expect(reconnectSession).not.toHaveBeenCalled();
  });
});

function session(id: string): SessionMeta {
  return { id, name: id, project: "tailspin", cwd: "/", pid: 1, createdAt: "" };
}

describe("TerminalsSurface shortcut bar visibility", () => {
  afterEach(() => {
    forgetAnswerPane("s1");
    forgetAnswerPane("s2");
    forgetAnswerPane("other");
  });

  it("the shortcut bar is absent while a visible session's answer pane is open", () => {
    setAnswerPaneOpen("s1", true);

    render(<Harness sessions={[session("s1"), session("s2")]} />);

    expect(screen.queryByTestId("shortcut-bar")).toBeNull();
  });

  it("the shortcut bar returns when the pane closes", () => {
    setAnswerPaneOpen("s1", true);

    const { rerender } = render(
      <Harness sessions={[session("s1"), session("s2")]} />,
    );
    expect(screen.queryByTestId("shortcut-bar")).toBeNull();

    setAnswerPaneOpen("s1", false);
    rerender(<Harness sessions={[session("s1"), session("s2")]} />);

    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  it("another surface's open pane does not hide this surface's bar", () => {
    setAnswerPaneOpen("other", true);

    render(<Harness sessions={[session("s1"), session("s2")]} />);

    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  // On mobile every session stays mounted and one is shown; a hidden session's
  // pane can auto-open when its agent answers, and must not take the bar away
  // from the terminal on screen.
  it("a pane open on a hidden session does not withhold the shortcut bar", () => {
    setAnswerPaneOpen("s2", true);

    render(
      <Harness focusedId="s1" sessions={[session("s1"), session("s2")]} />,
    );

    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  it("the visible session's open pane withholds the bar and closing it brings it back", () => {
    setAnswerPaneOpen("s1", true);

    render(
      <Harness focusedId="s1" sessions={[session("s1"), session("s2")]} />,
    );
    expect(screen.queryByTestId("shortcut-bar")).toBeNull();

    act(() => setAnswerPaneOpen("s1", false));

    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  it("switching onto a session with an open pane withholds the bar", () => {
    setAnswerPaneOpen("s2", true);
    const sessions = [session("s1"), session("s2")];

    const { rerender } = render(
      <Harness focusedId="s1" sessions={sessions} />,
    );
    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();

    rerender(<Harness focusedId="s2" sessions={sessions} />);
    expect(screen.queryByTestId("shortcut-bar")).toBeNull();

    rerender(<Harness focusedId="s1" sessions={sessions} />);
    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  it("with nothing focused the first session's pane decides", () => {
    const sessions = [session("s1"), session("s2")];
    setAnswerPaneOpen("s1", true);

    const { rerender } = render(<Harness sessions={sessions} />);
    expect(screen.queryByTestId("shortcut-bar")).toBeNull();

    act(() => {
      setAnswerPaneOpen("s1", false);
      setAnswerPaneOpen("s2", true);
    });
    rerender(<Harness sessions={sessions} />);

    expect(screen.queryByTestId("shortcut-bar")).not.toBeNull();
  });

  it("the shortcut bar sends to the visible session when the stored focus is stale", () => {
    const handle = (id: string) => ({
      sessionId: id,
      send: vi.fn(),
      focus: vi.fn(),
      getBufferSnapshot: vi.fn(),
    });
    const s1 = handle("s1");
    const s2 = handle("s2");
    const gone = handle("gone");
    const handles = new Map<string, TerminalHandle>([
      ["s1", s1 as unknown as TerminalHandle],
      ["s2", s2 as unknown as TerminalHandle],
      ["gone", gone as unknown as TerminalHandle],
    ]);
    const sessions = [session("s1"), session("s2")];
    const bar = () =>
      shortcutBarProps.mock.calls.at(-1)![0] as {
        onSend: (data: string) => void;
        onToggleKeyboard: () => void;
      };

    const { rerender } = render(
      <Harness focusedId="gone" sessions={sessions} handles={handles} />,
    );
    bar().onSend("\x1b");
    bar().onToggleKeyboard();

    expect(s1.send).toHaveBeenCalledWith("\x1b");
    expect(s1.focus).toHaveBeenCalled();
    expect(gone.send).not.toHaveBeenCalled();
    expect(gone.focus).not.toHaveBeenCalled();

    rerender(<Harness focusedId="s2" sessions={sessions} handles={handles} />);
    bar().onSend("\t");

    expect(s2.send).toHaveBeenCalledWith("\t");
  });

  it("the shortcut bar sends nothing when there are no sessions", () => {
    const gone = {
      sessionId: "gone",
      send: vi.fn(),
      focus: vi.fn(),
      getBufferSnapshot: vi.fn(),
    };
    const handles = new Map<string, TerminalHandle>([
      ["gone", gone as unknown as TerminalHandle],
    ]);

    render(<Harness focusedId="gone" sessions={[]} handles={handles} />);
    const bar = shortcutBarProps.mock.calls.at(-1)![0] as {
      onSend: (data: string) => void;
      onToggleKeyboard: () => void;
    };

    expect(() => {
      bar.onSend("x");
      bar.onToggleKeyboard();
    }).not.toThrow();
    expect(gone.send).not.toHaveBeenCalled();
    expect(gone.focus).not.toHaveBeenCalled();
  });
});

describe("TerminalsSurface minimise", () => {
  const four = () => [session("a"), session("b"), session("c"), session("d")];

  beforeEach(() => {
    gridProps.mockClear();
    toolbarProps.mockClear();
    railProps.mockClear();
    sendDismiss.mockClear();
    reconnectOnActivate.mockClear();
  });

  /** The minimise entry point the grid's cell headers are handed. */
  const minimise = (id: string) =>
    (gridProps.mock.calls.at(-1)![0].onMinimise as (id: string) => void)(id);

  it("minimising the focused session focuses the next visible one", () => {
    const onFocus = vi.fn();
    const onMinimise = vi.fn();

    const { rerender } = render(
      <Harness
        sessions={four()}
        focusedId="b"
        minimisedIds={["c"]}
        onFocus={onFocus}
        onMinimise={onMinimise}
      />,
    );
    minimise("b");

    // c is minimised, so the next visible session after b is d.
    expect(onMinimise).toHaveBeenCalledWith("b");
    expect(onFocus).toHaveBeenLastCalledWith("d");

    // Wraps to the first visible session.
    onFocus.mockClear();
    rerender(
      <Harness
        sessions={four()}
        focusedId="d"
        minimisedIds={["c"]}
        onFocus={onFocus}
        onMinimise={onMinimise}
      />,
    );
    minimise("d");
    expect(onFocus).toHaveBeenLastCalledWith("a");

    // Minimising an unfocused session leaves focus where it is.
    onFocus.mockClear();
    minimise("b");
    expect(onFocus).not.toHaveBeenCalled();
  });

  // ADR 0010: only a user activation is consent to reconnect. The session that
  // inherits focus from a minimise was not chosen, so it is neither reconnected
  // nor has its "done" LED dismissed.
  it("minimising the focused session moves focus without reconnecting or dismissing the next one", () => {
    const onFocus = vi.fn();

    render(
      <Harness
        sessions={four()}
        focusedId="b"
        onFocus={onFocus}
        onMinimise={() => {}}
      />,
    );
    minimise("b");

    expect(onFocus).toHaveBeenLastCalledWith("c");
    expect(reconnectOnActivate).not.toHaveBeenCalled();
    expect(sendDismiss).not.toHaveBeenCalled();
  });

  it("a refused minimise changes nothing: last visible session or one already minimised", () => {
    const onFocus = vi.fn();
    const onMinimise = vi.fn();
    const onToggleMaximize = vi.fn();

    render(
      <Harness
        sessions={[session("a"), session("b")]}
        focusedId="a"
        maximized
        minimisedIds={["b"]}
        onFocus={onFocus}
        onMinimise={onMinimise}
        onToggleMaximize={onToggleMaximize}
      />,
    );

    // a is the only visible session: the grid must not empty, Max stays on.
    minimise("a");
    // b is already out of the grid.
    minimise("b");

    expect(onMinimise).not.toHaveBeenCalled();
    expect(onToggleMaximize).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("the shortcut bar never targets a minimised session", () => {
    const handle = (id: string) => ({
      sessionId: id,
      send: vi.fn(),
      focus: vi.fn(),
      getBufferSnapshot: vi.fn(),
    });
    const a = handle("a");
    const b = handle("b");
    const handles = new Map<string, TerminalHandle>([
      ["a", a as unknown as TerminalHandle],
      ["b", b as unknown as TerminalHandle],
    ]);

    // Focus still names a, but a is minimised: the visible session is b.
    render(
      <Harness
        sessions={[session("a"), session("b")]}
        focusedId="a"
        minimisedIds={["a"]}
        handles={handles}
      />,
    );
    (shortcutBarProps.mock.calls.at(-1)![0] as { onSend: (d: string) => void }).onSend("x");

    expect(b.send).toHaveBeenCalledWith("x");
    expect(a.send).not.toHaveBeenCalled();
  });

  it("minimising the maximised session returns to the grid", () => {
    const onToggleMaximize = vi.fn();
    const onMinimise = vi.fn();

    render(
      <Harness
        sessions={four()}
        focusedId="a"
        maximized
        onToggleMaximize={onToggleMaximize}
        onMinimise={onMinimise}
      />,
    );

    // A session Max is not showing: Max stays on.
    minimise("c");
    expect(onToggleMaximize).not.toHaveBeenCalled();

    minimise("a");
    expect(onMinimise).toHaveBeenLastCalledWith("a");
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("restoring a session focuses it", () => {
    const onFocus = vi.fn();
    const onRestore = vi.fn();

    render(
      <Harness
        sessions={four()}
        focusedId="a"
        minimisedIds={["c"]}
        onFocus={onFocus}
        onRestore={onRestore}
      />,
    );

    // From the desktop tray…
    (toolbarProps.mock.calls.at(-1)![0].onRestore as (id: string) => void)("c");
    expect(onRestore).toHaveBeenCalledWith("c");
    expect(onFocus).toHaveBeenLastCalledWith("c");

    // …and from the mobile rail's aggregate.
    onFocus.mockClear();
    (railProps.mock.calls.at(-1)![0].onRestore as (id: string) => void)("c");
    expect(onFocus).toHaveBeenLastCalledWith("c");
  });

  // Picking a minimised session anywhere else — the desktop spine, the drawer, a
  // sidebar row, a notification — lands as focus on it. Focus on a session the
  // grid does not show would leave Max, the mobile view and the focus-driven
  // controls on another terminal, so the pick brings it back.
  it("focus landing on a minimised session restores it", () => {
    const onRestore = vi.fn();
    const { rerender } = render(
      <Harness sessions={four()} focusedId="a" minimisedIds={["c"]} onRestore={onRestore} />,
    );
    expect(onRestore).not.toHaveBeenCalled();

    rerender(
      <Harness sessions={four()} focusedId="c" minimisedIds={["c"]} onRestore={onRestore} />,
    );
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith("c");
  });
});

describe("TerminalsSurface Attention filter", () => {
  // A focused idle, B busy, C attention, D idle.
  const FOUR = [session("a"), session("b"), session("c"), session("d")];
  const IDS = FOUR.map((s) => s.id);
  let at = 0;
  const activity = (id: string, state: ActivityState) => {
    at += 1;
    _applyEventForTests({ sessionId: id, state, at });
  };
  const onFilter = vi.fn();

  /** The surface over the real ordering hook, as both hosts wire it. */
  function OrderedHarness({ sessions = FOUR }: { sessions?: SessionMeta[] }) {
    const ordering = useTerminalOrdering("tailspin", sessions);
    const { syncIds } = ordering;
    useEffect(() => syncIds(sessions.map((s) => s.id)), [syncIds, sessions]);
    const ref = useRef<Map<string, TerminalHandle>>(new Map());
    return (
      <TerminalsSurface
        currentProject="tailspin"
        repos={[]}
        sessions={ordering.orderedSessions}
        focusedId="a"
        onFocus={() => {}}
        onDeleteSession={() => {}}
        onUpdateSession={() => {}}
        allSessions={[]}
        maximized={false}
        onToggleMaximize={() => {}}
        drawerOpen={false}
        onSetDrawerOpen={() => {}}
        terminalHandlesRef={ref}
        onCreateTerminal={() => {}}
        onNavTo={() => {}}
        tiles={ordering.tiles}
        onPlace={ordering.placeTiles}
        minimisedIds={ordering.minimisedIds}
        onMinimise={ordering.minimise}
        onRestore={ordering.restore}
        onFilter={(keep) => {
          onFilter(keep);
          ordering.filter(keep);
        }}
        speech={INERT_SPEECH}
      />
    );
  }

  const lastGrid = () => gridProps.mock.calls.at(-1)![0] as Record<string, unknown>;
  const pressToolbar = () =>
    act(() => (toolbarProps.mock.calls.at(-1)![0].onAttentionFilter as () => void)());
  const pressRail = () =>
    act(() => (railProps.mock.calls.at(-1)![0].onAttentionFilter as () => void)());

  beforeEach(() => {
    // The busy spell's own debounce never elapses here: only the press hands over.
    vi.useFakeTimers();
    localStorage.clear();
    resetActivity();
    __resetAnswerWaitingForTests();
    at = 0;
    cells.mount = false;
    cells.reading.clear();
    onFilter.mockClear();
    gridProps.mockClear();
    toolbarProps.mockClear();
    railProps.mockClear();
    sendDismiss.mockClear();
    reconnectOnActivate.mockClear();
    reconnectSession.mockClear();
    reconnectAllDisconnected.mockClear();
    // Pane state is module-level: an earlier test's open pane must not leak in.
    for (const id of IDS) forgetAnswerPane(id);
    activity("b", "busy");
    activity("c", "attention");
    // Sessions are watched from creation, as `terminalInstances` does.
    for (const id of IDS) dispatch(id, { type: "watch" });
  });

  afterEach(() => {
    for (const id of IDS) forgetAnswerPane(id);
    resetActivity();
    __resetAnswerWaitingForTests();
    cells.mount = false;
    vi.useRealTimers();
  });

  it("Attention filter press keeps busy, attention and focused sessions", () => {
    render(<OrderedHarness />);
    expect(lastGrid().minimisedIds).toEqual([]);

    pressToolbar();

    expect(onFilter).toHaveBeenCalledWith(["a", "b", "c"]);
    expect(lastGrid().minimisedIds).toEqual(["d"]);
    // D sits in the tray/counter on both chromes.
    expect(toolbarProps.mock.calls.at(-1)![0].minimisedIds).toEqual(["d"]);
    expect(railProps.mock.calls.at(-1)![0].minimisedIds).toEqual(["d"]);
  });

  // The global view does not reconcile focus when a session leaves the list, so
  // the stored focus can name a gone session; the session on screen stands in.
  it("Attention filter keeps the session on screen when the stored focus is stale", () => {
    render(<Harness sessions={FOUR} focusedId="gone" maximized onFilter={onFilter} />);

    pressToolbar();

    expect(onFilter).toHaveBeenCalledWith(["a", "b", "c"]);
  });

  it("Attention filter with a stale focus over all-idle sessions keeps the one on screen", () => {
    resetActivity();
    render(<Harness sessions={FOUR} focusedId="gone" onFilter={onFilter} />);

    pressRail();

    expect(onFilter).toHaveBeenCalledWith(["a"]);
  });

  it("Attention filter restores a minimised busy session", () => {
    render(<OrderedHarness />);
    act(() => (lastGrid().onMinimise as (id: string) => void)("b"));
    expect(lastGrid().minimisedIds).toEqual(["b"]);

    pressRail();

    expect(lastGrid().minimisedIds).toEqual(["d"]);
  });

  it("Attention filter puts busy kept cells on the wave and leaves attention cells on their answer", () => {
    render(<OrderedHarness />);
    expect(getAnswerWaiting("b").waiting).toBe(false);

    pressToolbar();

    expect(getAnswerWaiting("b").waiting).toBe(true);
    expect(getAnswerWaiting("c").waiting).toBe(false);
    expect(getAnswerWaiting("a").waiting).toBe(false);
  });

  // The wave is asked for after the commit: the restored cell's bar has pushed
  // its real voice state by then, so the deferral is armed against it.
  it("a restored busy cell whose voice reads hands over only when it falls silent", () => {
    cells.mount = true;
    cells.reading.add("b");
    render(<OrderedHarness />);
    act(() => (lastGrid().onMinimise as (id: string) => void)("b"));

    pressToolbar();

    expect(lastGrid().minimisedIds).toEqual(["d"]);
    expect(getAnswerWaiting("b").waiting).toBe(false);

    act(() => dispatch("b", { type: "speaking", speaking: false }));
    expect(getAnswerWaiting("b").waiting).toBe(true);
  });

  it("Attention filter does not move focus, reconnect, dismiss attention or change Max", () => {
    const onFocus = vi.fn();
    const onToggleMaximize = vi.fn();
    setAnswerPaneOpen("c", true);
    const panes = () => IDS.map((id) => getAnswerPaneState(id).open);
    expect(panes()).toEqual([false, false, true, false]);
    render(
      <Harness
        sessions={FOUR}
        focusedId="a"
        maximized
        onFocus={onFocus}
        onToggleMaximize={onToggleMaximize}
        onFilter={onFilter}
      />,
    );

    pressToolbar();
    pressRail();

    expect(onFilter).toHaveBeenCalledTimes(2);
    expect(onFocus).not.toHaveBeenCalled();
    expect(onToggleMaximize).not.toHaveBeenCalled();
    expect(sendDismiss).not.toHaveBeenCalled();
    expect(reconnectOnActivate).not.toHaveBeenCalled();
    expect(reconnectSession).not.toHaveBeenCalled();
    expect(reconnectAllDisconnected).not.toHaveBeenCalled();
    expect(panes()).toEqual([false, false, true, false]);
  });

  it("a rerender after the press does not re-arm the wave", () => {
    const { rerender } = render(<OrderedHarness />);
    pressToolbar();
    expect(getAnswerWaiting("b").waiting).toBe(true);

    // The user steps off the wave; a later render must not put it back.
    act(() => dispatch("b", { type: "hold" }));
    expect(isAnswerHeld("b")).toBe(true);
    rerender(<OrderedHarness sessions={[...FOUR]} />);
    act(() => activity("d", "busy"));

    expect(isAnswerHeld("b")).toBe(true);
    expect(getAnswerWaiting("b").waiting).toBe(false);
  });

  it("later activity changes do not re-filter", () => {
    render(<OrderedHarness />);
    pressToolbar();
    expect(lastGrid().minimisedIds).toEqual(["d"]);

    act(() => {
      activity("b", "idle");
      activity("d", "busy");
    });

    expect(onFilter).toHaveBeenCalledTimes(1);
    expect(lastGrid().minimisedIds).toEqual(["d"]);
  });

  it("a repeated press with nothing changed is a no-op", () => {
    render(<OrderedHarness />);
    pressToolbar();
    const tiles = lastGrid().tiles;
    const minimised = lastGrid().minimisedIds;

    pressToolbar();

    expect(onFilter).toHaveBeenCalledTimes(2);
    expect(lastGrid().tiles).toBe(tiles);
    expect(lastGrid().minimisedIds).toBe(minimised);
  });
});

describe("TerminalsSurface swipe-ordered rail", () => {
  const THREE = [
    { ...session("a"), project: "alpha" },
    { ...session("b"), project: "beta" },
    { ...session("c"), project: "gamma" },
  ];
  let at = 0;
  const activity = (id: string, state: ActivityState) => {
    at += 1;
    _applyEventForTests({ sessionId: id, state, at });
  };
  const lastRail = () => railProps.mock.calls.at(-1)![0] as Record<string, unknown>;

  beforeEach(() => {
    installMatchMedia({ mobile: true });
    resetActivity();
    at = 0;
    railProps.mockClear();
  });
  afterEach(() => resetActivity());

  const onFocus = vi.fn();
  function renderSurface(railInSwipeOrder?: boolean) {
    const ref = { current: new Map<string, TerminalHandle>() };
    return render(
      <TerminalsSurface
        currentProject=""
        repos={undefined}
        sessions={THREE}
        focusedId="a"
        onFocus={onFocus}
        onDeleteSession={() => {}}
        onUpdateSession={() => {}}
        allSessions={THREE}
        maximized={false}
        onToggleMaximize={() => {}}
        drawerOpen={false}
        onSetDrawerOpen={() => {}}
        terminalHandlesRef={ref}
        onCreateTerminal={() => {}}
        onNavTo={() => {}}
        speech={INERT_SPEECH}
        railInSwipeOrder={railInSwipeOrder}
      />,
    );
  }

  it("global view re-orders the rail when a session enters attention", () => {
    renderSurface(true);
    expect(lastRail().order).toEqual(["a", "b", "c"]);

    act(() => activity("c", "attention"));
    expect(lastRail().order).toEqual(["c", "a", "b"]);
    act(() => activity("b", "busy"));
    expect(lastRail().order).toEqual(["c", "b", "a"]);
    // The rail's focus callback still reaches the host after a re-order
    // (the rail is mocked here; real dot taps are covered in its own tests).
    act(() => (lastRail().onFocus as (id: string) => void)("c"));
    expect(onFocus).toHaveBeenLastCalledWith("c");
  });

  it("desktop global view passes no order to the rail", () => {
    installMatchMedia({ mobile: false });
    renderSurface(true);
    act(() => activity("c", "attention"));
    expect(lastRail().order).toBeUndefined();
  });

  it("the project tab's rail gets no order", () => {
    renderSurface();
    act(() => activity("c", "attention"));
    expect(lastRail().order).toBeUndefined();
  });
});
