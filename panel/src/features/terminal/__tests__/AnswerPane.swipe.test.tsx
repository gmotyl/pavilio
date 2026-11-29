/** Swiping the rendered answer pane on a phone steps answers through the speech host. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMatchMedia, StubResizeObserver } from "../../../test-utils";
import { __resetSidebarFoldForTests, useSidebarState } from "../../shell/useSidebarState";
import { render } from "@testing-library/react";
import { answerSpeech, renderPane } from "./answerPane.harness";

vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());
vi.mock("../../speech/synth", () => ({
  isSpeechSynthesized: () => false,
  speechCacheState: () => "cold",
  subscribeSpeechCache: () => () => {},
}));

function swipe(el: Element, from: [number, number], to: [number, number]) {
  fireEvent.touchStart(el, { touches: [{ clientX: from[0], clientY: from[1] }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
}

describe("AnswerPane swipe", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", StubResizeObserver);
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
    __resetSidebarFoldForTests();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("steps answers by swiping the body on mobile", () => {
    installMatchMedia({ mobile: true });
    const { speech } = answerSpeech("hello");
    renderPane(speech);
    const body = screen.getByTestId("answer-pane-body-cell-a");
    act(() => swipe(body, [300, 200], [100, 200]));
    expect(speech.onNext).toHaveBeenCalledWith("cell-a");
    expect(speech.onNext).toHaveBeenCalledTimes(1);
    act(() => swipe(body, [100, 200], [300, 200]));
    expect(speech.onPrevious).toHaveBeenCalledWith("cell-a");
    expect(speech.onPrevious).toHaveBeenCalledTimes(1);
  });

  it("does nothing while a side panel is open", () => {
    installMatchMedia({ mobile: true });
    const { speech } = answerSpeech("hello");
    function OpenPanel() {
      useSidebarState("leftSidebar").setExpanded(true);
      return null;
    }
    render(<OpenPanel />);
    renderPane(speech);
    swipe(screen.getByTestId("answer-pane-body-cell-a"), [300, 200], [100, 200]);
    expect(speech.onNext).not.toHaveBeenCalled();
  });

  it("does nothing on desktop", () => {
    installMatchMedia();
    const { speech } = answerSpeech("hello");
    // Desktop expands the sidebars by default, which alone would disable the
    // swipe; collapse both so only the mobile gate can be what keeps it off.
    function ClosePanels() {
      useSidebarState("leftSidebar").setExpanded(false);
      useSidebarState("rightSidebar").setExpanded(false);
      return null;
    }
    render(<ClosePanels />);
    renderPane(speech);
    swipe(screen.getByTestId("answer-pane-body-cell-a"), [300, 200], [100, 200]);
    expect(speech.onNext).not.toHaveBeenCalled();
  });
});
