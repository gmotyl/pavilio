import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetPreferenceStoreForTests } from "../../../preferences/store";
import ProjectSettingsCard from "../ProjectSettingsCard";

vi.mock("../../speech/ProjectVoiceSelect", () => ({
  ProjectVoiceSelect: () => <div data-testid="project-voice-stub">Speech voice</div>,
}));

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  );
});

afterEach(() => {
  cleanup();
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
  vi.unstubAllGlobals();
});

const row = () => screen.getByTestId("project-settings-language-row");
const button = (name: string) => within(row()).getByRole("button", { name });
const pressed = () =>
  within(row())
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);
const tag = () => screen.queryByTestId("project-language-override");

describe("ProjectSettingsCard Answer language", () => {
  it("renders the Answer language row after Default agent", () => {
    render(<ProjectSettingsCard project="alpha" />);
    const agent = screen.getByTestId("project-settings-default-agent-row");
    expect(agent.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Directly after: the opacity row follows the language row.
    expect(
      row().compareDocumentPosition(screen.getByTestId("project-settings-answer-opacity-row")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(row()).getByText("Answer language")).toBeTruthy();
    expect(
      within(row()).getByText(
        "The language this project's agents answer in: todo runs, PR stories and the terminal start pill.",
      ),
    ).toBeTruthy();
    expect(within(row()).getAllByRole("button").map((b) => b.textContent)).toEqual(["EN", "PL"]);
  });

  it("presses the workspace default without the override tag", () => {
    render(<ProjectSettingsCard project="alpha" />);
    expect(pressed()).toEqual(["EN"]);
    expect(tag()).toBeNull();
  });

  it("picking a non-default language shows the override tag", () => {
    render(<ProjectSettingsCard project="alpha" />);
    fireEvent.click(button("PL"));
    expect(pressed()).toEqual(["PL"]);
    expect(tag()?.textContent).toBe("overrides default");
  });

  it("picking the default again removes the override tag", () => {
    render(<ProjectSettingsCard project="alpha" />);
    fireEvent.click(button("PL"));
    expect(tag()).not.toBeNull();
    fireEvent.click(button("EN"));
    expect(pressed()).toEqual(["EN"]);
    expect(tag()).toBeNull();
  });
});
