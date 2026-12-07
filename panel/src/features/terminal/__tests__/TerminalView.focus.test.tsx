/**
 * Becoming the focused cell versus taking the keyboard.
 *
 * On a desktop, a cell that becomes focused refits and puts the caret in its
 * xterm. On a phone the xterm's helper textarea taking focus opens the
 * on-screen keyboard, so switching terminals there must refit only — the
 * keyboard opens on an explicit ask (the shortcut bar's keyboard toggle, the
 * handle's `focus`), never as a side effect of a switch.
 */
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalHandle } from "../TerminalView";
import { installMatchMedia, StubResizeObserver } from "../../../test-utils";

const term = vi.hoisted(() => ({ focus: vi.fn(), fit: vi.fn() }));

vi.mock("../terminalInstances", () => {
  const holders = new Map<string, HTMLDivElement>();
  return {
    bracketedPasteOn: () => false,
    acquireTerminal: (sessionId: string) => {
      let holder = holders.get(sessionId);
      if (!holder) {
        holder = document.createElement("div");
        holder.setAttribute("data-holder", sessionId);
        holders.set(sessionId, holder);
      }
      return {
        sessionId,
        terminal: { cols: 80, rows: 24, refresh: () => {}, focus: () => {} },
        fitAddon: {},
        holder,
        ws: { readyState: 1, send: () => {} },
        send: () => {},
        fit: term.fit,
        focus: term.focus,
        addExitListener: () => () => {},
        reopen: () => {},
        onWsChange: () => () => {},
      };
    },
    releaseTerminal: () => {},
    sendDismiss: () => {},
    destroyTerminal: () => {},
    hasExited: () => false,
    reconnectSession: () => {},
    THEME: new Proxy({}, { get: () => "#000000" }),
    followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
  };
});

vi.mock("../useMobileReconnect", () => ({ useMobileReconnect: () => {} }));
vi.mock("../useTerminalConnection", () => ({ useTerminalConnection: () => "connected" }));

// Imported after the mocks so they pick them up.
const { TerminalView } = await import("../TerminalView");

/** Mounts unfocused, settles, then turns `focused` on and lets its frame run. */
async function switchTo(onReady?: (api: TerminalHandle) => void): Promise<void> {
  const view = (focused: boolean) => (
    <MemoryRouter>
      <TerminalView sessionId="cell-a" focused={focused} onReady={onReady} />
    </MemoryRouter>
  );
  const { rerender } = render(view(false));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  term.focus.mockClear();
  term.fit.mockClear();
  rerender(view(true));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  term.focus.mockReset();
  term.fit.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TerminalView focus on becoming focused", () => {
  it("mobile focus change does not focus the terminal", async () => {
    installMatchMedia({ mobile: true });
    await switchTo();
    // The refit still happens; only the keyboard stays closed.
    expect(term.fit).toHaveBeenCalled();
    expect(term.focus).not.toHaveBeenCalled();
  });

  it("desktop focus change still focuses the terminal", async () => {
    installMatchMedia({ mobile: false });
    await switchTo();
    expect(term.fit).toHaveBeenCalled();
    expect(term.focus).toHaveBeenCalled();
  });

  it("explicit focusTerminal still focuses on mobile", async () => {
    installMatchMedia({ mobile: true });
    let handle: TerminalHandle | null = null;
    await switchTo((api) => {
      handle = api;
    });
    expect(term.focus).not.toHaveBeenCalled();
    // The explicit path (what the shortcut bar's keyboard toggle reaches).
    act(() => {
      handle!.focus();
    });
    expect(term.focus).toHaveBeenCalledTimes(1);
  });
});
