import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { useAnswerSwipe } from "../useAnswerSwipe";

function Probe(props: {
  enabled: boolean;
  onNext: () => void;
  onPrevious: () => void;
}) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useAnswerSwipe({ target: el, ...props });
  return <div data-testid="body" ref={setEl} />;
}

function swipe(el: Element, from: [number, number], to: [number, number]) {
  fireEvent.touchStart(el, { touches: [{ clientX: from[0], clientY: from[1] }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
}

describe("useAnswerSwipe", () => {
  const onNext = vi.fn();
  const onPrevious = vi.fn();
  let innerWidth: number;

  beforeEach(() => {
    onNext.mockReset();
    onPrevious.mockReset();
    innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
  });
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { value: innerWidth, configurable: true });
  });

  const setup = (enabled = true) => {
    const r = render(<Probe enabled={enabled} onNext={onNext} onPrevious={onPrevious} />);
    return r.getByTestId("body");
  };

  it("swipe left on the answer pane steps to the newer answer", () => {
    swipe(setup(), [300, 200], [150, 205]);
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrevious).not.toHaveBeenCalled();
  });

  it("swipe right on the answer pane steps to the older answer", () => {
    swipe(setup(), [100, 200], [250, 190]);
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("a swipe starting within 24px of an edge is ignored", () => {
    const el = setup();
    swipe(el, [20, 200], [200, 200]);
    swipe(el, [380, 200], [200, 200]);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrevious).not.toHaveBeenCalled();
  });

  it("swipes are ignored while a side panel is open", () => {
    // The pane hands `enabled: false` while a side panel is open.
    const el = setup(false);
    swipe(el, [300, 200], [100, 200]);
    swipe(el, [100, 200], [300, 200]);
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrevious).not.toHaveBeenCalled();
  });

  it("a vertical drag does not step answers", () => {
    const el = setup();
    swipe(el, [200, 100], [120, 300]); // mostly vertical
    swipe(el, [200, 200], [170, 200]); // below the distance threshold
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrevious).not.toHaveBeenCalled();
  });

  it("a second finger on a sibling element cancels the swipe", () => {
    const el = setup();
    const sibling = document.createElement("div");
    document.body.appendChild(sibling);
    fireEvent.touchStart(el, { touches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchStart(sibling, {
      touches: [
        { clientX: 300, clientY: 200 },
        { clientX: 200, clientY: 500 },
      ],
    });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 150, clientY: 205 }], touches: [] });
    expect(onNext).not.toHaveBeenCalled();
    expect(onPrevious).not.toHaveBeenCalled();
    sibling.remove();
  });

  it("ending a swipe while another finger is still down does nothing", () => {
    const el = setup();
    fireEvent.touchStart(el, { touches: [{ clientX: 300, clientY: 200 }] });
    fireEvent.touchEnd(el, {
      changedTouches: [{ clientX: 150, clientY: 205 }],
      touches: [{ clientX: 200, clientY: 500 }],
    });
    expect(onNext).not.toHaveBeenCalled();
  });

  it("no swipe handling on desktop", () => {
    // Desktop is `enabled: false`: no listener may be attached to the target.
    const spy = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const el = setup(false);
    const touchOnTarget = spy.mock.calls.filter(
      ([type], i) => String(type).startsWith("touch") && spy.mock.contexts[i] === el,
    );
    expect(touchOnTarget).toHaveLength(0);
    swipe(el, [300, 200], [100, 200]);
    expect(onNext).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
