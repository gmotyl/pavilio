import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { useSwipeUpHome } from "../useSwipeUpHome";

interface ProbeProps {
  enabled?: boolean;
  /** Render the key; a composer chip can go while a finger is on it. */
  withKey?: boolean;
  onDrag: (dy: number, ready: boolean) => void;
  onCommit: () => void;
  onCancel: () => void;
}

/** A sideways-scrolling bottom bar holding a key, a text field and a list. */
function Probe({ enabled = true, withKey = true, ...rest }: ProbeProps) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  useSwipeUpHome({ target: bar, enabled, ...rest });
  return (
    <div data-testid="bar" ref={setBar} style={{ overflow: "auto hidden" }}>
      {withKey && <button data-testid="key" />}
      {/* `auto` is every browser's own default for a textarea; jsdom has none. */}
      <textarea data-testid="field" style={{ overflowY: "auto" }} />
      <div data-testid="list" style={{ overflowY: "auto" }}>
        <span data-testid="option" />
      </div>
    </div>
  );
}

let now = 0;
const start = (el: Element, x: number, y: number) =>
  fireEvent.touchStart(el, { touches: [{ clientX: x, clientY: y }] });
/** Returns false when the move was `preventDefault`ed. */
const move = (el: Element, x: number, y: number) =>
  fireEvent.touchMove(el, { touches: [{ clientX: x, clientY: y }] });
/** A release 1 s after the last event, so only the distance can commit, unless `ms` says otherwise. */
const end = (el: Element, x: number, y: number, ms = 1000) => {
  now += ms;
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: x, clientY: y }], touches: [] });
};

describe("useSwipeUpHome", () => {
  const onDrag = vi.fn();
  const onCommit = vi.fn();
  const onCancel = vi.fn();
  let size: { width: number; height: number };

  beforeEach(() => {
    for (const fn of [onDrag, onCommit, onCancel]) fn.mockReset();
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    size = { width: window.innerWidth, height: window.innerHeight };
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: size.width, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: size.height, configurable: true });
  });

  const probe = (props: Partial<ProbeProps> = {}) => (
    <Probe onDrag={onDrag} onCommit={onCommit} onCancel={onCancel} {...props} />
  );
  const setup = (props: Partial<ProbeProps> = {}) => {
    const r = render(probe(props));
    return { r, bar: r.getByTestId("bar"), key: r.getByTestId("key"), field: r.getByTestId("field") };
  };
  const expectNothing = () => {
    expect(onDrag).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  };

  it("locks on an upward drag and stops the browser scrolling", () => {
    const add = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const { bar, key } = setup();
    // jsdom honours preventDefault either way; a phone needs the explicit opt-out.
    const moves = add.mock.calls.filter(
      ([type], i) => type === "touchmove" && add.mock.contexts[i] === bar,
    );
    expect(moves.map(([, , options]) => options)).toEqual([{ passive: false }]);

    start(key, 200, 700);
    expect(move(key, 200, 691)).toBe(true); // 9 px: not judged yet
    expect(onDrag).not.toHaveBeenCalled();
    expect(move(key, 203, 688)).toBe(false);
    expect(onDrag).toHaveBeenLastCalledWith(12, false);
    expect(move(key, 260, 640)).toBe(false); // drifts sideways later: stays locked
    expect(onDrag).toHaveBeenLastCalledWith(60, false);
    // Dragged back below where it started: no travel, still held.
    expect(move(key, 200, 720)).toBe(false);
    expect(onDrag).toHaveBeenLastCalledWith(0, false);
  });

  it("leaves a sideways or downward drag alone", () => {
    const { bar } = setup();
    for (const [x, y] of [
      [215, 698], // sideways
      [212, 688], // diagonal
      [200, 715], // down
    ]) {
      start(bar, 200, 700);
      expect(move(bar, x, y)).toBe(true);
      // Turning upward later does not re-judge it.
      expect(move(bar, 200, 500)).toBe(true);
      end(bar, 200, 500);
    }
    expectNothing();
  });

  it("commits at 96 px and on a flick", () => {
    const { bar } = setup();
    start(bar, 200, 700);
    move(bar, 200, 605);
    expect(onDrag).toHaveBeenLastCalledWith(95, false);
    move(bar, 200, 604);
    expect(onDrag).toHaveBeenLastCalledWith(96, true);
    end(bar, 200, 604);
    expect(onCommit).toHaveBeenCalledTimes(1);

    start(bar, 200, 700);
    move(bar, 200, 660);
    end(bar, 200, 660, 50); // 40 px in 50 ms
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels a short or withdrawn drag", () => {
    const { bar } = setup();
    start(bar, 200, 700);
    move(bar, 200, 605);
    end(bar, 200, 605);
    expect(onCancel).toHaveBeenCalledTimes(1);

    start(bar, 200, 700);
    move(bar, 200, 560);
    expect(onDrag).toHaveBeenLastCalledWith(140, true);
    move(bar, 200, 650);
    expect(onDrag).toHaveBeenLastCalledWith(50, false);
    end(bar, 200, 650);
    expect(onCancel).toHaveBeenCalledTimes(2);

    // A tap never locked: nothing to cancel.
    start(bar, 200, 700);
    end(bar, 200, 700);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("ignores touches at the screen edges", () => {
    const { bar } = setup();
    for (const [x, y] of [
      [24, 700],
      [376, 700],
      [200, 792],
    ]) {
      start(bar, x, y);
      expect(move(bar, x, 500)).toBe(true);
      end(bar, x, 500);
    }
    expectNothing();

    start(bar, 25, 791);
    move(bar, 25, 600);
    end(bar, 25, 600);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("a second finger or touchcancel aborts", () => {
    const { bar } = setup();
    const twoFingers = {
      touches: [
        { clientX: 200, clientY: 580 },
        { clientX: 100, clientY: 300 },
      ],
    };
    const aborts = [
      () => fireEvent.touchStart(document.body, twoFingers),
      () => fireEvent.touchStart(bar, twoFingers),
      () => fireEvent.touchCancel(bar),
    ];
    aborts.forEach((abort, i) => {
      start(bar, 200, 700);
      move(bar, 200, 580);
      abort();
      expect(onCancel).toHaveBeenCalledTimes(i + 1);
      expect(move(bar, 200, 560)).toBe(true);
      end(bar, 200, 560);
      expect(onCancel).toHaveBeenCalledTimes(i + 1);

      // Before the lock nothing had started.
      start(bar, 200, 700);
      abort();
      expect(onCancel).toHaveBeenCalledTimes(i + 1);
    });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("detaching mid-drag cancels once", () => {
    const { bar, r } = setup();
    start(bar, 200, 700);
    move(bar, 200, 580);
    r.rerender(probe({ enabled: false }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    end(bar, 200, 580);

    r.rerender(probe());
    start(bar, 200, 700);
    move(bar, 200, 580);
    r.unmount();
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("the touched element leaving mid-drag cancels once", () => {
    // Its touch events go on to it alone and no longer bubble to the bar.
    for (const last of ["move", "end", "cancel"]) {
      onCancel.mockReset();
      const { key, r } = setup();
      start(key, 200, 700);
      move(key, 200, 580);
      r.rerender(probe({ withKey: false }));
      if (last === "move") move(key, 200, 570);
      if (last === "cancel") fireEvent.touchCancel(key);
      end(key, 200, 570);
      expect(onCancel).toHaveBeenCalledTimes(1);
      r.unmount();
      expect(onCancel).toHaveBeenCalledTimes(1);
    }
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("a commit that unmounts the bar does not cancel", () => {
    const { bar, r } = setup({
      onCommit: () => {
        onCommit();
        r.unmount();
      },
    });
    start(bar, 200, 700);
    move(bar, 200, 580);
    end(bar, 200, 580);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("new callbacks mid-drag keep the drag and are the ones called", () => {
    const { bar, r } = setup();
    start(bar, 200, 700);
    move(bar, 200, 650);
    const latest = vi.fn();
    r.rerender(probe({ onCommit: latest }));
    move(bar, 200, 580);
    end(bar, 200, 580);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("leaves a list that scrolls to scroll", () => {
    const { r, bar } = setup();
    const [list, option] = [r.getByTestId("list"), r.getByTestId("option")];
    const height = (el: Element, scroll: number, offset: number) => {
      Object.defineProperty(el, "scrollHeight", { value: scroll, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: offset, configurable: true });
    };
    const drags = () => {
      onCommit.mockReset();
      start(option, 200, 700);
      const scrolls = move(option, 200, 580);
      end(option, 200, 580);
      expect(onCommit).toHaveBeenCalledTimes(scrolls ? 0 : 1);
      return !scrolls;
    };
    height(list, 600, 220);
    expect(drags()).toBe(false);
    height(list, 120, 120); // too short to scroll
    expect(drags()).toBe(true);
    // Neither clipped content nor the bar itself is a list to scroll.
    height(option, 30, 20);
    height(bar, 60, 40);
    expect(drags()).toBe(true);
  });

  it("leaves an overflowing text field to scroll", () => {
    const { field } = setup();
    // [scrollHeight, clientHeight, offsetHeight]
    const measured = (sizes: [number, number, number]) => {
      ["scrollHeight", "clientHeight", "offsetHeight"].forEach((name, i) =>
        Object.defineProperty(field, name, { value: sizes[i], configurable: true }),
      );
      onCommit.mockReset();
      start(field, 200, 700);
      const scrolls = move(field, 200, 580);
      end(field, 200, 580);
      expect(onCommit).toHaveBeenCalledTimes(scrolls ? 0 : 1);
      return scrolls;
    };
    expect(measured([122, 106, 108])).toBe(true); // six lines, capped
    expect(measured([122, 108, 108])).toBe(true); // the same without a border
    expect(measured([50, 48, 50])).toBe(false); // sized to its content, border included
    expect(measured([50, 50, 50])).toBe(false);
  });
});
