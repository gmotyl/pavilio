import { fireEvent, render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useITermShortcuts } from "../useITermShortcuts";

function mountMaximized() {
  const setMaximized = vi.fn();
  renderHook(() =>
    useITermShortcuts({
      active: true,
      sessions: [],
      focusedId: null,
      setFocusedId: () => {},
      projects: [],
      navTo: vi.fn(),
      maximized: true,
      setMaximized,
    }),
  );
  return setMaximized;
}

describe("useITermShortcuts and Escape", () => {
  it("Escape exits a maximized cell", () => {
    const setMaximized = mountMaximized();
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(setMaximized).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("Escape belongs to an open modal dialog, not to the maximized cell", () => {
    const setMaximized = mountMaximized();
    const dialog = render(<div role="dialog" aria-modal="true" tabIndex={-1} />);

    // Not cancelled either: the dialog's own listener decides.
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
    expect(setMaximized).not.toHaveBeenCalled();

    // The dialog closed on that press; the key is still held.
    dialog.unmount();
    expect(fireEvent.keyDown(document.body, { key: "Escape", repeat: true })).toBe(true);
    expect(setMaximized).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(setMaximized).toHaveBeenCalledExactlyOnceWith(false);
  });
});
