import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SplitButton, type SplitItem } from "../SplitButton";

function renderSplit(items: SplitItem[], props: { mainBlocked?: string; onMain?: () => void } = {}) {
  render(
    <SplitButton
      testId="split"
      main="Main"
      onMain={vi.fn()}
      caretLabel="More"
      menuLabel="Options"
      items={items}
      partClass=""
      {...props}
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

const editable = (edit = vi.fn()): SplitItem[] => [
  { ...actions()[0], onEdit: { label: "Edit A's agent", run: edit } },
  { ...actions()[1], onEdit: { label: "Edit B's agent", run: vi.fn() } },
  actions()[2],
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

  it("a blocked item does not start", async () => {
    const user = userEvent.setup();
    const [a, b] = editable();
    const menu = renderSplit([{ ...a, blocked: "codex is not in the launcher list" }, b]);
    const item = screen.getByTestId("split-item-a");
    expect(item.title).toBe("codex is not in the launcher list");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(item);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    await user.click(item);
    expect(a.onSelect).not.toHaveBeenCalled();
    expect(menu.isConnected).toBe(true);
    // The others still start, and its own pencil still works.
    await user.click(screen.getByTestId("split-item-b"));
    expect(b.onSelect).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("split-caret"));
    await user.click(screen.getByTestId("split-edit-a"));
    expect(a.onEdit!.run).toHaveBeenCalledTimes(1);
  });

  it("a blocked main part leaves the caret open", () => {
    const onMain = vi.fn();
    renderSplit(actions(), { mainBlocked: "codex is not in the launcher list", onMain });
    expect(screen.getByRole("menu")).toBeTruthy();
    const main = screen.getByTestId("split") as HTMLButtonElement;
    expect(main.disabled).toBe(true);
    expect(main.title).toBe("codex is not in the launcher list");
    fireEvent.click(main);
    expect(onMain).not.toHaveBeenCalled();
    const caret = screen.getByTestId("split-caret") as HTMLButtonElement;
    expect(caret.disabled).toBe(false);
    expect(caret.title).toBe("");
  });

  it("ArrowRight and Enter open the pencil", async () => {
    const user = userEvent.setup();
    const dialog = document.createElement("button");
    document.body.append(dialog);
    let focusAtRun: Element | null = null;
    const edit = vi.fn(() => {
      focusAtRun = document.activeElement;
      dialog.focus();
    });
    const items = editable(edit);
    renderSplit(items);
    await user.keyboard("{ArrowRight}");
    const pencil = screen.getByRole("menuitem", { name: "Edit A's agent" });
    expect(document.activeElement).toBe(pencil);
    // Siblings: a button inside a button is invalid.
    expect(screen.getByTestId("split-item-a").contains(pencil)).toBe(false);
    await user.keyboard("{Enter}");
    expect(edit).toHaveBeenCalledTimes(1);
    expect(items[0].onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    // The caret has focus when the owner opens its window, and does not take it back after.
    expect(focusAtRun).toBe(screen.getByTestId("split-caret"));
    expect(document.activeElement).toBe(dialog);
    dialog.remove();
  });

  it("ArrowLeft returns to the item", () => {
    const menu = renderSplit(editable());
    const press = (key: string) => fireEvent.keyDown(menu, { key });
    const focused = () => (document.activeElement as HTMLElement).dataset.testid;
    press("ArrowRight");
    expect(focused()).toBe("split-edit-a");
    press("ArrowLeft");
    expect(focused()).toBe("split-item-a");
    // Up and down leave a pencil for the next item.
    press("ArrowRight");
    press("ArrowDown");
    expect(focused()).toBe("split-item-b");
    press("ArrowRight");
    expect(focused()).toBe("split-edit-b");
    press("ArrowUp");
    expect(focused()).toBe("split-item-a");
    // An item without a pencil keeps focus.
    press("End");
    press("ArrowRight");
    expect(focused()).toBe("split-item-c");
  });

  it("the agent line shows an own agent in the accent colour", () => {
    const [a, b] = actions();
    renderSplit([
      { ...a, agent: { text: "claude, opus, high", own: true } },
      { ...b, agent: { text: "Default agent", own: false } },
    ]);
    expect(screen.getByText("claude, opus, high").className).toContain("text-(--accent)");
    const plain = screen.getByText("Default agent");
    expect(plain.className).not.toContain("--accent");
    expect(plain.className).toContain("text-(--text-tertiary)");
  });
});
