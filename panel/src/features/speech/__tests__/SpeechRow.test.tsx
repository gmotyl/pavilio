/**
 * `SpeechRow` — the one speech row both surfaces render through: the cell's
 * `SpeechControlBar` and the page's `DocumentSpeechBar` fill its lead, trail
 * and middle slots, and the row owns the wrapper, the gesture isolation and
 * the transport wired to the host by `speechKey`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

// Everything cold unless a test says otherwise (`cacheByText`). Listeners are
// real, so a test can change the cache after render and call `notifyCaches()`.
const cacheByText = vi.hoisted(() => new Map<string, "cold" | "warming" | "ready">());
const speechListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("../synth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../synth")>()),
  isSpeechSynthesized: () => false,
  speechCacheState: (text: string) => cacheByText.get(text) ?? "cold",
  subscribeSpeechCache: (listener: () => void) => {
    speechListeners.add(listener);
    return () => speechListeners.delete(listener);
  },
}));

// The page audio cache, seen the same way: answers for `doc:` keys only (the
// hook never asks it about an answer's key) and a real listener registry.
const pageByText = vi.hoisted(() => new Map<string, "cold" | "warming" | "ready">());
const pageListeners = vi.hoisted(() => new Set<() => void>());
vi.mock("../pageCache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pageCache")>()),
  pageUnitState: (_key: string, unit: { text: string }) => pageByText.get(unit.text),
  subscribePageCache: (listener: () => void) => {
    pageListeners.add(listener);
    return () => pageListeners.delete(listener);
  },
}));

// Imported after the mocks so they pick them up.
const { SpeechRow } = await import("../SpeechRow");
const { SpeechControlBar } = await import("../../terminal/SpeechControlBar");
const { refreshSessions } = await import("../../terminal/sessionStore");

const KEY = "cell-a";
const notifyCaches = () =>
  act(() => {
    for (const l of [...speechListeners, ...pageListeners]) l();
  });

describe("SpeechRow", () => {
  it("speech row renders lead, transport, extra and trail in order", () => {
    render(
      <SpeechRow
        speechKey={KEY}
        speech={makeSpeech()}
        voice="test-voice"
        testIdPrefix="speech-bar"
        lead={<button type="button" data-testid="lead" />}
        middleExtra={<span data-testid="extra" />}
        trail={<button type="button" data-testid="trail" />}
      />,
    );

    const row = screen.getByTestId(`speech-bar-${KEY}`).firstElementChild;
    expect(row).not.toBeNull();
    const order = [
      "lead",
      `speech-bar-playpause-${KEY}`,
      `speech-bar-scrubber-${KEY}`,
      "extra",
      "trail",
    ].map((id) => screen.getByTestId(id));
    for (const el of order) expect(row!.contains(el)).toBe(true);
    // The lead is set off from the transport by the row's own separator.
    const afterLead = screen.getByTestId("lead").nextElementSibling;
    expect(afterLead?.hasAttribute("data-sep")).toBe(true);
    expect(afterLead?.parentElement).toBe(row);
    for (let i = 1; i < order.length; i += 1) {
      // DOCUMENT_POSITION_FOLLOWING: the later id sits after the earlier one.
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("a row without the silent prop carries no silent marker", () => {
    // A page row never passes `silent`: the marker is the cell's alone, and
    // absent rather than "0" so no selector can match a page by accident.
    render(
      <SpeechRow
        speechKey={KEY}
        speech={makeSpeech()}
        voice="test-voice"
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
          speech={makeSpeech()}
          voice="test-voice"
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

  it("a cell's row places the rate button after the scrubber", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [
          { id: KEY, name: KEY, project: "p", cwd: "/srv/git/p", pid: 1, createdAt: "" },
        ],
      })),
    );
    try {
      await refreshSessions();
    } finally {
      vi.unstubAllGlobals();
    }
    render(
      <SpeechControlBar
        sessionId={KEY}
        speech={makeSpeech({ stateFor: () => "empty" })}
        answerOpen={false}
        onToggleAnswer={() => {}}
        send={() => true}
      />,
    );

    const row = screen.getByTestId(`speech-bar-${KEY}`).firstElementChild!;
    const els = [
      `speech-bar-autoplay-${KEY}`,
      `speech-bar-playpause-${KEY}`,
      `speech-bar-scrubber-${KEY}`,
      "speech-bar-rate-p",
      `speech-bar-launchers-${KEY}`,
      `speech-bar-eye-${KEY}`,
    ].map((id) => screen.getByTestId(id));
    for (const el of els) expect(row.contains(el)).toBe(true);
    for (let i = 1; i < els.length; i += 1) {
      expect(els[i - 1].compareDocumentPosition(els[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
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
      `speech-bar-prev-unit-${KEY}`,
      `speech-bar-playpause-${KEY}`,
      `speech-bar-next-unit-${KEY}`,
      `speech-bar-next-${KEY}`,
      `speech-bar-scrubber-${KEY}`,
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
    // Neither the row's root (the `group/bar` container) nor its separators.
    expect(source).not.toMatch(/group\/bar/);
    expect(source).not.toMatch(/data-sep/);
  });
});

describe("unit step controls on the cell row", () => {
  const unit = (i: number) => ({ text: `Unit ${i}.`, chars: 7, source: `Unit ${i}.` }) as never;
  const UNITS = [unit(1), unit(2), unit(3)];
  const at = (unitIndex: number) => ({ unitIndex, unitTime: 0, unitDuration: 2 });

  function renderCell(over: {
    progress: { unitIndex: number; unitTime: number; unitDuration: number | null } | null;
    units?: unknown[];
    state?: "ready" | "empty";
    host?: Parameters<typeof makeSpeech>[0];
  }) {
    const state = over.state ?? "ready";
    const speech = makeSpeech({
      stateFor: () => state,
      unitsFor: () => (over.units ?? UNITS) as never,
      progressFor: () => over.progress,
      ...over.host,
    });
    render(
      <SpeechControlBar
        sessionId={KEY}
        speech={speech}
        answerOpen={false}
        onToggleAnswer={() => {}}
        send={() => true}
      />,
    );
    return speech;
  }

  const speechAt = (unitIndex: number) => {
    const progress = at(unitIndex);
    return makeSpeech({ stateFor: () => "ready", unitsFor: () => UNITS as never, progressFor: () => progress });
  };

  const prevUnit = () => screen.getByTestId(`speech-bar-prev-unit-${KEY}`) as HTMLButtonElement;
  const nextUnit = () => screen.getByTestId(`speech-bar-next-unit-${KEY}`) as HTMLButtonElement;

  it("row order is arm, previous answer, previous unit, play, 80/20, next unit, next answer, rate, eye", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [
          { id: KEY, name: KEY, project: "p", cwd: "/srv/git/p", pid: 1, createdAt: "" },
        ],
      })),
    );
    try {
      await refreshSessions();
    } finally {
      vi.unstubAllGlobals();
    }
    renderCell({ progress: at(1) });

    const row = screen.getByTestId(`speech-bar-${KEY}`).firstElementChild!;
    const ids = [
      `speech-bar-autoplay-${KEY}`,
      `speech-bar-previous-${KEY}`,
      `speech-bar-prev-unit-${KEY}`,
      `speech-bar-playpause-${KEY}`,
      `speech-bar-section-${KEY}`,
      `speech-bar-next-unit-${KEY}`,
      `speech-bar-next-${KEY}`,
      "speech-bar-rate-p",
      `speech-bar-eye-${KEY}`,
    ];
    // The row's buttons, in DOM order, are exactly these (the scrubber is not a button).
    const actual = [...row.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"));
    expect(actual).toEqual(ids);
  });

  it("next unit button calls onNextUnit for the cell", () => {
    const speech = renderCell({ progress: at(0) });
    fireEvent.click(nextUnit());
    expect(speech.onNextUnit).toHaveBeenCalledWith(KEY);
    expect(speech.onPrevUnit).not.toHaveBeenCalled();
  });

  it("previous unit button calls onPrevUnit for the cell", () => {
    const speech = renderCell({ progress: at(1) });
    fireEvent.click(prevUnit());
    expect(speech.onPrevUnit).toHaveBeenCalledWith(KEY);
    expect(speech.onNextUnit).not.toHaveBeenCalled();
  });

  it("unit step buttons disable at the first and last unit", () => {
    const first = render(
      <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
    );
    expect(prevUnit()).toBeDisabled();
    expect(nextUnit()).not.toBeDisabled();
    first.unmount();

    render(
      <SpeechControlBar sessionId={KEY} speech={speechAt(2)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
    );
    expect(prevUnit()).not.toBeDisabled();
    expect(nextUnit()).toBeDisabled();
  });

  describe("next unit loading marker", () => {
    afterEach(() => {
      cacheByText.clear();
      pageByText.clear();
    });

    it("follows the speech cache after render: cold, warming, ready", () => {
      render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(nextUnit().getAttribute("data-loading")).not.toBe("true");

      cacheByText.set("Unit 2.", "warming");
      notifyCaches();
      expect(nextUnit().getAttribute("data-loading")).toBe("true");

      cacheByText.set("Unit 2.", "ready");
      notifyCaches();
      expect(nextUnit().getAttribute("data-loading")).not.toBe("true");
    });

    it("follows the page cache after render for a page's units", () => {
      const docKey = "doc:proj/page.md";
      const progress = at(0);
      const speech = makeSpeech({ stateFor: () => "ready", unitsFor: () => UNITS as never, progressFor: () => progress });
      render(
        <SpeechControlBar sessionId={docKey} speech={speech} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      const next = () => screen.getByTestId(`speech-bar-next-unit-${docKey}`);
      expect(next().getAttribute("data-loading")).not.toBe("true");

      pageByText.set("Unit 2.", "warming");
      notifyCaches();
      expect(next().getAttribute("data-loading")).toBe("true");

      pageByText.set("Unit 2.", "ready");
      notifyCaches();
      expect(next().getAttribute("data-loading")).not.toBe("true");
    });

    it("unsubscribes from both caches on unmount", () => {
      const view = render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(speechListeners.size).toBeGreaterThan(0);
      expect(pageListeners.size).toBeGreaterThan(0);
      view.unmount();
      expect(speechListeners.size).toBe(0);
      expect(pageListeners.size).toBe(0);
    });

    it("marks next unit while the unit after the playhead is warming", () => {
      cacheByText.set("Unit 2.", "warming");
      render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(nextUnit().getAttribute("data-loading")).toBe("true");
      expect(prevUnit().hasAttribute("data-loading")).toBe(false);
    });

    it.each(["ready", "cold"] as const)("does not mark next unit when it is %s", (state) => {
      cacheByText.set("Unit 2.", state);
      render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(nextUnit().getAttribute("data-loading")).not.toBe("true");
    });

    it("looks only at the NEXT unit, not at later ones or the playing one", () => {
      cacheByText.set("Unit 1.", "warming");
      cacheByText.set("Unit 3.", "warming");
      render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(0)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(nextUnit().getAttribute("data-loading")).not.toBe("true");
    });

    it("does not mark a disabled next unit (no next unit)", () => {
      cacheByText.set("Unit 3.", "warming");
      render(
        <SpeechControlBar sessionId={KEY} speech={speechAt(2)} answerOpen={false} onToggleAnswer={() => {}} send={() => true} />,
      );
      expect(nextUnit()).toBeDisabled();
      expect(nextUnit().getAttribute("data-loading")).not.toBe("true");
    });

    it("stays clickable and still calls onNextUnit while loading", () => {
      cacheByText.set("Unit 2.", "warming");
      const speech = renderCell({ progress: at(0) });
      expect(nextUnit().getAttribute("data-loading")).toBe("true");
      expect(nextUnit()).not.toBeDisabled();
      fireEvent.click(nextUnit());
      expect(speech.onNextUnit).toHaveBeenCalledWith(KEY);
    });
  });

  it("unit step buttons are disabled before the first answer", () => {
    renderCell({ progress: null, units: [], state: "empty" });
    expect(prevUnit()).toBeDisabled();
    expect(nextUnit()).toBeDisabled();
    expect(screen.getByTestId(`speech-bar-playpause-${KEY}`)).toBeDisabled();
  });
});
