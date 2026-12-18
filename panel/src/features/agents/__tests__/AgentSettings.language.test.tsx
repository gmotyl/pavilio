import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AgentSettings from "../AgentSettings";
import { preferences } from "../../../preferences/declarations";
import { readPreference, writePreference } from "../../../preferences/store";
import { readProjectLanguage } from "../../projects/useProjectLanguage";
import { stubFetch } from "../../../test-utils";

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderSettings(): Promise<HTMLElement> {
  stubFetch({}, []);
  render(<AgentSettings />);
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  return screen.getByRole("group", { name: "Default answer language" });
}

const pressed = (group: HTMLElement) =>
  within(group)
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);

describe("AgentSettings default answer language", () => {
  it("shows the workspace default answer language", async () => {
    const group = await renderSettings();
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["EN", "PL"]);
    expect(pressed(group)).toEqual(["EN"]);
  });

  it("changing the default moves projects without a pick", async () => {
    const user = userEvent.setup();
    const group = await renderSettings();
    await user.click(within(group).getByRole("button", { name: "PL" }));
    expect(pressed(group)).toEqual(["PL"]);
    expect(readPreference(preferences.storyLanguage)).toBe("pl");
    expect(readProjectLanguage("alpha")).toBe("pl");
  });

  it("a project override survives a default change", async () => {
    const user = userEvent.setup();
    // Default EN; alpha holds its own raw "en" pick (the hook cannot store a
    // pick equal to the default, so it goes straight into the store).
    writePreference(preferences.projectLanguage, "en", "alpha");
    const group = await renderSettings();
    expect(pressed(group)).toEqual(["EN"]);
    await user.click(within(group).getByRole("button", { name: "PL" }));
    expect(pressed(group)).toEqual(["PL"]);
    expect(readPreference(preferences.storyLanguage)).toBe("pl");
    expect(readProjectLanguage("alpha")).toBe("en");
    expect(readProjectLanguage("beta")).toBe("pl");
  });
});
