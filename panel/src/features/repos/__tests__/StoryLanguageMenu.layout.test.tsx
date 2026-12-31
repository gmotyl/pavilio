import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { box, renderAtWidth } from "../../../test/layoutHarness";
import PrRow from "../PrRow";
import { StoryLanguageMenu } from "../StoryLanguageMenu";
import { pr } from "./prFixtures";

const LONG = "opencode, openrouter/anthropic/claude-sonnet-5-5-thinking-preview";

describe("StoryLanguageMenu layout", () => {
  it.each([
    ["Explain alone", false],
    ["Story and rebuild", true],
  ])("a long agent stays inside the pane at 390px: %s", async (_name, story) => {
    await renderAtWidth(
      <div className="prs-view" data-testid="pane">
        <ul className="pr-list">
          <PrRow
            pr={pr({ number: 7 })}
            viewer={null}
            onOpen={() => {}}
            actions={
              <>
                {story && <button className="pr-act pr-act-story">Story</button>}
                <span className="pr-split">
                  <button className={story ? "pr-act-icon" : "pr-act"}>{story ? "↻" : "Explain"}</button>
                  <StoryLanguageMenu lang="en" onPick={() => {}} agent={{ text: LONG, own: true }} onEditAgent={() => {}} />
                </span>
              </>
            }
          />
        </ul>
      </div>,
      { viewport: 390 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Story language: English" }));
    const pane = box(screen.getByTestId("pane"));
    const menu = box(screen.getByRole("menu"));
    expect(menu.left).toBeGreaterThanOrEqual(pane.left);
    expect(menu.right).toBeLessThanOrEqual(pane.right);
    const pencil = box(screen.getByRole("menuitem", { name: "Edit Explain's agent" }));
    expect(pencil.right).toBeLessThanOrEqual(menu.right);
    const text = box(screen.getByText(LONG));
    expect(text.right).toBeLessThanOrEqual(pencil.left);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  });
});
