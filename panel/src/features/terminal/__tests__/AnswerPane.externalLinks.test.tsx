/**
 * Links in the answer: an external one opens beside the panel, a panel one
 * navigates it. The markdown renderer is the real one.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StubResizeObserver } from "../../../test-utils";
import { AnswerPane } from "../AnswerPane";
import { answerSpeech, renderPane } from "./answerPane.harness";

vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());
vi.mock("../../speech/synth", async () => (await import("./answerPane.mocks")).synthMock());

const PR_URL = "https://github.com/acme/app/pull/7";
const MEMO_ROUTE = "/project/my-app/memo?file=my-app%2Fmemo%2Fa.md";

/** Prints where the router is. */
function RouterLocation() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

describe("AnswerPane links", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("an external link in the answer opens in a new tab", () => {
    renderPane(answerSpeech(`Review [the pull request](${PR_URL}).`).speech);

    const link = screen.getByRole("link", { name: "the pull request" });
    expect(link).toHaveAttribute("href", PR_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("a memo link in the answer navigates the panel in the same tab", () => {
    // Not `renderPane`: the location probe has to share the pane's router.
    render(
      <MemoryRouter>
        <AnswerPane sessionId="cell-a" speech={answerSpeech(`Read [the memo](${MEMO_ROUTE}).`).speech} send={() => true} />
        <RouterLocation />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("location")).toHaveTextContent(/^\/$/);

    const link = screen.getByRole("link", { name: "the memo" });
    expect(link).not.toHaveAttribute("target");
    fireEvent.click(link);

    expect(screen.getByTestId("location").textContent).toBe(MEMO_ROUTE);
  });
});
