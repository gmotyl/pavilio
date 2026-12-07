import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { useTerminalSwipe } from "../useTerminalSwipe";

type Dir = "next" | "previous";

interface ProbeProps {
  enabled?: boolean;
  follow?: boolean;
  onDrag?: (dx: number, dir: Dir) => void;
  onCommit: (dir: Dir) => void;
  onCancel?: () => void;
  onStart?: () => void;
  /** Render the body inside the area, as the answer pane sits inside the terminal area. */
  nested?: boolean;
  /** Add a third target, as a pane registering mid-gesture changes the targets. */
  extra?: boolean;
}

/** Two targets, like the answer pane body and the terminal area of the visible cell. */
function Probe({ enabled = true, follow = false, nested = false, extra = false, ...rest }: ProbeProps) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [area, setArea] = useState<HTMLElement | null>(null);
  const [more, setMore] = useState<HTMLElement | null>(null);
  useTerminalSwipe({ targets: [body, area, extra ? more : null], enabled, follow, ...rest });
  if (nested) {
    return (
      <div data-testid="area" ref={setArea}>
        <div data-testid="body" ref={setBody} />
      </div>
    );
  }
  return (
    <>
      <div data-testid="body" ref={setBody} />
      <div data-testid="area" ref={setArea} />
      {extra && <div data-testid="extra" ref={setMore} />}
    </>
  );
}

let now = 0;
const start = (el: Element, x: number, y: number) =>
  fireEvent.touchStart(el, { touches: [{ clientX: x, clientY: y }] });
/** Returns false when the move was `preventDefault`ed. */
const move = (el: Element, x: number, y: number) =>
  fireEvent.touchMove(el, { touches: [{ clientX: x, clientY: y }] });
const end = (el: Element, x: number, y: number) =>
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: x, clientY: y }], touches: [] });

/** A slow swipe (1 s), so only the distance can make it count. */
function swipe(el: Element, from: [number, number], to: [number, number]) {
  start(el, ...from);
  now += 1000;
  end(el, ...to);
}

describe("useTerminalSwipe", () => {
  const onCommit = vi.fn();
  const onDrag = vi.fn();
  const onCancel = vi.fn();
  let innerWidth: number;

  beforeEach(() => {
    onCommit.mockReset();
    onDrag.mockReset();
    onCancel.mockReset();
    now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", { value: innerWidth, configurable: true });
  });

  const onStart = vi.fn();
  beforeEach(() => onStart.mockReset());

  const probe = (props: Partial<ProbeProps> = {}) => (
    <Probe onCommit={onCommit} onDrag={onDrag} onCancel={onCancel} onStart={onStart} {...props} />
  );
  const setup = (props: Partial<ProbeProps> = {}) => {
    const r = render(probe(props));
    return { body: r.getByTestId("body"), area: r.getByTestId("area"), r };
  };

  it("release swipe commits next on a left swipe and previous on a right swipe", () => {
    const { body, area } = setup();
    swipe(body, [300, 200], [150, 205]);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith("next");
    swipe(area, [100, 200], [250, 190]);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith("previous");
  });

  it("short or steep swipes do nothing", () => {
    const { body } = setup();
    swipe(body, [200, 200], [150, 200]); // 50 px: below 60
    swipe(body, [200, 100], [120, 300]); // mostly vertical
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("edge touches and multi-touch are ignored", () => {
    const { body } = setup();
    swipe(body, [20, 200], [200, 200]);
    swipe(body, [380, 200], [200, 200]);

    // A second finger anywhere (a sibling element) cancels the gesture.
    const sibling = document.createElement("div");
    document.body.appendChild(sibling);
    start(body, 300, 200);
    fireEvent.touchStart(sibling, {
      touches: [
        { clientX: 300, clientY: 200 },
        { clientX: 200, clientY: 500 },
      ],
    });
    end(body, 150, 205);
    sibling.remove();

    // Lifting one finger while another is still down does nothing.
    start(body, 300, 200);
    fireEvent.touchEnd(body, {
      changedTouches: [{ clientX: 150, clientY: 205 }],
      touches: [{ clientX: 200, clientY: 500 }],
    });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("disabled hook attaches no listeners", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const { body, area } = setup({ enabled: false, follow: true });
    const touchOnTargets = spy.mock.calls.filter(
      ([type], i) =>
        String(type).startsWith("touch") &&
        (spy.mock.contexts[i] === body || spy.mock.contexts[i] === area),
    );
    expect(touchOnTargets).toHaveLength(0);
    swipe(body, [300, 200], [100, 200]);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("follow mode prevents default only after a horizontal lock", () => {
    const { body } = setup({ follow: true });
    start(body, 300, 200);
    expect(move(body, 295, 201)).toBe(true); // 5 px: not locked yet
    expect(move(body, 285, 202)).toBe(false); // 15 px, flat: locked
    expect(move(body, 250, 230)).toBe(false); // stays locked
  });

  it("follow mode reports drag progress with direction", () => {
    const { body, area } = setup({ follow: true });
    start(body, 300, 200);
    move(body, 295, 200);
    expect(onDrag).not.toHaveBeenCalled();
    move(body, 280, 200);
    expect(onDrag).toHaveBeenLastCalledWith(-20, "next");
    move(body, 240, 200);
    expect(onDrag).toHaveBeenLastCalledWith(-60, "next");
    now += 1000;
    end(body, 240, 200);

    onDrag.mockReset();
    start(area, 100, 200);
    move(area, 130, 205);
    expect(onDrag).toHaveBeenLastCalledWith(30, "previous");
  });

  it("follow mode commits past the threshold and cancels short of it", () => {
    const { body } = setup({ follow: true });
    // 160 px of 400 = 40 %, slowly: past the distance share.
    start(body, 300, 200);
    move(body, 200, 200);
    move(body, 140, 200);
    now += 1000;
    end(body, 140, 200);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith("next");
    expect(onCancel).not.toHaveBeenCalled();

    // 100 px (25 %) slowly: short of it, released back.
    start(body, 100, 200);
    move(body, 200, 200);
    now += 1000;
    end(body, 200, 200);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);

    // The same 100 px as a flick (50 ms): commits.
    start(body, 100, 200);
    move(body, 200, 200);
    now += 50;
    end(body, 200, 200);
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenLastCalledWith("previous");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("follow mode measures the threshold on the widest target, not the innermost", () => {
    const { body, area } = setup({ follow: true, nested: true });
    // The answer pane body is narrower than the cell it sits in.
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue({ width: 200 } as DOMRect);
    vi.spyOn(area, "getBoundingClientRect").mockReturnValue({ width: 400 } as DOMRect);
    // 100 px slowly: half the body, but only 25 % of the cell — short of it.
    start(body, 300, 200);
    move(body, 200, 200);
    now += 1000;
    end(body, 200, 200);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("vertical drag in follow mode never prevents default", () => {
    const { body } = setup({ follow: true });
    start(body, 200, 100);
    expect(move(body, 202, 120)).toBe(true);
    expect(move(body, 260, 180)).toBe(true); // drifts sideways later: still vertical
    expect(move(body, 100, 300)).toBe(true);
    // A later flat stretch (dx 80, dy 12 from here) cannot re-judge it: vertical is latched.
    expect(move(body, 180, 312)).toBe(true);
    expect(move(body, 260, 312)).toBe(true);
    now += 1000;
    end(body, 100, 300);
    expect(onDrag).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("release mode never prevents default", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const { body, area } = setup();
    const onTargets = spy.mock.calls.filter(
      ([type], i) =>
        String(type).startsWith("touch") &&
        (spy.mock.contexts[i] === body || spy.mock.contexts[i] === area),
    );
    expect(onTargets.length).toBeGreaterThan(0);
    for (const [type, , options] of onTargets) {
      expect(type).not.toBe("touchmove");
      expect(options).toMatchObject({ passive: true });
    }
    start(body, 300, 200);
    expect(move(body, 285, 201)).toBe(true); // flat and past the lock distance
    expect(move(body, 200, 205)).toBe(true);
    now += 1000;
    end(body, 200, 205);
    expect(onCommit).toHaveBeenCalledWith("next");
  });

  it("a steep first move in follow mode does not lock", () => {
    const { body } = setup({ follow: true });
    start(body, 200, 200);
    expect(move(body, 215, 225)).toBe(true); // dx 15 (past 10) but slope 1.67
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("listeners are removed on unmount and when disabled", () => {
    const winAdd = vi.spyOn(window, "addEventListener");
    const winRemove = vi.spyOn(window, "removeEventListener");
    const touchStartsOn = (s: typeof winAdd) =>
      s.mock.calls.filter(([type]) => type === "touchstart").map(([, fn]) => fn);

    // enabled → false
    const { body, r } = setup({ follow: true });
    r.rerender(probe({ follow: true, enabled: false }));
    expect(touchStartsOn(winRemove)).toEqual(touchStartsOn(winAdd));
    swipe(body, [300, 200], [100, 200]);
    start(body, 300, 200);
    move(body, 200, 200);
    end(body, 100, 200);
    expect(onStart).not.toHaveBeenCalled();
    expect(onDrag).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    r.unmount();

    // unmount
    winAdd.mockClear();
    winRemove.mockClear();
    const second = setup({ follow: true });
    second.r.unmount();
    expect(touchStartsOn(winAdd)).toHaveLength(1);
    expect(touchStartsOn(winRemove)).toEqual(touchStartsOn(winAdd));
    start(second.body, 300, 200);
    move(second.body, 200, 200);
    end(second.body, 100, 200);
    expect(onStart).not.toHaveBeenCalled();
    expect(onDrag).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("nested targets handle each touch once", () => {
    const { body } = setup({ follow: true, nested: true });
    start(body, 300, 200);
    move(body, 280, 200);
    move(body, 140, 200);
    now += 1000;
    end(body, 140, 200);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onDrag).toHaveBeenCalledTimes(2);
    expect(onCommit).toHaveBeenCalledTimes(1);

    swipe(body, [300, 200], [290, 200]); // never locks: nothing
    start(body, 300, 200);
    move(body, 280, 200);
    now += 1000;
    end(body, 280, 200);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("reports the start of an accepted gesture", () => {
    const { body } = setup();
    start(body, 300, 200);
    expect(onStart).toHaveBeenCalledTimes(1);
    start(body, 10, 200); // edge
    start(body, 395, 200); // edge
    fireEvent.touchStart(body, {
      touches: [
        { clientX: 300, clientY: 200 },
        { clientX: 200, clientY: 300 },
      ],
    });
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("a second finger cancels a locked follow drag", () => {
    const { body } = setup({ follow: true });
    const sibling = document.createElement("div");
    document.body.appendChild(sibling);
    const twoFingers = {
      touches: [
        { clientX: 280, clientY: 200 },
        { clientX: 200, clientY: 500 },
      ],
    };

    // Landing elsewhere: only the window sees it.
    start(body, 300, 200);
    move(body, 280, 200);
    expect(onDrag).toHaveBeenCalled();
    fireEvent.touchStart(sibling, twoFingers);
    expect(onCancel).toHaveBeenCalledTimes(1);
    end(body, 140, 200);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Landing on a target: its own touchstart handler sees it first.
    start(body, 300, 200);
    move(body, 280, 200);
    fireEvent.touchStart(body, twoFingers);
    expect(onCancel).toHaveBeenCalledTimes(2);

    // Before the lock nothing was painted: nothing to cancel.
    start(body, 300, 200);
    fireEvent.touchStart(sibling, twoFingers);
    expect(onCancel).toHaveBeenCalledTimes(2);
    sibling.remove();
  });

  it("targets changing mid locked follow drag cancel it", () => {
    const { body, r } = setup({ follow: true });
    start(body, 300, 200);
    move(body, 280, 200);
    move(body, 240, 200);
    r.rerender(probe({ follow: true, extra: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    // The rest of the gesture is lost with the old listeners.
    now += 1000;
    end(body, 100, 200);
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // An unlocked or finished gesture has nothing to cancel.
    r.rerender(probe({ follow: true }));
    start(body, 300, 200);
    r.rerender(probe({ follow: true, extra: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
