import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SplitButton, type SplitItem } from "../SplitButton";

function renderSplit(items: SplitItem[]) {
  render(
    <SplitButton
      testId="split"
      main="Main"
      onMain={vi.fn()}
      caretLabel="More"
      menuLabel="Options"
      items={items}
      partClass=""
    />,
  );
  fireEvent.click(screen.getByTestId("split-caret"));
  return screen.getByRole("menu", { name: "Options" });
}

const actions = (): SplitItem[] => [
  { key: "a", label: "A", onSelect: vi.fn() },
  { key: "b", label: "B", onSelect: vi.fn() },
  { key: "c", label: "C", onSelect: vi.fn() },
];

afterEach(cleanup);

describe("SplitButton", () => {
  it("arrow keys move through the items and wrap at both ends", () => {
    const menu = renderSplit(actions());
    const [a, b, c] = ["a", "b", "c"].map((k) => screen.getByTestId(`split-item-${k}`));
    // Opening focuses the first item when none is checked.
    expect(document.activeElement).toBe(a);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(b);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(a);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(b);
  });

  it("escape closes the menu and returns focus to the caret", () => {
    const menu = renderSplit(actions());
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    const caret = screen.getByTestId("split-caret");
    expect(document.activeElement).toBe(caret);
    expect(caret.getAttribute("aria-expanded")).toBe("false");
  });

  it("tab closes the menu", () => {
    const menu = renderSplit(actions());
    fireEvent.keyDown(menu, { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("radio items carry aria-checked and the checked one takes focus on open", () => {
    renderSplit([
      { key: "en", label: "English", checked: false, onSelect: vi.fn() },
      { key: "pl", label: "Polish", checked: true, onSelect: vi.fn() },
    ]);
    const radios = screen.getAllByRole("menuitemradio");
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(screen.getByTestId("split-item-pl"));
  });
});
