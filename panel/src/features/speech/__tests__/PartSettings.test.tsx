import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import AgentSettings from "../../agents/AgentSettings";
import { preferences } from "../../../preferences/declarations";
import { readPreference } from "../../../preferences/store";
import { stubFetch } from "../../../test-utils";
import { PartSettings } from "../PartSettings";

const AUTOPLAY = "Autoplay speaks";
const ARMING = "Arming prepares";

const select = (name: string) => screen.getByRole("combobox", { name });
const optionLabels = (el: HTMLElement) =>
  within(el)
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("PartSettings", () => {
  it("Settings → Speech shows both selects with their options and defaults", async () => {
    stubFetch({}, []);
    render(<AgentSettings />);
    const heading = await screen.findByRole("heading", { level: 2, name: "Speech" });
    const speech = within(heading.closest("section")!);

    const autoplay = speech.getByRole("combobox", { name: AUTOPLAY });
    expect(optionLabels(autoplay)).toEqual(["80/20 section", "Answer body", "Whole answer"]);
    expect(autoplay).toHaveDisplayValue("80/20 section");

    const arming = speech.getByRole("combobox", { name: ARMING });
    expect(optionLabels(arming)).toEqual(["Whole answer", "80/20 section", "Answer body"]);
    expect(arming).toHaveDisplayValue("Whole answer");
  });

  it("says when a change takes effect", () => {
    render(<PartSettings />);
    expect(
      screen.getByText(/A change applies to the next run and the next arriving answer\.$/),
    ).toBeInTheDocument();
  });

  it("the autoplay select writes the picked part", async () => {
    const user = userEvent.setup();
    const first = render(<PartSettings />);

    for (const [label, part] of [
      ["Answer body", "body"],
      ["Whole answer", "whole"],
      ["80/20 section", "section"],
      ["Answer body", "body"],
    ]) {
      await user.selectOptions(select(AUTOPLAY), label);
      expect(readPreference(preferences.speechAutoplayPart)).toBe(part);
      expect(select(AUTOPLAY)).toHaveDisplayValue(label);
    }
    // The other setting is its own preference.
    expect(readPreference(preferences.speechArmPreloadPart)).toBe("whole");

    first.rerender(<PartSettings />);
    expect(select(AUTOPLAY)).toHaveDisplayValue("Answer body");
    first.unmount();
    render(<PartSettings />);
    expect(select(AUTOPLAY)).toHaveDisplayValue("Answer body");
  });

  it("the arming select writes the picked part", async () => {
    const user = userEvent.setup();
    const first = render(<PartSettings />);

    for (const [label, part] of [
      ["80/20 section", "section"],
      ["Whole answer", "whole"],
      ["Answer body", "body"],
    ]) {
      await user.selectOptions(select(ARMING), label);
      expect(readPreference(preferences.speechArmPreloadPart)).toBe(part);
      expect(select(ARMING)).toHaveDisplayValue(label);
    }
    expect(readPreference(preferences.speechAutoplayPart)).toBe("section");

    first.rerender(<PartSettings />);
    expect(select(ARMING)).toHaveDisplayValue("Answer body");
    first.unmount();
    render(<PartSettings />);
    expect(select(ARMING)).toHaveDisplayValue("Answer body");
  });
});
