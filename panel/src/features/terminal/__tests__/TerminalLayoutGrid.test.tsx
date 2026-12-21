import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TerminalLayoutGrid } from "../TerminalLayoutGrid";
import { TerminalToolbar } from "../TerminalToolbar";
import type { SessionMeta } from "../useTerminalSessions";
import type { CellSpeechState } from "../../speech/types";
import { getLayoutPresets, expandPreset, type TileLayout } from "../tileLayout";
import type { ConnectionState } from "../terminalInstances";
import { reconnectSession, sendDismiss } from "../terminalInstances";
import { useTerminalOrdering } from "../useTerminalOrdering";
import { preferences } from "../../../preferences/declarations";
import { writePreference } from "../../../preferences/store";
import {
  TEST_PROJECT_COLORS,
  installProjectColors,
  rgb,
} from "./projectColors.harness";
import { INERT_SPEECH } from "./speech.harness";
import { _applyEventForTests, _resetForTests } from "../useTerminalActivityChannel";
import { installMatchMedia } from "../../../test-utils";

// Connection state is per-browser and lives in the terminal instance pool.
// Stub the two leaf reads the disconnected badge makes so a cell can be put
// into the disconnected state without standing up a socket.
const conn = vi.hoisted(() => ({
  state: "connected" as ConnectionState,
  exited: false,
}));

vi.mock("../useTerminalConnection", () => ({
  useTerminalConnection: () => conn.state,
}));

vi.mock("../terminalInstances", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../terminalInstances")>();
  return {
    ...actual,
    hasExited: () => conn.exited,
    reconnectSession: vi.fn(),
    // The cell header's speak control clears an attention LED, and that goes
    // out as a frame on the session's socket. Spied rather than left to the
    // real one, which has no instance to write to here and would be a silent
    // no-op — the assertion would then be on nothing at all.
    sendDismiss: vi.fn(),
  };
});

beforeEach(() => {
  conn.state = "connected";
  conn.exited = false;
  vi.mocked(reconnectSession).mockClear();
  vi.mocked(sendDismiss).mockClear();
  _resetForTests();
});

// TerminalView pulls in xterm which cannot render in jsdom; stub it.
// The stub also calls onReady with a fake handle that returns a one-line
// snapshot, so the reader button (which depends on getBufferSnapshot) can
// be exercised in tests without xterm.
vi.mock("../TerminalView", async () => {
  const React = await import("react");
  return {
    TerminalView: ({
      sessionId,
      onReady,
    }: {
      sessionId: string;
      onReady?: (h: {
        sessionId: string;
        send: (d: string) => void;
        focus: () => void;
        getBufferSnapshot: () => unknown;
      }) => void;
    }) => {
      React.useEffect(() => {
        onReady?.({
          sessionId,
          send: () => {},
          focus: () => {},
          getBufferSnapshot: () => ({
            lines: [[{ text: "hello" }]],
            viewportTopIndex: 0,
            viewportBottomIndex: 0,
            pageSize: 1,
            pixelWidth: 600,
            fontSize: 13,
            defaultFg: "#fff",
            defaultBg: "#000",
          }),
        });
      }, [sessionId]);
      return <div data-testid={`terminal-view-${sessionId}`} />;
    },
  };
});

// TerminalActivityLed reads activity state — stub to keep tests focused.
vi.mock("../TerminalActivityLed", () => ({
  TerminalActivityLed: () => <span data-testid="activity-led" />,
}));

beforeAll(() => {
  // jsdom does not implement matchMedia
  installMatchMedia();
});

function makeSession(overrides: Partial<SessionMeta> = {}): SessionMeta {
  return {
    id: "s1",
    name: "claude-ch",
    project: "ch",
    cwd: "/tmp",
    pid: 1234,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function renderGrid(
  overrides: Partial<Parameters<typeof TerminalLayoutGrid>[0]> = {},
) {
  const sessions = overrides.sessions ?? [makeSession()];
  const props = {
    sessions,
    focusedId: sessions[0]?.id ?? null,
    maximized: false,
    onFocus: vi.fn(),
    onExit: vi.fn(),
    onReady: vi.fn(),
    onPlace: vi.fn(),
    // Speech is required, and these suites are not about it.
    speech: INERT_SPEECH,
    ...overrides,
  };
  const result = render(<TerminalLayoutGrid {...props} />);
  return { ...props, ...result };
}

describe("TerminalLayoutGrid — confirm close flow", () => {
  it("× click opens confirm modal and does NOT call onExit", () => {
    const onExit = vi.fn();
    renderGrid({ onExit });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByTitle("Kill session")[0]);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("× → Close button confirms and calls onExit with session id", () => {
    const onExit = vi.fn();
    const session = makeSession({ id: "abc-123", name: "claude-ch" });
    renderGrid({ sessions: [session], focusedId: session.id, onExit });

    fireEvent.click(screen.getAllByTitle("Kill session")[0]);
    fireEvent.click(screen.getByRole("button", { name: /^close$/i }));

    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith("abc-123");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("× → Cancel closes modal without calling onExit", () => {
    const onExit = vi.fn();
    renderGrid({ onExit });

    fireEvent.click(screen.getAllByTitle("Kill session")[0]);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(onExit).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("a task session's × asks about its todo instead of the plain confirmation", () => {
    const onExit = vi.fn();
    const task = makeSession({ id: "t1", name: "Rotate key", todo: { project: "motyl", taskId: "x1" } });
    renderGrid({ sessions: [task], focusedId: task.id, onExit });

    fireEvent.click(screen.getAllByTitle("Kill session")[0]);

    expect(screen.getByRole("dialog", { name: "Close the task too?" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(onExit).not.toHaveBeenCalled();
  });
});

describe("TerminalLayoutGrid — viewport reader (printer button + Cmd/Ctrl+U)", () => {
  it("clicking the reader button opens the viewport modal", () => {
    const session = makeSession({ id: "s-eye-click" });
    renderGrid({ sessions: [session], focusedId: session.id });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`terminal-cell-reader-${session.id}`));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  // Two cells, the first focused: the shortcut opens the focused cell's modal
  // only (one dialog, never the unfocused cell's), and the modifier set must be
  // exact. Pressing it again with the modal open toggles it closed.
  it.each<[label: string, modifiers: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }, opens: boolean]>([
    ["Cmd+U opens the focused cell's modal and toggles it closed", { metaKey: true }, true],
    ["Ctrl+U opens the focused cell's modal and toggles it closed", { ctrlKey: true }, true],
    ["plain U (no modifier) does NOT open the modal", {}, false],
    ["Cmd+Shift+U is ignored (modifier set must be exact)", { metaKey: true, shiftKey: true }, false],
  ])("%s", (_label, modifiers, opens) => {
    const a = makeSession({ id: "s-a" });
    const b = makeSession({ id: "s-b" });
    renderGrid({ sessions: [a, b], focusedId: a.id });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "u", ...modifiers });

    const dialogs = screen.queryAllByRole("dialog");
    expect(dialogs).toHaveLength(opens ? 1 : 0);
    if (!opens) return;
    expect(dialogs[0].getAttribute("aria-labelledby")).toBe("viewport-modal-title");

    fireEvent.keyDown(window, { key: "u", ...modifiers });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Esc closes the modal even when an xterm-style bubble listener would swallow it", () => {
    const session = makeSession({ id: "s-esc-close" });
    renderGrid({ sessions: [session], focusedId: session.id });

    // Stand-in for xterm's bubble-phase handler that would normally consume
    // Escape. The modal listener uses capture phase + stopPropagation so
    // this should never fire while the modal is open.
    const xtermLikeHandler = vi.fn();
    window.addEventListener("keydown", xtermLikeHandler);

    fireEvent.click(screen.getByTestId(`terminal-cell-reader-${session.id}`));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(xtermLikeHandler).not.toHaveBeenCalled();

    window.removeEventListener("keydown", xtermLikeHandler);
  });
});

// jsdom has no DragEvent constructor, so Testing Library's drag helpers drop
// clientX/clientY. Dispatch a MouseEvent of the same type instead.
function dragOverAt(
  el: HTMLElement,
  clientX: number,
  clientY: number,
  modifiers: { shiftKey?: boolean; ctrlKey?: boolean } = {},
) {
  fireEvent(
    el,
    new MouseEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      ...modifiers,
    }),
  );
}

const tilesFor = (ids: string[]): TileLayout =>
  expandPreset(ids, getLayoutPresets(ids.length)[0]);

const areaOf = (el: HTMLElement) => `${el.style.gridColumn}|${el.style.gridRow}`;

function cellsByArea() {
  return screen
    .getAllByTitle("Drag to place this terminal")
    .map((header) => header.parentElement as HTMLElement)
    .map(areaOf);
}

describe("TerminalLayoutGrid — tiling", () => {
  it("renders session count matching cells across counts 1-7 using the default preset", () => {
    for (const count of [1, 2, 3, 4, 5, 6, 7]) {
      const sessions = Array.from({ length: count }, (_, i) =>
        makeSession({ id: `s${i}`, name: `t${i}` }),
      );
      const { unmount } = renderGrid({ sessions, tiles: [] });
      expect(screen.getAllByTitle("Drag to place this terminal")).toHaveLength(count);
      unmount();
    }
  });

  it("places each session with the grid-area its tile describes", () => {
    const sessions = [
      makeSession({ id: "a", name: "a" }),
      makeSession({ id: "b", name: "b" }),
    ];
    renderGrid({
      sessions,
      tiles: [
        { sessionId: "a", x: 0, y: 0, w: 48, h: 16 },
        { sessionId: "b", x: 0, y: 16, w: 48, h: 32 },
      ],
    });

    expect(cellsByArea()).toEqual([
      "1 / span 48|1 / span 16",
      "1 / span 48|17 / span 32",
    ]);
  });

  it("renders one CSS grid of 48 by 48 tracks and no gutter drop zones", () => {
    renderGrid({
      sessions: [makeSession({ id: "a" }), makeSession({ id: "b" })],
      tiles: tilesFor(["a", "b"]),
    });

    const grid = screen.getByTestId("terminal-grid");
    expect(grid.style.gridTemplateColumns).toBe("repeat(48, 1fr)");
    expect(grid.style.gridTemplateRows).toBe("repeat(48, 1fr)");
    expect(screen.queryByTestId("terminal-grid-gutter-0")).toBeNull();
  });

  it("falls back to the default preset when no tiles are passed", () => {
    renderGrid({
      sessions: [makeSession({ id: "a" }), makeSession({ id: "b" })],
      tiles: [],
    });

    expect(cellsByArea()).toEqual([
      "1 / span 24|1 / span 48",
      "25 / span 24|1 / span 48",
    ]);
  });

  it("the fallback tiling leaves minimised sessions out", () => {
    renderGrid({
      sessions: [makeSession({ id: "a" }), makeSession({ id: "b" }), makeSession({ id: "c" })],
      minimisedIds: ["b"],
      tiles: [],
    });

    // The two-session default preset over a and c, not the three-session one.
    expect(cellsByArea()).toEqual([
      "1 / span 24|1 / span 48",
      "25 / span 24|1 / span 48",
    ]);
    expect(screen.queryByTestId("terminal-view-b")).toBeNull();
  });

  it("Max shows a visible session even when focus names a minimised one", () => {
    renderGrid({
      sessions: [makeSession({ id: "a" }), makeSession({ id: "b" })],
      maximized: true,
      focusedId: "a",
      minimisedIds: ["a"],
      tiles: tilesFor(["b"]),
    });

    const shown = (id: string) =>
      (screen.getByTestId(`terminal-view-${id}`).closest(".absolute.inset-0") as HTMLElement)
        .style.visibility;
    expect(shown("b")).toBe("visible");
    expect(shown("a")).toBe("hidden");
  });

  it("three visible sessions render as three equal columns", () => {
    renderGrid({
      sessions: [
        makeSession({ id: "a" }),
        makeSession({ id: "b" }),
        makeSession({ id: "c" }),
        makeSession({ id: "d" }),
      ],
      minimisedIds: ["c"],
      tiles: [],
    });

    // Three visible of four: one row of three 16-zone columns, full height.
    expect(cellsByArea()).toEqual([
      "1 / span 16|1 / span 48",
      "17 / span 16|1 / span 48",
      "33 / span 16|1 / span 48",
    ]);
  });

  it("mobile/maximized rendering is unaffected by the tiling", () => {
    const sessions = [makeSession({ id: "a" }), makeSession({ id: "b" })];
    renderGrid({
      sessions,
      maximized: true,
      focusedId: "b",
      tiles: tilesFor(["a", "b"]),
    });

    // Every session stays mounted so its terminal state survives the toggle.
    expect(screen.getAllByTitle("Drag to place this terminal")).toHaveLength(2);
    expect(screen.queryByTestId("terminal-grid")).toBeNull();
  });
});

describe("TerminalLayoutGrid — placement drag", () => {
  const sessions = [
    makeSession({ id: "a", name: "a" }),
    makeSession({ id: "b", name: "b" }),
    makeSession({ id: "c", name: "c" }),
  ];
  const tiles: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
    { sessionId: "b", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "c", x: 24, y: 24, w: 24, h: 24 },
  ];

  function startDrag() {
    const onPlace = vi.fn();
    renderGrid({ sessions, tiles, onPlace });
    const before = cellsByArea();
    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    const overlay = screen.getByTestId("terminal-placement-overlay");
    // The wrapper owns the drag events; the overlay only measures and paints.
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 480,
      height: 480,
      right: 480,
      bottom: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    return { onPlace, overlay, wrapper, before };
  }

  it("never lets the overlay take pointer events", () => {
    renderGrid({ sessions, tiles });
    const overlay = screen.getByTestId("terminal-placement-overlay");

    // Two things killed the drag before: mounting the overlay during dragstart, and
    // arming it by taking pointer events. Either changes the DOM under the cursor at
    // dragstart and Chromium abandons the drag — observed as dragstart → dragend with
    // no dragover at all. It is mounted from the first render and stays untouchable.
    expect(overlay.style.pointerEvents).toBe("none");

    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    expect(overlay.style.pointerEvents).toBe("none");

    fireEvent.dragEnd(screen.getAllByTitle("Drag to place this terminal")[0]);
    expect(overlay.style.pointerEvents).toBe("none");
  });

  it("does not re-render the cells when a drag starts", () => {
    renderGrid({ sessions, tiles });
    const before = screen.getAllByTitle("Drag to place this terminal")[0];

    fireEvent.dragStart(before);

    // The very same DOM node must survive dragstart: Chrome cancels a drag whose
    // source subtree is rebuilt underneath it.
    expect(screen.getAllByTitle("Drag to place this terminal")[0]).toBe(before);
  });

  it("leaves every cell's grid-area untouched for the whole drag", () => {
    const { wrapper, before } = startDrag();

    dragOverAt(wrapper, 395, 155);
    dragOverAt(wrapper, 395, 395);

    // The regression that motivated the change: previewing must not re-flow the grid,
    // because a cell moving under the cursor changes which one the drop lands on.
    expect(cellsByArea()).toEqual(before);
  });

  it("commits the painted layout on drop", () => {
    const { wrapper, onPlace } = startDrag();

    dragOverAt(wrapper, 395, 155, { shiftKey: true });
    fireEvent(wrapper, new MouseEvent("drop", { bubbles: true, cancelable: true }));

    expect(onPlace).toHaveBeenCalledTimes(1);
    const committed = onPlace.mock.calls[0][0] as TileLayout;
    // The Shift gesture grows the dragged window towards the pointer.
    expect(committed.find((t) => t.sessionId === "a")).toMatchObject({
      x: 0,
      y: 0,
      w: 40,
      h: 48,
    });
  });

  it("commits nothing when the drag ends without a drop", () => {
    const { onPlace, wrapper } = startDrag();

    dragOverAt(wrapper, 395, 155);
    fireEvent.dragEnd(screen.getAllByTitle("Drag to place this terminal")[0]);

    expect(onPlace).not.toHaveBeenCalled();
    expect(screen.queryByTestId("placement-preview-a")).toBeNull();
  });

  it("ignores drags that did not start in the grid", () => {
    const onPlace = vi.fn();
    renderGrid({ sessions, tiles, onPlace });
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;

    // No dragstart of ours: a file dragged in from the desktop must pass straight
    // through rather than being claimed and silently eaten.
    const over = new MouseEvent("dragover", { bubbles: true, cancelable: true });
    fireEvent(wrapper, over);
    expect(over.defaultPrevented).toBe(false);

    fireEvent(wrapper, new MouseEvent("drop", { bubbles: true, cancelable: true }));
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("works without throwing when onPlace is omitted", () => {
    renderGrid({ sessions, tiles, onPlace: undefined });
    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    expect(() =>
      fireEvent(wrapper, new MouseEvent("drop", { bubbles: true, cancelable: true })),
    ).not.toThrow();
  });

  it("paints the area the pointer is stretching to", () => {
    const { wrapper } = startDrag();

    dragOverAt(wrapper, 395, 155, { shiftKey: true });

    expect(screen.getByTestId("placement-region").getAttribute("data-region")).toBe(
      "0,0,40,48",
    );
    expect(
      screen.getByTestId("placement-preview-a").getAttribute("data-region"),
    ).toBe("0,0,40,48");
  });
});

describe("TerminalLayoutGrid — which gesture the modifiers select", () => {
  const sessions = [
    makeSession({ id: "a", name: "a" }),
    makeSession({ id: "b", name: "b" }),
    makeSession({ id: "c", name: "c" }),
  ];
  // a on the left, b over c on the right. 480x480 over 48 zones: one zone is 10px.
  const tiles: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
    { sessionId: "b", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "c", x: 24, y: 24, w: 24, h: 24 },
  ];

  // Zone 39,0 — inside b's top edge band, so the three gestures are told apart by
  // what they paint there: target aims at b's top half, grow stretches a to the
  // pointer, swap takes the whole of b.
  const AT_B_TOP: [number, number] = [395, 5];

  function startDrag() {
    renderGrid({ sessions, tiles, onPlace: vi.fn() });
    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    const overlay = screen.getByTestId("terminal-placement-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 480,
      height: 480,
      right: 480,
      bottom: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    return screen.getByTestId("terminal-grid").parentElement as HTMLElement;
  }

  const previewOf = (id: string) =>
    screen.getByTestId(`placement-preview-${id}`).getAttribute("data-region");

  it("a plain drag drives the overlay in target mode", () => {
    const wrapper = startDrag();

    dragOverAt(wrapper, ...AT_B_TOP);

    // b's centre and its four edge bands are on offer and the top one is aimed at —
    // the gesture that used to need Shift. Swap would offer the centre alone.
    for (const side of ["centre", "left", "right", "top", "bottom"]) {
      expect(screen.getByTestId(`placement-target-${side}`)).toBeTruthy();
    }
    expect(screen.getByTestId("placement-target-top").getAttribute("data-active")).toBe(
      "true",
    );
    // Something is painted, and it is not an area anchored on the dragged window.
    expect(previewOf("a")).toBeTruthy();
    expect(screen.queryByTestId("placement-region")).toBeNull();
  });

  it("Shift drives the overlay in grow mode", () => {
    const wrapper = startDrag();

    dragOverAt(wrapper, ...AT_B_TOP, { shiftKey: true });

    expect(screen.getByTestId("placement-region").getAttribute("data-region")).toBe(
      "0,0,40,48",
    );
    expect(previewOf("a")).toBe("0,0,40,48");
    // The painted area is not a target on the hovered window.
    expect(screen.queryByTestId("placement-target-top")).toBeNull();
  });

  it("Ctrl still drives the overlay in swap mode", () => {
    const wrapper = startDrag();

    dragOverAt(wrapper, ...AT_B_TOP, { ctrlKey: true });

    expect(previewOf("a")).toBe("24,0,24,24");
    expect(previewOf("b")).toBe("0,0,24,48");
    // The whole window, with no edge bands to aim past and nothing painted.
    expect(screen.queryByTestId("placement-target-top")).toBeNull();
    expect(screen.queryByTestId("placement-region")).toBeNull();
  });

  it("Ctrl takes precedence over Shift", () => {
    const wrapper = startDrag();

    dragOverAt(wrapper, ...AT_B_TOP, { ctrlKey: true, shiftKey: true });

    expect(previewOf("a")).toBe("24,0,24,24");
    expect(previewOf("b")).toBe("0,0,24,48");
    expect(screen.queryByTestId("placement-region")).toBeNull();
  });
});

describe("TerminalLayoutGrid — disconnected badge", () => {
  it("shows the badge on a disconnected cell header", () => {
    conn.state = "disconnected";
    const session = makeSession({ id: "abc-123" });
    const { onFocus } = renderGrid({ sessions: [session], focusedId: null });

    const header = screen.getAllByTitle("Drag to place this terminal")[0];
    const badge = within(header).getByTestId("terminal-disconnected-abc-123");
    expect(badge).toBeInTheDocument();

    fireEvent.click(badge);

    expect(reconnectSession).toHaveBeenCalledWith("abc-123");
    expect(onFocus).not.toHaveBeenCalled();
  });
});

describe("TerminalLayoutGrid — project colour", () => {
  beforeEach(() => installProjectColors());

  // The cell header is tinted with the project's accent; it is the only
  // element in the cell that carries the colour, and it has no test id.
  const headerColor = (index: number) =>
    (screen.getAllByTitle("Drag to place this terminal")[index] as HTMLElement).style.background;

  it("all sessions of one project share its colour", async () => {
    renderGrid({
      sessions: [
        makeSession({ id: "s1", project: "alpha" }),
        makeSession({ id: "s2", project: "alpha", name: "claude-alpha-2" }),
      ],
      focusedId: "s1",
    });

    await waitFor(() =>
      expect(headerColor(0)).toContain(rgb(TEST_PROJECT_COLORS.alpha)),
    );
    expect(headerColor(1)).toContain(rgb(TEST_PROJECT_COLORS.alpha));
    expect(headerColor(0)).toBe(headerColor(1));
  });

  it("sessions of different projects differ in colour", async () => {
    renderGrid({
      sessions: [
        makeSession({ id: "s1", project: "alpha" }),
        makeSession({ id: "s2", project: "beta", name: "claude-beta" }),
      ],
      focusedId: "s1",
    });

    await waitFor(() =>
      expect(headerColor(0)).toContain(rgb(TEST_PROJECT_COLORS.alpha)),
    );
    expect(headerColor(1)).toContain(rgb(TEST_PROJECT_COLORS.beta));
    expect(headerColor(0)).not.toBe(headerColor(1));
  });
});

describe("TerminalLayoutGrid — the cell header's mark", () => {
  /** Seed the project colours plus `marks`, keyed by project. */
  function installMarks(marks: Record<string, string>) {
    installProjectColors();
    const doc = (globalThis as { __PAVILIO_PREFS__?: Record<string, unknown> }).__PAVILIO_PREFS__!;
    for (const [name, mark] of Object.entries(marks)) doc[`project.mark@${name}`] = mark;
  }

  // The mark sits inside the project tile's button (it opens the project's
  // tabs), so the row reads through the button to the mark itself.
  const headerChildren = (index: number) =>
    (
      Array.from(
        screen.getAllByTitle("Drag to place this terminal")[index].children,
      ) as HTMLElement[]
    ).map((el) =>
      el.tagName === "BUTTON" && el.firstElementChild
        ? (el.firstElementChild as HTMLElement)
        : el,
    );

  it("cell header leads with a full-height mark before the activity LED", async () => {
    installMarks({ alpha: "lucide:rocket" });
    renderGrid({ sessions: [makeSession({ id: "s1", project: "alpha" })], focusedId: "s1" });

    await waitFor(() =>
      expect(headerChildren(0)[0].dataset.color).toBe(TEST_PROJECT_COLORS.alpha),
    );
    const [mark, led] = headerChildren(0);
    expect(mark.dataset.testid).toBe("project-mark");
    expect(within(mark).getByTestId("project-mark-icon-rocket")).toBeInTheDocument();
    expect(led.dataset.testid).toBe("activity-led");
    // A square that fills the header's height, flush with the cell's edge: it
    // stretches across the row, has no radius, and only a right-hand divider.
    // Sized deterministically rather than by `aspect-ratio` + stretch, which a
    // real browser resolves to a sliver in an auto-height flex row: a fixed
    // 30px header and a 30px x 30px tile with a 16px glyph (mockup S).
    const header = screen.getAllByTitle("Drag to place this terminal")[0] as HTMLElement;
    expect(header.style.height).toBe("30px");
    expect(mark.style.width).toBe("30px");
    expect(mark.style.height).toBe(mark.style.width);
    expect(mark.style.fontSize).toBe("16px");
    expect(mark.style.aspectRatio).toBe("");
    // Flush with the cell's left edge: the margin undoes the header's padding.
    expect(mark.style.marginLeft).toBe("-8px");
    expect(header.style.paddingLeft).toBe("8px");
    // And 4px of air between the tile and the LED, on top of the row's gap
    // (mockup S `.cellhd .tile { margin-right: 4px }`).
    expect(mark.style.marginRight).toBe("4px");
    // Tinted with the project's colour.
    expect(mark.style.background).toContain("color-mix");
    expect(mark.style.background).toContain(rgb(TEST_PROJECT_COLORS.alpha));
    expect(mark.style.borderRadius).toMatch(/^0(px)?$/);
    expect(mark.style.boxShadow).toContain("inset -1px 0 0");
  });

  it("cell header names the project in its colour, then the session", async () => {
    installMarks({});
    renderGrid({
      sessions: [makeSession({ id: "s1", project: "alpha", name: "claude-alpha" })],
      focusedId: "s1",
    });

    const who = await screen.findByTestId("terminal-cell-project-s1");
    await waitFor(() => expect(who.style.color).toBe(rgb(TEST_PROJECT_COLORS.alpha)));
    expect(who).toHaveTextContent(/^alpha$/);
    expect(who.style.fontWeight).toBe("600");
    expect(who.parentElement!.textContent).toBe("alpha · claude-alpha");
  });

  it("cell header project name uses the light-theme name colour", async () => {
    installMarks({});
    document.documentElement.dataset.theme = "light";
    try {
      renderGrid({
        sessions: [makeSession({ id: "s1", project: "alpha", name: "claude-alpha" })],
        focusedId: "s1",
      });
      const probe = document.createElement("span");
      probe.style.color = `color-mix(in srgb, ${TEST_PROJECT_COLORS.alpha} 72%, black)`;
      const who = await screen.findByTestId("terminal-cell-project-s1");
      await waitFor(() => expect(who.style.color).toBe(probe.style.color));
    } finally {
      delete document.documentElement.dataset.theme;
    }
  });

  it("cell header without a mark shows the folder glyph", async () => {
    installMarks({});
    renderGrid({ sessions: [makeSession({ id: "s1", project: "beta" })], focusedId: "s1" });

    await waitFor(() =>
      expect(headerChildren(0)[0].dataset.color).toBe(TEST_PROJECT_COLORS.beta),
    );
    const [mark] = headerChildren(0);
    expect(mark.dataset.testid).toBe("project-mark");
    expect(within(mark).getByTestId("project-mark-icon-folder")).toBeInTheDocument();
    expect(mark.style.color).toBe(rgb(TEST_PROJECT_COLORS.beta));
  });
});

describe("TerminalLayoutGrid — the cell header's controls", () => {
  beforeEach(() => installProjectColors());

  // jsdom's DragEvent has no real DataTransfer; the header's own onDragStart
  // writes to it, so a stand-in has to be supplied. `setData` belongs in that
  // stand-in on purpose: without it the header's handler throws before it can
  // arm a drag, and a missing guard on the control being dragged would then
  // look like a pass (no previews) instead of the failure it is.
  function dragStart(el: Element) {
    fireEvent.dragStart(el, {
      dataTransfer: { effectAllowed: "", dropEffect: "", setData: () => {} },
    });
  }

  /**
   * The shared colour store answers its one fetch after the render returns, so
   * a test that never awaits anything leaves that update outside `act`. The
   * cases below assert on control *presence*, not on colour, so there is
   * nothing to `waitFor` — flush the store instead.
   */
  const settleColors = () => act(async () => {});

  it("cell header controls render in order", async () => {
    const session = makeSession({ id: "s-nc", name: "claude-alpha", project: "alpha" });
    renderGrid({ sessions: [session], focusedId: session.id });
    await settleColors();

    // The header row: the project tile (a button around the mark), LED,
    // label, then the control group.
    const reader = screen.getByTestId("terminal-cell-reader-s-nc");
    const groupEl = reader.parentElement!;
    const header = Array.from(groupEl.parentElement!.children) as HTMLElement[];
    expect(header).toHaveLength(4);
    expect(header[0].dataset.testid).toBe("terminal-cell-project-tabs-s-nc");
    expect((header[0].firstElementChild as HTMLElement).dataset.testid).toBe("project-mark");
    expect(header[1].dataset.testid).toBe("activity-led");
    expect(header[2]).toHaveTextContent("claude-alpha");
    expect(header[3]).toBe(groupEl);

    // The whole group, in order: speech-controls · printer · minimise ·
    // maximise · kill. An exact list, so a control added to it (a colour
    // swatch) fails here. (The disconnected badge leads it but renders nothing
    // while healthy, and the speak control leads it only while the cell is
    // speaking — this cell has nothing to say.)
    const group = Array.from(groupEl.children) as HTMLElement[];
    const separator = screen.getByTestId("terminal-cell-separator-s-nc");
    expect(
      group.filter((el) => el !== separator).map((el) => el.dataset.testid),
    ).toEqual([
      "terminal-cell-speech-controls-s-nc",
      "terminal-cell-reader-s-nc",
      "terminal-cell-minimise-s-nc",
      "terminal-cell-maximise-s-nc",
      "terminal-cell-kill-s-nc",
    ]);
    // A decorative separator sits between the reader and minimise, as in the
    // mockup: hidden from assistive tech and not a control.
    const at = group.indexOf(separator);
    expect(group[at - 1].dataset.testid).toBe("terminal-cell-reader-s-nc");
    expect(group[at + 1].dataset.testid).toBe("terminal-cell-minimise-s-nc");
    expect(separator).toHaveAttribute("aria-hidden", "true");
    expect(separator.tagName).not.toBe("BUTTON");
    expect(
      screen.getByRole("button", { name: "Minimise" }),
    ).toBe(screen.getByTestId("terminal-cell-minimise-s-nc"));
    expect(
      screen.getByRole("button", { name: "Maximise" }),
    ).toBe(screen.getByTestId("terminal-cell-maximise-s-nc"));
  });

  it("header controls keep their order without the speak button", async () => {
    const REST = ["speech-controls", "reader", "minimise", "maximise", "kill"];
    const order = (id: string) => {
      const groupEl = screen.getByTestId(`terminal-cell-reader-${id}`).parentElement!;
      return (Array.from(groupEl.children) as HTMLElement[])
        .filter((el) => el.dataset.testid !== `terminal-cell-separator-${id}`)
        .map((el) => el.dataset.testid!.replace(`terminal-cell-`, "").replace(`-${id}`, ""));
    };
    const withState = (state: CellSpeechState) => ({ ...INERT_SPEECH, stateFor: () => state });

    // Speaking: the pulsing speaker leads, then speech controls, printer,
    // minimise, maximise, close (mockup S).
    const talking = makeSession({ id: "s-talk" });
    const first = renderGrid({ sessions: [talking], focusedId: talking.id, speech: withState("speaking") });
    await settleColors();
    expect(order("s-talk")).toEqual(["speak", ...REST]);
    first.unmount();

    // Every other state: no speak button and no gap for one — the rest keep
    // their order.
    for (const state of ["empty", "preparing", "ready", "paused", "heard"] as const) {
      const session = makeSession({ id: `s-${state}` });
      const view = renderGrid({ sessions: [session], focusedId: session.id, speech: withState(state) });
      await settleColors();
      expect(screen.queryByTestId(`terminal-cell-speak-${session.id}`)).toBeNull();
      expect(order(session.id)).toEqual(REST);
      view.unmount();
    }
  });

  it("reader control is a printer, not an eye", async () => {
    const session = makeSession({ id: "s-pr" });
    const { container } = renderGrid({ sessions: [session], focusedId: session.id });
    await settleColors();

    const reader = screen.getByTestId("terminal-cell-reader-s-pr");
    expect(reader.querySelector("svg.lucide-printer")).not.toBeNull();
    expect(container.querySelector("svg.lucide-eye")).toBeNull();

    // Its accessible name and shortcut are unchanged.
    expect(
      screen.getByRole("button", { name: /^View viewport text \(read aloud \/ print\) — (⌘|Ctrl\+)U$/ }),
    ).toBe(reader);
    fireEvent.keyDown(window, { key: "u", ctrlKey: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("minimise button minimises its own session", async () => {
    const a = makeSession({ id: "m-a" });
    const b = makeSession({ id: "m-b" });
    const onMinimise = vi.fn();
    const { onFocus } = renderGrid({ sessions: [a, b], focusedId: a.id, onMinimise });
    await settleColors();

    fireEvent.click(screen.getByTestId("terminal-cell-minimise-m-b"));

    expect(onMinimise).toHaveBeenCalledTimes(1);
    expect(onMinimise).toHaveBeenCalledWith("m-b");
    // Minimising is not an arrival: the cell click underneath must not focus it.
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("minimise is disabled on the last visible session", async () => {
    const a = makeSession({ id: "l-a" });
    const b = makeSession({ id: "l-b" });
    const onMinimise = vi.fn();
    renderGrid({
      sessions: [a, b],
      focusedId: a.id,
      minimisedIds: [b.id],
      onMinimise,
    });
    await settleColors();

    const last = screen.getByTestId("terminal-cell-minimise-l-a");
    expect(last).toBeDisabled();
    fireEvent.click(last);
    expect(onMinimise).not.toHaveBeenCalled();
  });

  it("maximise on a non-focused cell maximises that cell", async () => {
    const a = makeSession({ id: "x-a" });
    const b = makeSession({ id: "x-b" });
    const onToggleMaximize = vi.fn();
    const onFocus = vi.fn();
    renderGrid({
      sessions: [a, b],
      focusedId: a.id,
      onFocus,
      onToggleMaximize,
    });
    await settleColors();

    const max = screen.getByTestId("terminal-cell-maximise-x-b");
    expect(max.querySelector("svg.lucide-maximize-2")).not.toBeNull();
    fireEvent.click(max);

    // The pressed cell is the one Max shows, not the previously focused one.
    expect(onFocus.mock.calls).toEqual([["x-b"]]);
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("in Max the cell control returns to the grid", async () => {
    const a = makeSession({ id: "g-a" });
    const b = makeSession({ id: "g-b" });
    const onToggleMaximize = vi.fn();
    const { onFocus } = renderGrid({
      sessions: [a, b],
      focusedId: b.id,
      maximized: true,
      onToggleMaximize,
    });
    await settleColors();

    // The shown cell's control reads Grid, with the toolbar's Grid icon.
    const grid = screen.getByTestId("terminal-cell-maximise-g-b");
    expect(grid).toHaveAccessibleName("Grid");
    expect(grid.querySelector("svg.lucide-layout-grid")).not.toBeNull();
    expect(grid.querySelector("svg.lucide-maximize-2")).toBeNull();
    expect(grid.querySelector("svg.lucide-minimize-2")).toBeNull();

    fireEvent.click(grid);
    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
    // Focus stays where it was.
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("in Max the cell and the toolbar show the same Grid icon", async () => {
    const a = makeSession({ id: "gi-a" });
    const b = makeSession({ id: "gi-b" });
    renderGrid({ sessions: [a, b], focusedId: b.id, maximized: true });
    render(
      <TerminalToolbar
        sessions={[a, b]}
        focusedId={b.id}
        maximized
        currentProject="ch"
        onFocus={vi.fn()}
        onCreate={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn()}
        onToggleMaximize={vi.fn()}
        onReorder={vi.fn()}
      />,
    );
    await settleColors();

    const iconOf = (el: HTMLElement) =>
      Array.from(el.querySelector("svg")!.classList).find(
        (c) => c.startsWith("lucide-") && c !== "lucide-icon",
      );
    const cell = screen.getByTestId("terminal-cell-maximise-gi-b");
    const toolbar = screen.getByTestId("terminal-toolbar-maximize");
    expect(iconOf(cell)).toBe("lucide-layout-grid");
    expect(iconOf(toolbar)).toBe(iconOf(cell));
  });

  it("mobile cell header has minimise and no maximise", async () => {
    installMatchMedia({ mobile: true });
    try {
      const a = makeSession({ id: "mo-a" });
      const b = makeSession({ id: "mo-b" });
      renderGrid({ sessions: [a, b], focusedId: a.id });
      await settleColors();

      const minimise = screen.getByTestId("terminal-cell-minimise-mo-a");
      expect(minimise).toBeEnabled();
      expect(screen.queryByTestId("terminal-cell-maximise-mo-a")).toBeNull();
      expect(screen.queryByRole("button", { name: /^(Maximise|Grid)$/, hidden: true })).toBeNull();
      const group = Array.from(minimise.parentElement!.children) as HTMLElement[];
      expect(group.map((el) => el.dataset.testid)).toEqual([
        "terminal-cell-speech-controls-mo-a",
        "terminal-cell-reader-mo-a",
        "terminal-cell-minimise-mo-a",
        "terminal-cell-kill-mo-a",
      ]);
    } finally {
      installMatchMedia();
    }
  });

  it("double-clicking the name opens the rename editor with the colour control", async () => {
    const session = makeSession({
      id: "s-pick",
      name: "claude-alpha",
      project: "alpha",
    });
    const { onFocus } = renderGrid({ sessions: [session], focusedId: null });
    await settleColors();

    expect(screen.queryByTestId("terminal-cell-color-s-pick")).toBeNull();

    fireEvent.doubleClick(screen.getByText("claude-alpha"));

    expect(
      screen.getByTestId("terminal-cell-name-input-s-pick"),
    ).toBeInTheDocument();
    const color = screen.getByTestId("terminal-cell-color-s-pick");

    // The old picker hung off the 6x6px activity LED. This one is a real
    // control: same padding and icon size as the header buttons beside it.
    const reader = screen.getByTestId("terminal-cell-reader-s-pick");
    expect(color.className).toBe(reader.className);
    expect(color.querySelector("svg")?.getAttribute("width")).toBe(
      reader.querySelector("svg")?.getAttribute("width"),
    );

    // It opens a picker that names the project it will change, and reaching it
    // does not focus the cell.
    fireEvent.click(color);
    expect(screen.getByRole("dialog")).toHaveTextContent("alpha");
    expect(onFocus).not.toHaveBeenCalled();

    // Leaving the editing state takes the control with it. Escape is layered:
    // the first closes the open picker, the second ends the edit.
    const nameField = screen.getByTestId("terminal-cell-name-input-s-pick");
    fireEvent.keyDown(nameField, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("terminal-cell-color-s-pick")).toBeInTheDocument();
    fireEvent.keyDown(nameField, { key: "Escape" });
    expect(screen.queryByTestId("terminal-cell-color-s-pick")).toBeNull();
  });

  it("picking a colour there recolours every session of the project", async () => {
    renderGrid({
      sessions: [
        makeSession({ id: "p1", project: "alpha", name: "claude-alpha-1" }),
        makeSession({ id: "p2", project: "alpha", name: "claude-alpha-2" }),
      ],
      focusedId: "p1",
    });
    const headerColor = (index: number) =>
      (screen.getAllByTitle("Drag to place this terminal")[index] as HTMLElement)
        .style.background;

    await waitFor(() =>
      expect(headerColor(0)).toContain(rgb(TEST_PROJECT_COLORS.alpha)),
    );

    // Reached only from the rename state, so the control is not there yet.
    expect(screen.queryByTestId("terminal-cell-color-p1")).toBeNull();

    fireEvent.doubleClick(screen.getByText("claude-alpha-1"));
    fireEvent.click(screen.getByTestId("terminal-cell-color-p1"));
    fireEvent.click(screen.getByTestId("project-color-preset-alpha-coral"));

    // Colour is a project property, not a cell one: the cell it was opened
    // from and its sibling both move.
    await waitFor(() => expect(headerColor(0)).toContain(rgb("#e06c75")));
    expect(headerColor(1)).toContain(rgb("#e06c75"));
  });

  it("renaming still commits and the header still drags", async () => {
    const onRename = vi.fn();
    const sessions = [
      makeSession({ id: "r1", name: "claude-a", project: "alpha" }),
      makeSession({ id: "r2", name: "claude-b", project: "alpha" }),
    ];
    renderGrid({ sessions, focusedId: "r1", onRename, tiles: [] });
    await settleColors();

    const overlay = screen.getByTestId("terminal-placement-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 480, height: 480, right: 480, bottom: 480, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;

    // The colour control now lives inside the `draggable` header, so it needs
    // the same dragstart guard the rename input has — otherwise reaching for
    // it starts a cell placement.
    expect(screen.queryByTestId("terminal-cell-color-r1")).toBeNull();
    fireEvent.doubleClick(screen.getByText("claude-a"));
    dragStart(screen.getByTestId("terminal-cell-color-r1"));
    // Arming leaves no DOM trace; only a following dragover paints a target.
    // Without this dragover the absence of previews would prove nothing.
    dragOverAt(wrapper, 395, 235);
    expect(screen.queryAllByTestId(/^placement-preview-/)).toHaveLength(0);

    // Renaming from that same state still commits.
    const input = screen.getByTestId(
      "terminal-cell-name-input-r1",
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  builder  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("r1", "builder");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    // And the header is still the drag handle for swapping cells. The header's
    // own handler writes to `dataTransfer`, so it is dispatched without one —
    // jsdom has no real DataTransfer and the handler guards for that.
    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    dragOverAt(wrapper, 395, 235);
    expect(screen.queryAllByTestId(/^placement-preview-/).length).toBeGreaterThan(0);
  });
});

describe("TerminalLayoutGrid — rename from the cell header", () => {
  // jsdom's DragEvent has no real DataTransfer; the header's own onDragStart
  // writes to it, so a stand-in has to be supplied (same helper as the
  // column-layout block above). `setData` belongs in that stand-in on purpose:
  // without it the header's handler throws before it can arm a drag, and a
  // missing guard on the element being dragged would then look like a pass (no
  // previews) instead of the failure it is.
  function dragStart(el: Element) {
    fireEvent.dragStart(el, {
      dataTransfer: { effectAllowed: "", dropEffect: "", setData: () => {} },
    });
  }

  function twoSessions() {
    return [
      makeSession({ id: "a", name: "claude-a" }),
      makeSession({ id: "b", name: "claude-b" }),
    ];
  }

  it("cell rename opens with the whole name selected", () => {
    renderGrid({
      sessions: [makeSession({ id: "s-sel", name: "claude-ch" })],
      focusedId: "s-sel",
      onRename: vi.fn(),
    });

    fireEvent.doubleClick(screen.getByText("claude-ch"));

    const input = screen.getByTestId("terminal-cell-name-input-s-sel") as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("claude-ch".length);
  });

  it("typing on a freshly opened cell rename replaces the old name", async () => {
    const user = userEvent.setup();
    renderGrid({
      sessions: [makeSession({ id: "s-type", name: "claude-ch" })],
      focusedId: "s-type",
      onRename: vi.fn(),
    });

    fireEvent.doubleClick(screen.getByText("claude-ch"));
    await user.keyboard("api");

    expect(screen.getByTestId("terminal-cell-name-input-s-type")).toHaveValue("api");
  });

  it("returning from the colour picker does not re-select the typed name", async () => {
    const user = userEvent.setup();
    renderGrid({
      sessions: [makeSession({ id: "s-back", name: "claude-ch", project: "alpha" })],
      focusedId: "s-back",
      onRename: vi.fn(),
    });

    fireEvent.doubleClick(screen.getByText("claude-ch"));
    const input = screen.getByTestId("terminal-cell-name-input-s-back") as HTMLInputElement;
    await user.keyboard("builder");
    expect(input).toHaveValue("builder");

    // Open the picker and move focus into its hex field, so focus really
    // leaves the name field; Escape from there hands it back. The name field
    // must keep the caret rather than re-select the text on that return.
    await user.click(screen.getByTestId("terminal-cell-color-s-back"));
    const hex = screen.getByRole("dialog").querySelector("input");
    expect(hex).not.toBeNull();
    await user.click(hex!);
    expect(input).not.toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    expect(input).toHaveFocus();
    expect(input).toHaveValue("builder");
    expect(
      input.selectionStart === 0 && input.selectionEnd === "builder".length,
    ).toBe(false);
  });

  it("renames a session from the cell header", () => {
    const onRename = vi.fn();
    renderGrid({
      sessions: [makeSession({ id: "s-ren", name: "claude-ch" })],
      focusedId: "s-ren",
      onRename,
    });

    // Single click must not start an edit — the header is a drag handle.
    fireEvent.click(screen.getByText("claude-ch"));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    fireEvent.doubleClick(screen.getByText("claude-ch"));

    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(input).toHaveValue("claude-ch");

    fireEvent.change(input, { target: { value: "  builder  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onRename).toHaveBeenCalledWith("s-ren", "builder");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps the previous name when the edit is cancelled with Escape", () => {
    const onRename = vi.fn();
    renderGrid({
      sessions: [makeSession({ id: "s-esc", name: "claude-ch" })],
      focusedId: "s-esc",
      onRename,
    });

    fireEvent.doubleClick(screen.getByText("claude-ch"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "discarded" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("claude-ch")).toBeInTheDocument();
  });

  it("dragging the header starts a placement drag", () => {
    const sessions = [makeSession({ id: "a" }), makeSession({ id: "b" })];
    renderGrid({ sessions, tiles: [] });

    const overlay = screen.getByTestId("terminal-placement-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 480, height: 480, right: 480, bottom: 480, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);

    // Arming leaves no trace in the DOM by design — what proves it is that a
    // subsequent dragover paints a target.
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    dragOverAt(wrapper, 395, 235);

    expect(screen.queryAllByTestId(/^placement-preview-/).length).toBeGreaterThan(0);
  });

  it("selecting text in the rename input does not start a cell drag", () => {
    renderGrid({ sessions: twoSessions(), focusedId: "a", onRename: vi.fn() });

    // The overlay converts client pixels to zones off its own box, so it has
    // to have one — jsdom gives every element a zero-sized rect.
    const overlay = screen.getByTestId("terminal-placement-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 480, height: 480, right: 480, bottom: 480, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.doubleClick(screen.getByText("claude-a"));
    const input = screen.getByRole("textbox");

    // The input lives inside a `draggable` header; without a stop, dragging
    // to select its text starts a cell drag instead.
    dragStart(input);

    // Arming leaves no DOM trace; only a following dragover paints a target.
    // Without this dragover the absence of previews would prove nothing.
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    dragOverAt(wrapper, 395, 235);

    expect(screen.queryAllByTestId(/^placement-preview-/)).toHaveLength(0);
  });
});

describe("TerminalLayoutGrid — colour picker inside the rename edit", () => {
  beforeEach(() => installProjectColors());

  const settleColors = () => act(async () => {});

  /**
   * One cell, already in the rename state, with the name changed so a commit
   * would be observable. jsdom does not move focus on `mousedown` by itself,
   * which is how the original bug slipped; user-event does (and honours a
   * prevented `mousedown`), so the gestures below go through it.
   */
  async function enterRename() {
    const onRename = vi.fn();
    const user = userEvent.setup();
    renderGrid({
      sessions: [makeSession({ id: "e1", name: "claude-a", project: "alpha" })],
      focusedId: "e1",
      onRename,
    });
    await settleColors();
    await user.dblClick(screen.getByText("claude-a"));
    const input = screen.getByTestId("terminal-cell-name-input-e1") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "builder");
    expect(document.activeElement).toBe(input);
    return { onRename, user, input };
  }

  const trigger = () => screen.getByTestId("terminal-cell-color-e1");
  const nameInput = () => screen.queryByTestId("terminal-cell-name-input-e1");
  const dialog = () => screen.queryByRole("dialog");
  const headerBackground = () =>
    (screen.getByTitle("Drag to place this terminal") as HTMLElement).style.background;

  it("clicking the colour control in the rename state opens the picker (user-event)", async () => {
    const { user, input, onRename } = await enterRename();

    await user.click(trigger());

    expect(dialog()).toBeInTheDocument();
    expect(nameInput()).toBe(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  it("moving focus into the hex field keeps the rename open", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());

    const hex = screen.getByLabelText("Custom hex");
    await user.click(hex);

    expect(document.activeElement).toBe(hex);
    expect(nameInput()).toBe(input);
    expect(dialog()).toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  type Rename = Awaited<ReturnType<typeof enterRename>>;
  const focusHex = async ({ user }: Rename) => {
    await user.click(trigger());
    await user.click(screen.getByLabelText("Custom hex"));
  };

  it.each<[label: string, leave: (r: Rename) => Promise<void>, noDialog: boolean]>([
    [
      "focus leaving the edit group (relatedTarget null) from the hex field",
      async (r) => {
        await focusHex(r);
        // Focus goes nowhere — the edit is over.
        act(() => (document.activeElement as HTMLElement).blur());
      },
      true,
    ],
    [
      "focus moving from the name field to an element outside the edit group",
      async ({ input }) => {
        fireEvent.blur(input, { relatedTarget: screen.getByTestId("terminal-cell-reader-e1") });
      },
      true,
    ],
    // The picker's outside-click close unmounts the popover — and the focused hex
    // field with it — before the browser moves focus, so no focusout with an
    // outside `relatedTarget` would ever reach the group without help.
    [
      "an outside click while the hex field is focused",
      async (r) => {
        await focusHex(r);
        await r.user.click(document.body);
      },
      true,
    ],
    // The reader opens the viewport dialog, so only the picker is checked (by its hex field).
    [
      "clicking an outside button while the hex field is focused",
      async (r) => {
        await focusHex(r);
        await r.user.click(screen.getByTestId("terminal-cell-reader-e1"));
      },
      false,
    ],
  ])("commits the rename once: %s", async (_label, leave, noDialog) => {
    const r = await enterRename();

    await leave(r);

    expect(r.onRename).toHaveBeenCalledTimes(1);
    expect(r.onRename).toHaveBeenCalledWith("e1", "builder");
    expect(nameInput()).toBeNull();
    expect(screen.queryByLabelText("Custom hex")).toBeNull();
    if (noDialog) expect(dialog()).toBeNull();
  });

  it("clicking the name field while the hex field is focused closes the picker, keeps editing", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    await user.click(screen.getByLabelText("Custom hex"));

    await user.click(input);

    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  // The trigger toggle closes the popover (and the focused hex field) the same
  // way an outside click does, so focus must be handed back to the name field.
  it("toggling the colour control closed while the hex field is focused keeps editing and refocuses the name field", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    await user.click(screen.getByLabelText("Custom hex"));

    await user.click(trigger());

    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(onRename).not.toHaveBeenCalled();

    await user.click(document.body);

    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it("picking a preset keeps the rename open and refocuses the name field", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    // Detour through the hex field first, so the refocus is the picker's doing
    // and not focus that simply never left.
    await user.click(screen.getByLabelText("Custom hex"));

    await user.click(screen.getByTestId("project-color-preset-alpha-coral"));

    await waitFor(() => expect(headerBackground()).toContain(rgb("#e06c75")));
    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  it("Escape closes the picker first, then cancels the rename", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    await user.click(screen.getByLabelText("Custom hex"));

    await user.keyboard("{Escape}");

    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(document.activeElement).toBe(input);

    await user.keyboard("{Escape}");

    expect(nameInput()).toBeNull();
    expect(screen.getByText("claude-a")).toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("Escape in the name field with the picker open closes only the picker", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    // The trigger keeps focus in the name field.
    expect(document.activeElement).toBe(input);

    await user.keyboard("{Escape}");

    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(input).toHaveValue("builder");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("Escape with keyboard focus on the colour control closes only the picker", async () => {
    const { user, input, onRename } = await enterRename();
    await user.click(trigger());
    act(() => trigger().focus());

    await user.keyboard("{Escape}");

    expect(dialog()).toBeNull();
    expect(nameInput()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  it("re-entering the rename state starts with the picker closed", async () => {
    const { user } = await enterRename();
    await user.click(trigger());
    expect(dialog()).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(nameInput()).toBeNull();

    await user.dblClick(screen.getByText("claude-a"));
    expect(nameInput()).toBeInTheDocument();
    expect(dialog()).toBeNull();
  });

  it("end to end: open picker, pick preset, Enter commits the new name", async () => {
    const { user, onRename } = await enterRename();

    await user.click(trigger());
    await user.click(screen.getByLabelText("Custom hex"));
    await user.click(screen.getByTestId("project-color-preset-alpha-teal"));
    await user.keyboard("{Enter}");

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith("e1", "builder");
    expect(nameInput()).toBeNull();
    await waitFor(() => expect(headerBackground()).toContain(rgb("#56b6c2")));
  });
});

// 476 + the 4px gutter = 480, so one zone is exactly 10px and pixel deltas convert
// to zone deltas without rounding noise. The grid measures itself when the tiling
// mounts, so the spy has to be installed before the render.
function measureGrid(width = 476, height = 476) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
}

function seamHandles(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-testid^="seam-handle-"]'));
}

function grabSeam(testId: string, from: number, axis: "x" | "y" = "x") {
  const handle = screen.getByTestId(testId);
  handle.setPointerCapture = vi.fn();
  fireEvent.pointerDown(handle, {
    pointerId: 3,
    button: 0,
    clientX: axis === "x" ? from : 0,
    clientY: axis === "x" ? 0 : from,
  });
  return handle;
}

function dragSeamTo(to: number, axis: "x" | "y" = "x") {
  fireEvent.pointerMove(window, {
    pointerId: 3,
    clientX: axis === "x" ? to : 0,
    clientY: axis === "x" ? 0 : to,
  });
}

function releaseSeamAt(to: number, axis: "x" | "y" = "x") {
  fireEvent.pointerUp(window, {
    pointerId: 3,
    clientX: axis === "x" ? to : 0,
    clientY: axis === "x" ? 0 : to,
  });
}

describe("TerminalLayoutGrid — seam resize", () => {
  const threeSessions = [
    makeSession({ id: "a", name: "a" }),
    makeSession({ id: "b", name: "b" }),
    makeSession({ id: "c", name: "c" }),
  ];
  // a down the left, b over c on the right.
  const threeTiles: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
    { sessionId: "b", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "c", x: 24, y: 24, w: 24, h: 24 },
  ];
  const twoSessionsSplit = threeSessions.slice(0, 2);
  const twoTiles: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
    { sessionId: "b", x: 24, y: 0, w: 24, h: 48 },
  ];

  it("seam handles render over a multi-session grid", () => {
    measureGrid();
    const { container } = renderGrid({ sessions: threeSessions, tiles: threeTiles });

    // The vertical boundary runs the full height; the horizontal one covers only
    // the right-hand column, the one stretch where b faces c.
    expect(seamHandles(container).map((el) => el.getAttribute("data-testid"))).toEqual([
      "seam-handle-x-24-0",
      "seam-handle-y-24-24",
    ]);
    // Centred on the gutter before track 24 — over the gap, not over a cell.
    expect(screen.getByTestId("seam-handle-x-24-0").style.left).toBe(
      "calc(-2px + 0.5 * (100% + 4px))",
    );
  });

  it("no seam handles while a terminal is maximized", () => {
    measureGrid();
    const maxed = renderGrid({
      sessions: threeSessions,
      tiles: threeTiles,
      maximized: true,
    });

    expect(seamHandles(maxed.container)).toHaveLength(0);
    maxed.unmount();

    // Nor with a single session live: one tile covers the whole grid, so there is
    // no boundary between two terminals to grab.
    const single = renderGrid({ sessions: [makeSession({ id: "a" })], tiles: [] });
    expect(seamHandles(single.container)).toHaveLength(0);
  });

  it("a draft layout is what the cells render", () => {
    measureGrid();
    renderGrid({ sessions: twoSessionsSplit, tiles: twoTiles });

    grabSeam("seam-handle-x-24-0", 240);
    dragSeamTo(340);

    // +100px is +10 zones: the cells follow the draft, live and unpersisted.
    expect(cellsByArea()).toEqual([
      "1 / span 34|1 / span 48",
      "35 / span 14|1 / span 48",
    ]);

    fireEvent.keyDown(window, { key: "Escape" });

    // The draft is dropped, so the committed layout is what renders again.
    expect(cellsByArea()).toEqual([
      "1 / span 24|1 / span 48",
      "25 / span 24|1 / span 48",
    ]);
  });

  it("a completed resize is handed to onPlace once", () => {
    measureGrid();
    const onPlace = vi.fn();
    renderGrid({ sessions: twoSessionsSplit, tiles: twoTiles, onPlace });

    grabSeam("seam-handle-x-24-0", 240);
    dragSeamTo(300);
    dragSeamTo(340);
    releaseSeamAt(340);

    expect(onPlace).toHaveBeenCalledTimes(1);
    const [committed, kind] = onPlace.mock.calls[0];
    expect(committed).toEqual([
      { sessionId: "a", x: 0, y: 0, w: 34, h: 48 },
      { sessionId: "b", x: 34, y: 0, w: 14, h: 48 },
    ]);
    // Committed as a resize, not a placement: the scope must not re-derive the
    // session order from the new tiling.
    expect(kind).toBe("resize");
  });

  it("a pointerdown on a handle starts no placement", () => {
    measureGrid();
    const onPlace = vi.fn();
    renderGrid({ sessions: threeSessions, tiles: threeTiles, onPlace });

    const handle = screen.getByTestId("seam-handle-x-24-0");
    handle.setPointerCapture = vi.fn();
    const notPrevented = fireEvent.pointerDown(handle, {
      pointerId: 3,
      button: 0,
      clientX: 240,
      clientY: 240,
    });

    // The default is cancelled, which is what stops the press turning into an
    // HTML5 drag of whatever sits under the strip.
    expect(notPrevented).toBe(false);
    // And the overlay is not armed, so a dragover paints nothing at all.
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    dragOverAt(wrapper, 395, 155);
    expect(screen.queryAllByTestId(/^placement-preview-/)).toHaveLength(0);
    expect(screen.queryByTestId("placement-region")).toBeNull();
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("a horizontal seam commit keeps the existing session order", () => {
    // ADR 0008's amendment, worked: dragging the y=12 seam down by 24 zones
    // carries b past d in the y-major reading order. The tiling stays valid, so
    // re-deriving the order from it would silently renumber the terminals.
    const sessions = ["a", "b", "c", "d"].map((id) => makeSession({ id, name: id }));
    const stored: TileLayout = [
      { sessionId: "a", x: 0, y: 0, w: 24, h: 12 },
      { sessionId: "b", x: 0, y: 12, w: 24, h: 36 },
      { sessionId: "c", x: 24, y: 0, w: 24, h: 24 },
      { sessionId: "d", x: 24, y: 24, w: 24, h: 24 },
    ];
    writePreference(preferences.terminalGrid, stored, "seams");

    function Harness() {
      const { tiles, sessionOrder, placeTiles } = useTerminalOrdering("seams", sessions);
      return (
        <>
          <div data-testid="session-order">{sessionOrder.join(",")}</div>
          <TerminalLayoutGrid
            sessions={sessions}
            focusedId={null}
            maximized={false}
            onFocus={() => {}}
            onExit={() => {}}
            tiles={tiles}
            onPlace={placeTiles}
            speech={INERT_SPEECH}
          />
        </>
      );
    }

    measureGrid();
    render(<Harness />);
    expect(screen.getByTestId("session-order").textContent).toBe("a,c,b,d");

    grabSeam("seam-handle-y-12-0", 120, "y");
    dragSeamTo(360, "y");
    releaseSeamAt(360, "y");

    // The boundary moved — a took b's 24 zones...
    expect(cellsByArea()).toEqual([
      "1 / span 24|1 / span 36",
      "1 / span 24|37 / span 12",
      "25 / span 24|1 / span 24",
      "25 / span 24|25 / span 24",
    ]);
    // ...and the numbering did not, though readingOrder of that tiling is a,c,d,b.
    expect(screen.getByTestId("session-order").textContent).toBe("a,c,b,d");
  });
});

/**
 * The cell header's speak control is an arrival too.
 *
 * It exists only while its cell is speaking, so its one press is a pause of
 * the live run, and that press counts as the user arriving at the cell: it
 * clears the attention LED just as the bar's transport does. The rule itself is
 * `attentionArrival.dismissAttentionOnArrival`, and the rest of its cases are
 * asserted in `attentionDismiss.test.tsx`; what belongs here is the one thing
 * only this file can see, which is that the grid actually hands the header
 * control that rule when it wires `onPause`.
 */
describe("TerminalLayoutGrid — the header speak control is an arrival", () => {
  // The header control exists only while the cell speaks, so the one press it
  // can make is a pause. Starting and resuming are the bar's transport, whose
  // arrival is asserted in `attentionDismiss.test.tsx`.
  const speakingSpeech = () => ({
    ...INERT_SPEECH,
    stateFor: () => "speaking" as const,
  });

  const setAttention = (sessionId: string): void => {
    _applyEventForTests({ sessionId, state: "attention", at: 1, attentionSinceAt: 1 });
  };

  // See `attentionArrival` on why the rule is keyed on the gesture rather than
  // on where the audio is.
  it("clears the LED when the header control holds a live run", () => {
    const session = makeSession({ id: "s-pause" });
    setAttention(session.id);
    renderGrid({ sessions: [session], focusedId: session.id, speech: speakingSpeech() });

    fireEvent.click(screen.getByTestId(`terminal-cell-speak-${session.id}`));

    expect(vi.mocked(sendDismiss)).toHaveBeenCalledWith("s-pause");
  });

  // `busy` is the agent's own state rather than a notice to the user, and a
  // session with nothing lit has nothing to clear — a frame either way would
  // be traffic that changes nothing.
  it("sends nothing for a busy cell or an idle one", () => {
    const busy = makeSession({ id: "s-busy" });
    _applyEventForTests({ sessionId: busy.id, state: "busy", at: 1 });
    const idle = makeSession({ id: "s-idle" });

    renderGrid({
      sessions: [busy, idle],
      focusedId: busy.id,
      speech: speakingSpeech(),
    });

    fireEvent.click(screen.getByTestId(`terminal-cell-speak-${busy.id}`));
    fireEvent.click(screen.getByTestId(`terminal-cell-speak-${idle.id}`));

    expect(vi.mocked(sendDismiss)).not.toHaveBeenCalled();
  });
});

describe("TerminalLayoutGrid — projectless session", () => {
  it("renders the cell of a session whose project is empty", () => {
    const session = makeSession({ id: "np", name: "bare", project: "" });
    renderGrid({ sessions: [session], focusedId: session.id });
    expect(screen.getAllByTestId("project-mark").length).toBeGreaterThan(0);
  });
});

describe("TerminalLayoutGrid — a tiling that names sessions not live yet", () => {
  // During a restore the tiling keeps the rectangles of sessions the list does not hold yet.
  // Those blank places are held for the sessions coming back, not offered to a gesture.
  const live = [makeSession({ id: "a", name: "a" }), makeSession({ id: "b", name: "b" })];
  const tiles: TileLayout = [
    { sessionId: "a", x: 0, y: 0, w: 24, h: 48 },
    { sessionId: "b", x: 24, y: 0, w: 24, h: 24 },
    { sessionId: "c", x: 24, y: 24, w: 24, h: 24 },
  ];

  it("offers no seam handles", () => {
    measureGrid();
    const { container } = renderGrid({ sessions: live, tiles });
    expect(seamHandles(container)).toHaveLength(0);
  });

  it("a placement drag commits nothing", () => {
    const onPlace = vi.fn();
    renderGrid({ sessions: live, tiles, onPlace });
    fireEvent.dragStart(screen.getAllByTitle("Drag to place this terminal")[0]);
    const overlay = screen.getByTestId("terminal-placement-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 480,
      height: 480,
      right: 480,
      bottom: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const wrapper = screen.getByTestId("terminal-grid").parentElement as HTMLElement;
    dragOverAt(wrapper, 395, 395);
    fireEvent(wrapper, new MouseEvent("drop", { bubbles: true, cancelable: true }));
    expect(onPlace).not.toHaveBeenCalled();
  });
});
