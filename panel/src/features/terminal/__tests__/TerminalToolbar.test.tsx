import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TerminalToolbar } from "../TerminalToolbar";
import { getLayoutPresets } from "../tileLayout";
import type { SessionMeta } from "../useTerminalSessions";
import type { ConnectionState } from "../terminalInstances";
import { reconnectSession } from "../terminalInstances";
import {
  TEST_PROJECT_COLORS,
  installProjectColors,
  rgb,
} from "./projectColors.harness";

// Connection state is per-browser and lives in the terminal instance pool.
// Stub the two leaf reads the disconnected badge makes so a chip can be put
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
  };
});

// Discovered OS users and the project → default-user map: the chevron
// dropdown reads both hooks directly, so tests control their return values
// rather than standing up the real fetch-once stores.
const osUsersMock = vi.hoisted(() => ({
  users: [] as { username: string }[],
}));
const defaultTerminalUsersMock = vi.hoisted(() => ({
  defaultUsers: {} as Record<string, string>,
  setDefaultUser: vi.fn(async () => {}),
}));

vi.mock("../useOsUsers", () => ({
  useOsUsers: () => ({ users: osUsersMock.users }),
}));

vi.mock("../useDefaultTerminalUsers", () => ({
  useDefaultTerminalUsers: () => ({
    defaultUsers: defaultTerminalUsersMock.defaultUsers,
    setDefaultUser: defaultTerminalUsersMock.setDefaultUser,
  }),
}));

beforeEach(() => {
  conn.state = "connected";
  conn.exited = false;
  vi.mocked(reconnectSession).mockClear();
  osUsersMock.users = [];
  defaultTerminalUsersMock.defaultUsers = {};
  defaultTerminalUsersMock.setDefaultUser = vi.fn(async () => {});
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

function renderToolbar(overrides: Partial<Parameters<typeof TerminalToolbar>[0]> = {}) {
  const sessions = overrides.sessions ?? [makeSession()];
  const props = {
    sessions,
    focusedId: sessions[0]?.id ?? null,
    maximized: false,
    currentProject: "ch",
    repos: [],
    onFocus: vi.fn(),
    onCreate: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onToggleMaximize: vi.fn(),
    onReorder: vi.fn(),
    ...overrides,
  };
  render(<TerminalToolbar {...props} />);
  return props;
}

describe("TerminalToolbar — layout preset menu", () => {
  it("wires sessions.length and onApplyPreset into LayoutPresetMenu", () => {
    const onApplyPreset = vi.fn();
    const sessions = [makeSession({ id: "s1" }), makeSession({ id: "s2" }), makeSession({ id: "s3" })];
    renderToolbar({ sessions, onApplyPreset });

    fireEvent.click(screen.getByTestId("layout-preset-toggle"));
    fireEvent.click(screen.getByTestId("layout-preset-option-0"));

    expect(onApplyPreset).toHaveBeenCalledTimes(1);
    expect(onApplyPreset).toHaveBeenCalledWith(getLayoutPresets(3)[0]);
  });
});

describe("TerminalToolbar — confirm close flow", () => {
  it("× click opens confirm modal and does NOT call onDelete", () => {
    const onDelete = vi.fn();
    renderToolbar({ onDelete });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByTitle("Kill session")[0]);

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("× → Close button confirms and calls onDelete with session id", () => {
    const onDelete = vi.fn();
    const session = makeSession({ id: "abc-123", name: "claude-ch" });
    renderToolbar({ sessions: [session], focusedId: session.id, onDelete });

    fireEvent.click(screen.getAllByTitle("Kill session")[0]);
    fireEvent.click(screen.getByRole("button", { name: /^close$/i }));

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledWith("abc-123");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("× → Cancel closes modal without calling onDelete", () => {
    const onDelete = vi.fn();
    renderToolbar({ onDelete });

    fireEvent.click(screen.getAllByTitle("Kill session")[0]);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("TerminalToolbar — disconnected badge", () => {
  it("does not focus the session when the badge is activated", () => {
    conn.state = "disconnected";
    const session = makeSession({ id: "abc-123" });
    const { onFocus } = renderToolbar({ sessions: [session], focusedId: null });

    fireEvent.click(screen.getByTestId("terminal-disconnected-abc-123"));

    expect(reconnectSession).toHaveBeenCalledWith("abc-123");
    expect(onFocus).not.toHaveBeenCalled();
  });
});

describe("TerminalToolbar — project colour", () => {
  beforeEach(() => installProjectColors());

  const chipColor = (id: string) =>
    (screen.getByTestId(`terminal-toolbar-chip-${id}`) as HTMLElement).style
      .borderTopColor;

  it("all sessions of one project share its colour", async () => {
    const sessions = [
      makeSession({ id: "s1", project: "alpha" }),
      makeSession({ id: "s2", project: "alpha", name: "claude-alpha-2" }),
    ];
    renderToolbar({ sessions, focusedId: "s1", currentProject: "alpha" });

    await waitFor(() =>
      expect(chipColor("s1")).toBe(rgb(TEST_PROJECT_COLORS.alpha)),
    );
    // The unfocused chip carries the same colour: a global terminals view is
    // scanned by colour, so a chip that only shows one when focused shows none.
    expect(chipColor("s2")).toBe(rgb(TEST_PROJECT_COLORS.alpha));
  });

  it("sessions of different projects differ in colour", async () => {
    const sessions = [
      makeSession({ id: "s1", project: "alpha" }),
      makeSession({ id: "s2", project: "beta", name: "claude-beta" }),
    ];
    renderToolbar({ sessions, focusedId: "s1", currentProject: "alpha" });

    await waitFor(() =>
      expect(chipColor("s1")).toBe(rgb(TEST_PROJECT_COLORS.alpha)),
    );
    expect(chipColor("s2")).toBe(rgb(TEST_PROJECT_COLORS.beta));
    expect(chipColor("s1")).not.toBe(chipColor("s2"));
  });

  /**
   * The chip's leading children in order, as the parts the mockup names: the
   * LED, the mark tile, the label. Whatever follows the label (the close ×,
   * the disconnected badge) is not part of the identity the chip leads with.
   */
  const chipParts = (id: string) => {
    const chip = screen.getByTestId(`terminal-toolbar-chip-${id}`);
    const [led, mark, label] = Array.from(chip.children) as HTMLElement[];
    return { chip, led, mark, label };
  };

  it("chip shows the project mark and a coloured label", async () => {
    const sessions = [makeSession({ id: "s1", project: "alpha", name: "claude-alpha" })];
    renderToolbar({ sessions, focusedId: "s1", currentProject: "alpha" });

    await waitFor(() =>
      expect(chipParts("s1").label.style.color).toBe(rgb(TEST_PROJECT_COLORS.alpha)),
    );
    const { led, mark, label } = chipParts("s1");
    expect(led).toHaveClass("terminal-led");
    expect(mark.dataset.testid).toBe("project-mark");
    expect(mark.style.width).toBe("20px");
    expect(mark.style.height).toBe("20px");
    expect(label).toHaveTextContent("claude-alpha");
    // The chip's top edge carries the project colour.
    expect(chipParts("s1").chip.style.borderTopColor).toBe(rgb(TEST_PROJECT_COLORS.alpha));
    // The focused chip's label is bold (mockup N `.chip.on .lbl`).
    expect(label.style.fontWeight).toBe("600");
  });

  it("unfocused chip keeps mark and colour", async () => {
    const sessions = [
      makeSession({ id: "s1", project: "alpha" }),
      makeSession({ id: "s2", project: "beta", name: "claude-beta" }),
    ];
    renderToolbar({ sessions, focusedId: "s1", currentProject: "alpha" });

    await waitFor(() =>
      expect(chipParts("s2").label.style.color).toBe(rgb(TEST_PROJECT_COLORS.beta)),
    );
    const { chip, mark } = chipParts("s2");
    // Dimmed as before, but the identity stays.
    expect(chip.style.opacity).toBe("0.75");
    expect(mark.dataset.testid).toBe("project-mark");
    expect(mark.dataset.color).toBe(TEST_PROJECT_COLORS.beta);
    expect(chipParts("s2").label.style.fontWeight).toBe("");
  });

  it("chip label uses the light-theme name colour", async () => {
    document.documentElement.dataset.theme = "light";
    try {
      const sessions = [makeSession({ id: "s1", project: "alpha", name: "claude-alpha" })];
      renderToolbar({ sessions, focusedId: "s1", currentProject: "alpha" });
      const probe = document.createElement("span");
      probe.style.color = `color-mix(in srgb, ${TEST_PROJECT_COLORS.alpha} 72%, black)`;
      await waitFor(() => expect(chipParts("s1").label.style.color).toBe(probe.style.color));
      // The chip's top edge is the project colour itself, not the name mix.
      expect(chipParts("s1").chip.style.borderTopColor).toBe(rgb(TEST_PROJECT_COLORS.alpha));
    } finally {
      delete document.documentElement.dataset.theme;
    }
  });
});

describe("TerminalToolbar — run-as-user dropdown", () => {
  beforeEach(() => {
    osUsersMock.users = [{ username: "greg" }, { username: "greg-ip" }];
    defaultTerminalUsersMock.defaultUsers = {};
    defaultTerminalUsersMock.setDefaultUser = vi.fn(async () => {});
  });

  it("chevron dropdown lists discovered OS users, not projects", () => {
    renderToolbar({ currentProject: "ch" });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-chevron"));

    expect(screen.getByText("Run new terminal as…")).toBeInTheDocument();
    expect(
      screen.getByTestId("terminal-toolbar-new-user-greg"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("terminal-toolbar-new-user-greg-ip"),
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("terminal-toolbar-new-project-ch"),
    ).not.toBeInTheDocument();
  });

  it("the project's stored default user's row is marked current", () => {
    defaultTerminalUsersMock.defaultUsers = { ch: "greg-ip" };
    renderToolbar({ currentProject: "ch" });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-chevron"));

    expect(
      within(screen.getByTestId("terminal-toolbar-new-user-greg-ip")).getByText(
        /default/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("terminal-toolbar-new-user-greg")).queryByText(
        /default/i,
      ),
    ).not.toBeInTheDocument();
  });

  it("no row is marked current when the project has no stored default", () => {
    renderToolbar({ currentProject: "ch" });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-chevron"));

    expect(screen.queryByText(/default/i)).not.toBeInTheDocument();
  });

  it("clicking a user row sets the default and creates a session with that runAsUser", () => {
    const onCreate = vi.fn();
    renderToolbar({ currentProject: "ch", onCreate });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-chevron"));
    fireEvent.click(screen.getByTestId("terminal-toolbar-new-user-greg-ip"));

    expect(defaultTerminalUsersMock.setDefaultUser).toHaveBeenCalledWith(
      "ch",
      "greg-ip",
    );
    expect(onCreate).toHaveBeenCalledWith({ runAsUser: "greg-ip" });
    // The default must be persisted before the terminal is created, not after —
    // regresses silently if the two calls are ever swapped.
    expect(
      defaultTerminalUsersMock.setDefaultUser.mock.invocationCallOrder[0],
    ).toBeLessThan(onCreate.mock.invocationCallOrder[0]);
    // Dropdown closed after the click.
    expect(
      screen.queryByTestId("terminal-toolbar-new-user-greg-ip"),
    ).not.toBeInTheDocument();
  });

  it("the bare + button creates a session without a runAsUser", () => {
    const onCreate = vi.fn();
    renderToolbar({ currentProject: "ch", onCreate });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new"));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith();
  });

  it("a rejected setDefaultUser is caught, logged, and does not block onCreate", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unhandled = vi.fn();
    window.addEventListener("unhandledrejection", unhandled);

    const failure = new Error("network failure");
    defaultTerminalUsersMock.setDefaultUser = vi.fn(() => Promise.reject(failure));
    const onCreate = vi.fn();
    renderToolbar({ currentProject: "ch", onCreate });

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-chevron"));
    fireEvent.click(screen.getByTestId("terminal-toolbar-new-user-greg-ip"));

    // The terminal must open immediately, regardless of whether the
    // default-persist call has settled yet.
    expect(onCreate).toHaveBeenCalledWith({ runAsUser: "greg-ip" });

    // Let the rejected promise's .catch handler run.
    await waitFor(() =>
      expect(warnSpy).toHaveBeenCalledWith(
        "[terminal] failed to set default user for ch",
        failure,
      ),
    );

    expect(unhandled).not.toHaveBeenCalled();

    window.removeEventListener("unhandledrejection", unhandled);
    warnSpy.mockRestore();
  });
});

// The per-cell maximize button was removed (it toggled this very same
// surface-wide flag), so the toolbar's control is now the only way in. Pin it.
describe("TerminalToolbar — maximize", () => {
  it("the toolbar maximize toggles the surface", () => {
    const { onToggleMaximize } = renderToolbar();

    fireEvent.click(screen.getByTestId("terminal-toolbar-maximize"));

    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("reads Restore while maximized and stays clickable", () => {
    const { onToggleMaximize } = renderToolbar({ maximized: true });
    const button = screen.getByTestId("terminal-toolbar-maximize");

    expect(button).not.toBeDisabled();
    fireEvent.click(button);

    expect(onToggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("follows the visible sessions, not all of them", () => {
    // Every session minimised: nothing to maximise, though sessions exist.
    const sessions = [makeSession({ id: "s1" }), makeSession({ id: "s2" })];
    renderToolbar({ sessions, minimisedIds: ["s1", "s2"] });
    expect(screen.getByTestId("terminal-toolbar-maximize")).toBeDisabled();
  });

  it("stays enabled with all sessions but one minimised", () => {
    const sessions = [makeSession({ id: "s1" }), makeSession({ id: "s2" })];
    renderToolbar({ sessions, minimisedIds: ["s2"] });
    expect(screen.getByTestId("terminal-toolbar-maximize")).not.toBeDisabled();
  });

  it("is inert with no sessions", () => {
    const { onToggleMaximize } = renderToolbar({ sessions: [] });
    const button = screen.getByTestId("terminal-toolbar-maximize");

    expect(button).toBeDisabled();
    fireEvent.click(button);

    expect(onToggleMaximize).not.toHaveBeenCalled();
  });
});

describe("TerminalToolbar — minimised tray and icon-only buttons", () => {
  beforeEach(() => installProjectColors());

  const four = () => [
    makeSession({ id: "s1", name: "alpha·1", project: "alpha" }),
    makeSession({ id: "s2", name: "alpha·2", project: "alpha" }),
    makeSession({ id: "s3", name: "beta·1", project: "beta" }),
    makeSession({ id: "s4", name: "beta·2", project: "beta" }),
  ];

  /** `a` comes before `b` in document order. */
  const before = (a: Element, b: Element) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("strip renders chips, spacer, tray, then toolbar buttons in order", () => {
    renderToolbar({ sessions: four(), minimisedIds: ["s2", "s4"], onRestore: vi.fn() });

    // Minimised sessions leave the chips for the tray.
    expect(screen.queryByTestId("terminal-toolbar-chip-s2")).toBeNull();
    expect(screen.queryByTestId("terminal-toolbar-chip-s4")).toBeNull();

    const sequence = [
      screen.getByTestId("terminal-toolbar-new"),
      screen.getByTestId("terminal-toolbar-chip-s1"),
      screen.getByTestId("terminal-toolbar-chip-s3"),
      screen.getByTestId("terminal-toolbar-spacer"),
      screen.getByTestId("minimised-tray"),
      screen.getByTestId("terminal-toolbar-reconnect"),
      screen.getByTestId("terminal-toolbar-maximize"),
      screen.getByTestId("layout-preset-toggle"),
    ];
    for (let i = 1; i < sequence.length; i++) {
      expect(
        before(sequence[i - 1], sequence[i]),
        `${sequence[i - 1].dataset.testid} before ${sequence[i].dataset.testid}`,
      ).toBe(true);
    }

    // The tray holds the minimised sessions in session order.
    const tray = screen.getByTestId("minimised-tray");
    expect(within(tray).getByTestId("minimised-tray-label")).toHaveTextContent("minimised");
    expect(
      within(tray).getAllByRole("button").map((b) => b.dataset.testid),
    ).toEqual(["minimised-tray-pill-s2", "minimised-tray-pill-s4"]);
  });

  it("no tray renders when nothing is minimised", () => {
    renderToolbar({ sessions: four(), minimisedIds: [], onRestore: vi.fn() });

    expect(screen.queryByTestId("minimised-tray")).toBeNull();
    expect(screen.queryByTestId("minimised-tray-label")).toBeNull();
    expect(screen.queryByTestId("minimised-tray-counter")).toBeNull();
    expect(screen.queryByText(/minimised/i)).toBeNull();
    // Every session is a chip, and the spacer still pushes the buttons right.
    for (const id of ["s1", "s2", "s3", "s4"]) {
      expect(screen.getByTestId(`terminal-toolbar-chip-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("terminal-toolbar-spacer")).toBeInTheDocument();
  });

  it("toolbar buttons are icon-only with accessible names", () => {
    renderToolbar({ sessions: four() });

    const check = (testId: string, name: string, icon?: string) => {
      const button = screen.getByTestId(testId);
      // An icon and no visible text…
      expect(button.querySelector("svg")).not.toBeNull();
      expect(button.textContent?.trim()).toBe("");
      // …named for assistive tech and explained by a tooltip.
      expect(button).toHaveAccessibleName(name);
      expect(button.getAttribute("title")).toBeTruthy();
      if (icon) expect(button.querySelector(`svg.${icon}`)).not.toBeNull();
    };

    check("terminal-toolbar-reconnect", "Reconnect", "lucide-rotate-cw");
    check("terminal-toolbar-maximize", "Maximise", "lucide-maximize-2");
    check("layout-preset-toggle", "Layout");
    // Layout must not borrow the Grid icon Max uses.
    expect(screen.getByTestId("layout-preset-toggle").querySelector("svg.lucide-layout-grid")).toBeNull();
  });

  it("in Max the toolbar control reads Grid with the four-squares icon", () => {
    renderToolbar({ sessions: four(), maximized: true });

    const grid = screen.getByTestId("terminal-toolbar-maximize");
    expect(grid).toHaveAccessibleName("Grid");
    expect(grid.textContent?.trim()).toBe("");
    expect(grid.querySelector("svg.lucide-layout-grid")).not.toBeNull();
    expect(grid.querySelector("svg.lucide-minimize-2")).toBeNull();
  });

  it("the layout menu offers shapes for the visible sessions only", () => {
    const onApplyPreset = vi.fn();
    renderToolbar({ sessions: four(), minimisedIds: ["s4"], onApplyPreset });

    fireEvent.click(screen.getByTestId("layout-preset-toggle"));
    fireEvent.click(screen.getByTestId("layout-preset-option-0"));

    expect(onApplyPreset).toHaveBeenCalledWith(getLayoutPresets(3)[0]);
  });
});

describe("TerminalToolbar — projectless session", () => {
  it("renders a chip for a session whose project is empty", () => {
    const session = makeSession({ id: "np", name: "bare", project: "" });
    renderToolbar({ sessions: [session], focusedId: session.id, currentProject: "" });
    expect(screen.getByText("bare")).toBeInTheDocument();
  });
});

describe("TerminalToolbar — missing linked repos", () => {
  const repos = [
    { name: "here", path: "/srv/here", present: true },
    { name: "gone", path: "/srv/gone", present: false },
  ];

  function openRepoMenu() {
    fireEvent.click(screen.getByTestId("terminal-toolbar-repo-menu"));
  }

  it("lists a missing repo as a disabled Not on this machine item", () => {
    renderToolbar({ repos });
    openRepoMenu();

    const missing = screen.getByTestId("terminal-toolbar-new-repo-/srv/gone");
    const present = screen.getByTestId("terminal-toolbar-new-repo-/srv/here");
    expect(missing).toBeDisabled();
    expect(within(missing).getByText("Not on this machine")).toBeInTheDocument();
    expect(present).toBeEnabled();
    expect(within(present).queryByText("Not on this machine")).toBeNull();
  });

  it("clicking a missing repo creates no terminal and keeps the menu open", async () => {
    const user = userEvent.setup();
    const props = renderToolbar({ repos });
    openRepoMenu();

    const missing = screen.getByTestId("terminal-toolbar-new-repo-/srv/gone");
    fireEvent.click(missing);
    // Both a synthetic click and a real-pointer click must be swallowed.
    await user.pointer({ keys: "[MouseLeft]", target: missing });
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(screen.getByTestId("terminal-toolbar-new-repo-/srv/gone")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("terminal-toolbar-new-repo-/srv/here"));
    expect(props.onCreate).toHaveBeenCalledWith({ cwd: "/srv/here", name: expect.any(String) });
    expect(screen.queryByTestId("terminal-toolbar-new-repo-/srv/gone")).toBeNull();
  });
});

describe("TerminalToolbar — Attention filter", () => {
  /** `a` comes before `b` in document order. */
  const before = (a: Element, b: Element) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const two = () => [makeSession({ id: "s1" }), makeSession({ id: "s2" })];

  it("right actions order is Attention filter, Reconnect, Fullscreen, Max, Layout", () => {
    renderToolbar({ sessions: two(), onToggleFullscreen: vi.fn(), onAttentionFilter: vi.fn() });

    const filter = screen.getByTestId("terminal-toolbar-attention-filter");
    const group = screen.getByTestId("terminal-toolbar-reconnect").parentElement!;
    expect(group.firstElementChild).toBe(filter);
    const sequence = [
      filter,
      screen.getByTestId("terminal-toolbar-reconnect"),
      screen.getByTestId("terminal-toolbar-fullscreen"),
      screen.getByTestId("terminal-toolbar-maximize"),
      screen.getByTestId("layout-preset-toggle"),
    ];
    for (let i = 1; i < sequence.length; i++) {
      expect(
        before(sequence[i - 1], sequence[i]),
        `${sequence[i - 1].dataset.testid} before ${sequence[i].dataset.testid}`,
      ).toBe(true);
    }
  });

  it("Attention filter press calls onAttentionFilter and shows no pressed state", () => {
    const onAttentionFilter = vi.fn();
    renderToolbar({ onAttentionFilter });

    const filter = screen.getByTestId("terminal-toolbar-attention-filter");
    fireEvent.click(filter);

    expect(onAttentionFilter).toHaveBeenCalledTimes(1);
    expect(filter).not.toHaveAttribute("aria-pressed");
    expect(filter).not.toHaveClass("is-active");
  });

  it("Attention filter is disabled without a focused session, like Reconnect", () => {
    const onAttentionFilter = vi.fn();
    renderToolbar({ focusedId: null, onAttentionFilter });

    const filter = screen.getByTestId("terminal-toolbar-attention-filter");
    expect(filter).toBeDisabled();
    expect(screen.getByTestId("terminal-toolbar-reconnect")).toBeDisabled();
    fireEvent.click(filter);
    expect(onAttentionFilter).not.toHaveBeenCalled();

    cleanup();
    renderToolbar({ onAttentionFilter });
    expect(screen.getByTestId("terminal-toolbar-attention-filter")).toBeEnabled();
    expect(screen.getByTestId("terminal-toolbar-reconnect")).toBeEnabled();
  });

  it("minimised tray sits before the Attention filter", () => {
    renderToolbar({
      sessions: two(),
      minimisedIds: ["s2"],
      onRestore: vi.fn(),
      onAttentionFilter: vi.fn(),
    });

    expect(
      before(
        screen.getByTestId("minimised-tray"),
        screen.getByTestId("terminal-toolbar-attention-filter"),
      ),
    ).toBe(true);
  });
});

describe("TerminalToolbar — rename", () => {
  it("toolbar rename opens with the whole name selected", () => {
    renderToolbar({ sessions: [makeSession({ id: "t1", name: "claude-ch" })] });

    fireEvent.doubleClick(screen.getByText("claude-ch"));

    const input = screen.getByDisplayValue("claude-ch") as HTMLInputElement;
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("claude-ch".length);
  });

  it("a toolbar re-render while renaming keeps the caret", async () => {
    const user = userEvent.setup();
    const sessions = [makeSession({ id: "t1", name: "claude-ch" })];
    const props = {
      sessions,
      focusedId: "t1",
      maximized: false,
      currentProject: "ch",
      repos: [],
      onFocus: vi.fn(),
      onCreate: vi.fn(),
      onDelete: vi.fn(),
      onRename: vi.fn(),
      onToggleMaximize: vi.fn(),
      onReorder: vi.fn(),
    };
    const { rerender } = render(<TerminalToolbar {...props} />);

    fireEvent.doubleClick(screen.getByText("claude-ch"));
    const input = screen.getByDisplayValue("claude-ch") as HTMLInputElement;
    await user.keyboard("api");
    expect(input).toHaveValue("api");
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);

    // A session update arrives (a new list, a new session) mid-edit.
    rerender(
      <TerminalToolbar
        {...props}
        sessions={[
          { ...sessions[0] },
          makeSession({ id: "t2", name: "claude-other" }),
        ]}
      />,
    );

    expect(input).toHaveFocus();
    expect(input).toHaveValue("api");
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
  });
});
