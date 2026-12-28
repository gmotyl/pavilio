/**
 * `SpeechRow` — the one speech row both surfaces render through: the cell's
 * `SpeechControlBar` and the page's `DocumentSpeechBar` fill its lead, trail
 * and middle slots, and the row owns the wrapper and the gesture isolation.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { makeSpeech } from "./speech.harness";
import type { Utterance } from "../types";
import { emptyUtteranceQueue, type UtteranceQueue } from "../utteranceQueue";

vi.mock("../../terminal/terminalInstances", () => ({
  acquireTerminal: () => {
    throw new Error("the row must not acquire a terminal");
  },
  releaseTerminal: () => {},
  sendDismiss: () => {},
  THEME: new Proxy({}, { get: () => "#000000" }),
  followBottomAcrossResize: (_terminal: unknown, fit: () => void) => fit(),
}));

// Imported after the mocks so they pick them up.
const { SpeechRow } = await import("../SpeechRow");
const { SpeechControlBar } = await import("../../terminal/SpeechControlBar");

const KEY = "cell-a";

describe("SpeechRow", () => {
  it("speech row renders lead, controls, extra and trail in order", () => {
    render(
      <SpeechRow
        speechKey={KEY}
        testIdPrefix="speech-bar"
        lead={<button type="button" data-testid="lead" />}
        middleExtra={<span data-testid="extra" />}
        trail={<button type="button" data-testid="trail" />}
      >
        <button type="button" data-testid="start" />
      </SpeechRow>,
    );

    const row = screen.getByTestId(`speech-bar-${KEY}`).firstElementChild;
    expect([...row!.children].map((el) => (el as HTMLElement).dataset.testid)).toEqual([
      "lead",
      "start",
      "extra",
      "trail",
    ]);
  });

  it("a row without the silent prop carries no silent marker", () => {
    // A page row never passes `silent`: the marker is the cell's alone, and
    // absent rather than "0" so no selector can match a page by accident.
    render(
      <SpeechRow
        speechKey={KEY}
        testIdPrefix="speech-bar"
        lead={null}
        trail={null}
      />,
    );

    expect(screen.getByTestId(`speech-bar-${KEY}`)).not.toHaveAttribute("data-silent");
  });

  it("speech row stops pointer events reaching its container", () => {
    const onMouseDown = vi.fn();
    const onDragStart = vi.fn();
    const onClick = vi.fn();
    render(
      <div onMouseDown={onMouseDown} onDragStart={onDragStart} onClick={onClick}>
        <SpeechRow
          speechKey={KEY}
          testIdPrefix="speech-bar"
          lead={<button type="button" data-testid="lead" />}
          trail={null}
        />
      </div>,
    );

    const lead = screen.getByTestId("lead");
    fireEvent.mouseDown(lead);
    fireEvent.click(lead);
    const drag = createEvent.dragStart(lead);
    fireEvent(lead, drag);

    expect(onMouseDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    expect(onDragStart).not.toHaveBeenCalled();
    expect(drag.defaultPrevented).toBe(true);
    expect(screen.getByTestId(`speech-bar-${KEY}`).getAttribute("draggable")).toBe("false");
  });

  it("cell row keeps its controls through the shared row", () => {
    const waiting: Utterance = {
      id: "u-1",
      sessionId: KEY,
      text: "Queued.",
    } as unknown as Utterance;
    const queue: UtteranceQueue = { ...emptyUtteranceQueue, pending: [waiting] };
    render(
      <SpeechControlBar
        sessionId={KEY}
        // A silent cell (`empty`) with one answer waiting: the launchers and
        // the queue pill are both on the row at once.
        speech={makeSpeech({ stateFor: () => "empty", queueFor: () => queue })}
        answerOpen={false}
        onToggleAnswer={() => {}}
        send={() => true}
      />,
    );

    const bar = screen.getByTestId(`speech-bar-${KEY}`);
    const row = bar.firstElementChild;
    expect(row).not.toBeNull();
    const ids = [
      `speech-bar-autoplay-${KEY}`,
      `speech-bar-previous-${KEY}`,
      `speech-bar-next-${KEY}`,
      `speech-bar-play-${KEY}`,
      `speech-bar-section-${KEY}`,
      `speech-bar-launchers-${KEY}`,
      // The `+N` queue count sits beside the eye, ahead of it.
      `speech-bar-queue-${KEY}`,
      `speech-bar-eye-${KEY}`,
    ];
    const els = ids.map((id) => screen.getByTestId(id));
    for (const el of els) expect(row!.contains(el)).toBe(true);
    for (let i = 1; i < els.length; i += 1) {
      expect(els[i - 1].compareDocumentPosition(els[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByTestId(`speech-bar-previous-${KEY}`).getAttribute("aria-label")).toBe(
      "Previous answer",
    );
    expect(screen.getByTestId(`speech-bar-next-${KEY}`).getAttribute("aria-label")).toBe(
      "Next answer",
    );
    expect(screen.getByTestId(`speech-bar-eye-${KEY}`).getAttribute("aria-label")).toBe(
      "Answer, nothing spoken yet",
    );
    expect(screen.getByTestId(`speech-bar-queue-${KEY}`).textContent).toBe("+1");

    // The row markup lives in `SpeechRow` alone; the cell bar only fills slots.
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "..", "..", "terminal", "SpeechControlBar.tsx"), "utf8");
    expect(source).not.toMatch(/group\/bar/);
  });
});
