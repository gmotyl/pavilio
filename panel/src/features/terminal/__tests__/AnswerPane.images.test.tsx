/**
 * Screenshots in the answer pane: the real pane, the real markdown renderer
 * with its image grid, the real enlarged view and the real Play from here.
 * jsdom loads no image, so every image stays in its "not failed" state.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StubResizeObserver } from "../../../test-utils";
import MarkdownRenderer from "../../markdown/MarkdownRenderer";
import { PlayFromHere } from "../../speech/PlayFromHere";
import { prepare } from "../../speech/prepare";
import type { GridSpeech, Utterance } from "../../speech/types";
import { emptyUtteranceQueue, utteranceQueueReducer, type UtteranceQueue } from "../../speech/utteranceQueue";
import { AnswerPane } from "../AnswerPane";
import { answerSpeech, readySpeech, renderPane } from "./answerPane.harness";

vi.mock("../../markdown/MermaidDiagram", async () => (await import("./answerPane.mocks")).mermaidMock());
vi.mock("../../speech/synth", async () => (await import("./answerPane.mocks")).synthMock());

const SHOTS = "Two shots:\n\n![Legend](/home/dev/shots/a.png) ![Menu](/home/dev/a%2Fb/x.png)\n\nDone.";

/** What the server reads from an image request: the answer's id and the source. */
function requested(img: HTMLImageElement): { path: string; utterance: string | null; src: string | null } {
  const url = new URL(img.getAttribute("src")!, "http://panel.test");
  return { path: url.pathname, utterance: url.searchParams.get("utterance"), src: url.searchParams.get("src") };
}

const images = () => screen.getAllByRole<HTMLImageElement>("img");
const pane = () => screen.queryByTestId("answer-pane-cell-a");
const view = () => screen.queryByRole("dialog", { name: "Enlarged view" });

/** Two answers with the same text, newest under the cursor unless `cursor` steps back. */
function twoAnswers(text: string, cursor = 0): UtteranceQueue {
  const arrive = (queue: UtteranceQueue, utterance: Utterance) =>
    utteranceQueueReducer(queue, { type: "arrived", utterance, speaking: false });
  const first = arrive(emptyUtteranceQueue, { id: "u-1", sessionId: "cell-a", text, at: 1 });
  const both = arrive(first, { id: "u-2", sessionId: "cell-a", text, at: 2 });
  expect(both.current?.id).toBe("u-2");
  expect(both.previous.map((u) => u.id)).toEqual(["u-1"]);
  return { ...both, cursor };
}

function paneFor(speech: GridSpeech) {
  return (
    <MemoryRouter>
      <AnswerPane sessionId="cell-a" speech={speech} send={() => true} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AnswerPane images", () => {
  it("requests images with the shown answer's id", () => {
    const units = prepare(SHOTS).units;
    const speechOn = (queue: UtteranceQueue) => readySpeech({ queueFor: () => queue, unitsFor: () => units });
    const { rerender } = render(paneFor(speechOn(twoAnswers(SHOTS))));

    expect(images().map(requested)).toEqual([
      { path: "/api/speech/image", utterance: "u-2", src: "/home/dev/shots/a.png" },
      { path: "/api/speech/image", utterance: "u-2", src: "/home/dev/a%2Fb/x.png" },
    ]);

    // An image of the first answer is open when the user steps back: the
    // other answer starts fresh, although its text is the same.
    fireEvent.click(screen.getByRole("button", { name: "Enlarge 1: Legend" }));
    expect(view()).not.toBeNull();
    const before = images()[0];

    rerender(paneFor(speechOn(twoAnswers(SHOTS, 1))));

    expect(view()).toBeNull();
    expect(images().map(requested)).toEqual([
      { path: "/api/speech/image", utterance: "u-1", src: "/home/dev/shots/a.png" },
      { path: "/api/speech/image", utterance: "u-1", src: "/home/dev/a%2Fb/x.png" },
    ]);
    expect(images()[0]).not.toBe(before);
  });

  it("leaves other image sources of an answer as written", () => {
    renderPane(answerSpeech("![Remote](https://example.com/a.png)\n\n![Raw](/api/files/raw?path=a.png)").speech);
    expect(images().map((img) => img.getAttribute("src"))).toEqual([
      "https://example.com/a.png",
      "/api/files/raw?path=a.png",
    ]);
  });

  it("Escape in the enlarged view does not reach the PTY", () => {
    const send = vi.fn(() => true);
    const focusTerminal = vi.fn();
    renderPane(answerSpeech(SHOTS).speech, { send, focusTerminal });
    const thumbnail = screen.getByRole("button", { name: "Enlarge 1: Legend" });
    thumbnail.focus();
    fireEvent.click(thumbnail);
    expect(view()).not.toBeNull();

    // Escape closes the enlarged view and leaves the answer pane open.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(view()).toBeNull();
    expect(pane()).not.toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(focusTerminal).not.toHaveBeenCalled();

    // The key is still held: the focus is back on the thumbnail, inside the
    // pane, and the auto-repeat presses land there.
    expect(document.activeElement).toBe(thumbnail);
    fireEvent.keyDown(thumbnail, { key: "Escape", repeat: true });
    fireEvent.keyDown(thumbnail, { key: "Escape", repeat: true });
    expect(send).not.toHaveBeenCalled();
    expect(focusTerminal).not.toHaveBeenCalled();
    expect(pane()).not.toBeNull();

    // Released and pressed again, it is the pane's Escape once more.
    fireEvent.keyUp(thumbnail, { key: "Escape" });
    fireEvent.keyDown(thumbnail, { key: "Escape" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("\x1b");
    expect(pane()).not.toBeNull();
  });

  it("Play from here still matches blocks around images", () => {
    const mixed = [
      "# Review",
      "",
      "The legend moved.",
      "",
      "![Legend](/home/dev/shots/a.png)",
      "",
      "See ![Menu](/home/dev/shots/b.png) for the menu, then decide.",
      "",
      "- first point ![Point](/home/dev/shots/c.png)",
      "- second point",
      "",
      "![Wide](/home/dev/shots/d.png) ![Narrow](/home/dev/shots/e.png)",
      "",
      "Last words.",
    ].join("\n");
    const { speech, units } = answerSpeech(mixed);
    const marked = (root: HTMLElement) =>
      Array.from(root.querySelectorAll("[data-speak-unit]")).map((el) => [
        el.tagName,
        el.textContent?.trim(),
        el.getAttribute("data-speak-unit"),
      ]);

    // The same answer under the same Play from here, with no image grid.
    const plain = render(
      <MemoryRouter>
        <PlayFromHere speechKey="cell-a" units={units} playingUnit={null} paused={false} onPlay={() => {}} onPause={() => {}}>
          <MarkdownRenderer content={mixed} />
        </PlayFromHere>
      </MemoryRouter>,
    );
    const expected = marked(plain.container);
    const buttons = screen.getAllByRole("button", { name: "Play from here" }).length;
    plain.unmount();
    // Blocks before, around and after the images, a list item among them.
    expect(expected.map(([tag, text]) => `${tag} ${text}`)).toEqual(
      expect.arrayContaining(["H1 Review", "P See  for the menu, then decide.", "LI second point", "P Last words."]),
    );

    const { container } = renderPane(speech);
    // The grid is on: every image is a numbered picture.
    expect(screen.getAllByRole("button", { name: /^Enlarge \d: / })).toHaveLength(5);
    expect(marked(container)).toEqual(expected);
    expect(screen.getAllByRole("button", { name: "Play from here" })).toHaveLength(buttons);

    // And a press starts the voice at the block's own unit.
    const last = Number(expected[expected.length - 1][2]);
    const play = screen.getAllByRole("button", { name: "Play from here" });
    fireEvent.click(play[play.length - 1]);
    expect(speech.onJumpToUnit).toHaveBeenCalledWith("cell-a", last);
  });
});
