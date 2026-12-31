import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StoryLanguageMenu } from "../StoryLanguageMenu";

/** Explain's agent, where a test is not about it. */
const AGENT = { agent: { text: "Default agent", own: false }, onEditAgent: () => {} };

describe("StoryLanguageMenu", () => {
  it("language menu lists PL and EN with the current one checked and the footer", () => {
    const onPick = vi.fn();
    render(<StoryLanguageMenu {...AGENT} lang="en" onPick={onPick} />);
    const half = screen.getByRole("button", { name: "Story language: English" });
    expect(half).toHaveAttribute("aria-haspopup", "menu");
    expect(half).toHaveAttribute("aria-expanded", "false");
    expect(half).toHaveTextContent("EN ▾");
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(half);
    expect(half).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Story language" });
    expect(within(menu).getByText("Story language")).toBeInTheDocument();
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((i) => i.textContent)).toEqual(["Polski — PL", "English — EN"]);
    expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(within(menu).getByText("Applies to this project")).toBeInTheDocument();
    // Opening puts focus on the current choice; arrows move without leaving the menu.
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1], { key: "ArrowUp" });
    expect(items[0]).toHaveFocus();

    fireEvent.click(items[0]);
    expect(onPick).toHaveBeenCalledWith("pl");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(half).toHaveFocus();

    // Escape closes without picking.
    fireEvent.click(half);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("reads PL with the Polish label and stays shut while disabled", () => {
    render(<StoryLanguageMenu {...AGENT} lang="pl" onPick={() => {}} disabled />);
    const half = screen.getByRole("button", { name: "Story language: Polish" });
    expect(half).toHaveTextContent("PL ▾");
    expect(half).toBeDisabled();
    fireEvent.click(half);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes an open menu when the half becomes disabled", () => {
    const { rerender } = render(<StoryLanguageMenu {...AGENT} lang="en" onPick={() => {}} />);
    const half = screen.getByRole("button", { name: "Story language: English" });
    fireEvent.click(half);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    rerender(<StoryLanguageMenu {...AGENT} lang="en" onPick={() => {}} disabled />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(half).toHaveAttribute("aria-expanded", "false");
    // Re-enabling does not reopen it.
    rerender(<StoryLanguageMenu {...AGENT} lang="en" onPick={() => {}} />);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("backdrop click closes the menu and returns focus to the half", () => {
    const onPick = vi.fn();
    const { container } = render(<StoryLanguageMenu {...AGENT} lang="en" onPick={onPick} />);
    const half = screen.getByRole("button", { name: "Story language: English" });
    fireEvent.click(half);
    expect(screen.getByRole("menuitemradio", { name: "English — EN" })).toHaveFocus();
    fireEvent.click(container.querySelector(".pr-lang-backdrop") as HTMLElement);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(half).toHaveFocus();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("the menu shows Explain's agent and a pencil", () => {
    const onEditAgent = vi.fn();
    const { rerender } = render(
      <StoryLanguageMenu lang="en" onPick={() => {}} agent={AGENT.agent} onEditAgent={onEditAgent} />,
    );
    const half = screen.getByRole("button", { name: "Story language: English" });
    fireEvent.click(half);
    const menu = screen.getByRole("menu", { name: "Story language" });
    const separator = within(menu).getByRole("separator");
    const entry = screen.getByTestId("story-agent");
    expect(entry).toHaveTextContent("Explain");
    expect(within(entry).getByText("Default agent")).not.toHaveAttribute("data-own");
    // Languages, separator, Explain.
    const english = within(menu).getByRole("menuitemradio", { name: "English — EN" });
    expect(english.compareDocumentPosition(separator)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(separator.compareDocumentPosition(entry)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // The entry only informs: its one control is the pencil, described by the agent.
    const pencil = within(entry).getByRole("menuitem", { name: "Edit Explain's agent" });
    expect(within(entry).getAllByRole("menuitem")).toEqual([pencil]);
    expect(pencil).toHaveAccessibleDescription("Default agent");

    rerender(
      <StoryLanguageMenu
        lang="en"
        onPick={() => {}}
        agent={{ text: "opencode, openai/gpt-6.1-sol", own: true }}
        onEditAgent={onEditAgent}
      />,
    );
    expect(within(entry).getByText("opencode, openai/gpt-6.1-sol")).toHaveAttribute("data-own");

    // The menu closes and the half has focus before the window opens.
    onEditAgent.mockImplementation(() => expect(half).toHaveFocus());
    fireEvent.click(pencil);
    expect(onEditAgent).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("arrow keys reach the pencil", () => {
    render(<StoryLanguageMenu {...AGENT} lang="en" onPick={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Story language: English" }));
    const [polish, english] = screen.getAllByRole("menuitemradio");
    const pencil = screen.getByRole("menuitem", { name: "Edit Explain's agent" });
    const press = (key: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    press("ArrowDown");
    expect(pencil).toHaveFocus();
    press("ArrowDown");
    expect(polish).toHaveFocus();
    press("ArrowUp");
    expect(pencil).toHaveFocus();
    press("ArrowUp");
    expect(english).toHaveFocus();
    press("End");
    expect(pencil).toHaveFocus();
    press("Home");
    expect(polish).toHaveFocus();
  });
});
