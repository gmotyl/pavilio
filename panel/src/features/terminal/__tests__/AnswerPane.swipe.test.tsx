/** Swiping the answer pane no longer steps answers: the gesture belongs to session switching. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMatchMedia, StubResizeObserver } from "../../../test-utils";
import { __resetSidebarFoldForTests } from "../../shell/useSidebarState";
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

  it("answer pane swipe no longer steps answers", () => {
    installMatchMedia({ mobile: true });
    const { speech } = answerSpeech("hello");
    renderPane(speech);
    const body = screen.getByTestId("answer-pane-body-cell-a");
    act(() => swipe(body, [300, 200], [100, 200]));
    act(() => swipe(body, [100, 200], [300, 200]));
    expect(speech.onNext).not.toHaveBeenCalled();
    expect(speech.onPrevious).not.toHaveBeenCalled();
  });
});
