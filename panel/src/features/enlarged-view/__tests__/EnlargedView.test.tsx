import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { EnlargedView, type EnlargedItem } from "../EnlargedView";

const picture = (n: number): EnlargedItem => ({
  key: `shot-${n}`,
  caption: `Chart legend ${n}`,
  content: <img src={`/shot-${n}.png`} alt={`Chart legend ${n}`} />,
});
const THREE = [picture(1), picture(2), picture(3)];

/**
 * The view as a caller mounts it: a React child of the element that opens it,
 * under an ancestor with its own `onKeyDown` — the answer pane's shape, where
 * that handler writes Escape to the terminal. A portal moves the DOM, not the
 * React tree, so the ancestor's handler is on the view's synthetic bubble path.
 */
function Opener({
  items = THREE,
  startIndex = 0,
  onClose = () => {},
  onAncestorKey = () => {},
  keepOpen = false,
}: {
  items?: EnlargedItem[];
  startIndex?: number;
  onClose?: () => void;
  onAncestorKey?: (e: ReactKeyboardEvent) => void;
  /** A caller that ignores `onClose` and leaves the view mounted. */
  keepOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="pane" onKeyDown={onAncestorKey}>
      <button type="button" onClick={() => setOpen(true)}>
        Enlarge
      </button>
      {open && (
        <EnlargedView
          items={items}
          startIndex={startIndex}
          onClose={() => {
            onClose();
            if (!keepOpen) setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function openView(props: Parameters<typeof Opener>[0] = {}) {
  const utils = render(<Opener {...props} />);
  const opener = screen.getByRole("button", { name: "Enlarge" });
  opener.focus();
  fireEvent.click(opener);
  return { ...utils, opener, view: screen.getByRole("dialog", { name: "Enlarged view" }) };
}

/** A key pressed where the keyboard is: on the focused element. */
const press = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });

/** Source text without its comments: blocks (JSX ones included) and `//` lines. */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/**
 * Every `z-[n]` in the code of a source file of the panel, as numbers. A tier
 * that is only mentioned in a comment does not count, and a file that has none
 * left is an error: the class the test relies on is gone from it.
 */
const tiersIn = (...path: string[]): number[] => {
  const code = withoutComments(readFileSync(join(__dirname, "..", "..", ...path), "utf8"));
  const tiers = Array.from(code.matchAll(/\bz-\[(\d+)\]/g), (m) => Number(m[1]));
  if (tiers.length === 0) throw new Error(`no z-[n] class left in the code of ${path.join("/")}`);
  return tiers;
};

/** An item whose content is some controls in front of a picture. */
const withControls = (content: ReactNode): EnlargedItem => ({
  key: "controls",
  caption: "Controls",
  content: (
    <div>
      {content}
      <img src="/shot-9.png" alt="Controls" />
    </div>
  ),
});

const shownSrc = (view: HTMLElement) => within(view).getByRole("img").getAttribute("src");

afterEach(() => cleanup());

describe("EnlargedView", () => {
  it("opens on the start item with its caption", () => {
    const { view } = openView({ startIndex: 1 });

    expect(shownSrc(view)).toBe("/shot-2.png");
    expect(within(view).getByText("Chart legend 2")).toBeTruthy();
    expect(within(view).getByText("2 / 3")).toBeTruthy();
    expect(view.getAttribute("aria-modal")).toBe("true");
    // In a portal on the body, not inside the element that opened it.
    expect(screen.getByTestId("pane").contains(view)).toBe(false);
    expect(view.parentElement?.parentElement).toBe(document.body);
    // Its own tier, above the fullscreen layer's z-[90].
    expect(view.parentElement?.className).toContain("z-[98]");
    expect(view.contains(document.activeElement)).toBe(true);
  });

  it("opens on the nearest item when the start index is out of range", () => {
    const high = openView({ startIndex: 7 });
    expect(shownSrc(high.view)).toBe("/shot-3.png");
    cleanup();

    const low = openView({ startIndex: -2 });
    expect(shownSrc(low.view)).toBe("/shot-1.png");
    cleanup();

    const odd = openView({ startIndex: Number.NaN });
    expect(shownSrc(odd.view)).toBe("/shot-1.png");
  });

  it("shows nothing when there are no items", () => {
    render(<EnlargedView items={[]} startIndex={0} onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows any content, not only images", () => {
    const diagram: EnlargedItem = {
      key: "diagram",
      caption: "Request flow",
      content: (
        <svg viewBox="0 0 40 20" role="img" aria-label="Request flow diagram">
          <rect width="40" height="20" />
        </svg>
      ),
    };
    const { view } = openView({ items: [picture(1), diagram], startIndex: 1 });

    const svg = within(view).getByRole("img", { name: "Request flow diagram" });
    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(within(view).getByText("Request flow")).toBeTruthy();
    const svgStage = svg.parentElement!;
    expect(svgStage.hasAttribute("data-enlarged-content")).toBe(true);

    // A picture sits in the very same stage, with the same classes.
    fireEvent.click(within(view).getByRole("button", { name: "Previous" }));
    const img = within(view).getByRole("img", { name: "Chart legend 1" });
    expect(img.parentElement!.hasAttribute("data-enlarged-content")).toBe(true);
    expect(img.parentElement!.className).toBe(svgStage.className);
  });

  it("closes by button, Escape and backdrop", () => {
    const byButton = vi.fn();
    const first = openView({ onClose: byButton });
    fireEvent.click(within(first.view).getByRole("button", { name: "Close" }));
    expect(byButton).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    const byEscape = vi.fn();
    openView({ onClose: byEscape });
    press("Escape");
    expect(byEscape).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    const byBackdrop = vi.fn();
    const third = openView({ onClose: byBackdrop });
    // A click on the view itself is not a click outside it.
    fireEvent.click(third.view);
    fireEvent.click(within(third.view).getByRole("img"));
    expect(byBackdrop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("enlarged-view-backdrop"));
    expect(byBackdrop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();

    // A caller that is slow to unmount still hears about the close once.
    const once = vi.fn();
    const fourth = openView({ onClose: once, keepOpen: true });
    press("Escape");
    press("Escape");
    fireEvent.click(within(fourth.view).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByTestId("enlarged-view-backdrop"));
    expect(once).toHaveBeenCalledTimes(1);
  });

  it("returns the focus to the opener", () => {
    const { opener, view } = openView();
    expect(document.activeElement).not.toBe(opener);

    fireEvent.click(within(view).getByRole("button", { name: "Next" }));
    press("Escape");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps Escape from outside handlers", () => {
    const onClose = vi.fn();
    // The four kinds of listener the panel really has around an answer pane:
    // a React `onKeyDown` on an ancestor of the opener (AnswerPane writes
    // Escape to the terminal from one), `keydown` on `document` and on `window`
    // in the bubble phase, and `window` in the capture phase.
    const ancestor = vi.fn();
    const onDocument = vi.fn();
    const onWindow = vi.fn();
    const onWindowCapture = vi.fn();
    openView({ onClose, onAncestorKey: (e) => ancestor(e.key), keepOpen: true });
    const record = (spy: (key: string) => void) => (e: Event) => spy((e as KeyboardEvent).key);
    const listeners = [
      [document, record(onDocument), false],
      [window, record(onWindow), false],
      // Registered after the view opened, as a hook re-subscribing would be.
      [window, record(onWindowCapture), true],
    ] as const;
    for (const [target, fn, capture] of listeners) target.addEventListener("keydown", fn, capture);

    try {
      // Control: another key does reach every one of them, so a silent spy
      // below means the view stopped the key, not that the spy is deaf.
      press("a");
      for (const spy of [ancestor, onDocument, onWindow, onWindowCapture]) {
        expect(spy).toHaveBeenCalledWith("a");
        spy.mockClear();
      }

      // With the focus in the view, and with the focus lost to the body.
      const fromView = press("Escape");
      (document.activeElement as HTMLElement).blur();
      const fromBody = fireEvent.keyDown(document.body, { key: "Escape" });

      for (const spy of [ancestor, onDocument, onWindow, onWindowCapture]) {
        expect(spy).not.toHaveBeenCalled();
      }
      // `fireEvent` returns false for a cancelled event: handlers that only
      // look at `defaultPrevented` stand down as well.
      expect(fromView).toBe(false);
      expect(fromBody).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      for (const [target, fn, capture] of listeners) target.removeEventListener("keydown", fn, capture);
    }
  });

  it("lets go of the keyboard once it is closed", () => {
    const onWindow = vi.fn();
    openView();
    press("Escape");
    window.addEventListener("keydown", onWindow);
    try {
      press("Escape");
      expect(onWindow).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onWindow);
    }
  });

  it("wraps around with buttons and arrow keys", () => {
    const { view } = openView({ startIndex: 2 });
    const next = within(view).getByRole("button", { name: "Next" });
    const previous = within(view).getByRole("button", { name: "Previous" });

    fireEvent.click(next);
    expect(shownSrc(view)).toBe("/shot-1.png");
    expect(within(view).getByText("Chart legend 1")).toBeTruthy();
    fireEvent.click(previous);
    expect(shownSrc(view)).toBe("/shot-3.png");

    press("ArrowRight");
    expect(shownSrc(view)).toBe("/shot-1.png");
    press("ArrowRight");
    expect(shownSrc(view)).toBe("/shot-2.png");
    press("ArrowLeft");
    press("ArrowLeft");
    expect(shownSrc(view)).toBe("/shot-3.png");
    expect(within(view).getByText("3 / 3")).toBeTruthy();

    // A chord is somebody else's shortcut, not a step.
    press("ArrowRight", { altKey: true });
    expect(shownSrc(view)).toBe("/shot-3.png");
  });

  it("keeps its place when the items change while it is open", () => {
    const { view, rerender } = openView({ startIndex: 1 });
    expect(shownSrc(view)).toBe("/shot-2.png");

    // An item arrives in front: the shown one is followed by its key.
    rerender(<Opener items={[picture(0), ...THREE]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-2.png");
    expect(within(view).getByText("3 / 4")).toBeTruthy();

    // The shown item goes away: the view stays in range.
    rerender(<Opener items={[picture(0)]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-0.png");
    expect(within(view).queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("has no stepping with one item", () => {
    const { view } = openView({ items: [picture(1)] });

    expect(within(view).queryByRole("button", { name: "Previous" })).toBeNull();
    expect(within(view).queryByRole("button", { name: "Next" })).toBeNull();
    expect(within(view).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(within(view).queryByText("1 / 1")).toBeNull();

    press("ArrowRight");
    press("ArrowLeft");
    expect(shownSrc(view)).toBe("/shot-1.png");
  });

  it("keeps the focus inside", () => {
    const { view, opener } = openView();
    const previous = within(view).getByRole("button", { name: "Previous" });
    const close = within(view).getByRole("button", { name: "Close" });

    // jsdom does not move the focus on Tab, so what is checked is the wrap at
    // both ends (the key cancelled, the focus set) and that nothing in between
    // is interfered with.
    close.focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(previous);

    expect(press("Tab", { shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(close);

    within(view).getByRole("button", { name: "Next" }).focus();
    expect(press("Tab")).toBe(true);

    // The focus got out (a click on the page behind, a script): Tab brings it back.
    opener.focus();
    expect(press("Tab")).toBe(false);
    expect(view.contains(document.activeElement)).toBe(true);
  });

  it("skips content that cannot take the focus", () => {
    const withDeadControls: EnlargedItem = {
      key: "controls",
      caption: "Controls",
      content: (
        <div>
          <button type="button" style={{ display: "none" }}>
            Not rendered
          </button>
          <div style={{ visibility: "hidden" }}>
            <button type="button">Invisible</button>
          </div>
          <div hidden>
            <button type="button">In a hidden block</button>
          </div>
          <div inert>
            <a href="/somewhere">In an inert block</a>
          </div>
          <button type="button" disabled>
            Disabled
          </button>
          <fieldset disabled>
            <button type="button">Disabled by its fieldset</button>
            <input aria-label="Disabled by its fieldset too" />
          </fieldset>
          <input type="hidden" name="token" />
          {/* A hidden input takes no focus, whatever its tabindex says — and
              whatever a stylesheet makes of its `display`: without the rule
              below, `display: none` alone would keep this one out. */}
          <style>{".shown-anyway { display: block !important; }"}</style>
          <input type="hidden" name="token-with-tabindex" tabIndex={0} className="shown-anyway" />
          <button type="button" tabIndex={-1}>
            Out of the tab order
          </button>
          <img src="/shot-9.png" alt="Controls" />
        </div>
      ),
    };
    const { view } = openView({ items: [withDeadControls, picture(1)] });
    const previous = within(view).getByRole("button", { name: "Previous" });
    const close = within(view).getByRole("button", { name: "Close" });

    // The first and the last real controls are the view's own buttons: the
    // wrap goes to them, not to something in the content that Tab cannot reach.
    close.focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(previous);

    expect(press("Tab", { shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(close);

    // From the view itself (where the focus is on open) Tab enters at the
    // first real control too.
    view.focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(previous);
  });

  it("counts what the browser's Tab reaches in the content", () => {
    const { view } = openView({
      items: [
        withControls(
          <>
            <div contentEditable suppressContentEditableWarning data-testid="note">
              Note
            </div>
            <div contentEditable={false} suppressContentEditableWarning>
              Not editable
            </div>
            <details open>
              <summary>More</summary>
              <summary>Not the summary of the details</summary>
            </details>
            {/* Hidden from assistive technology, not from the keyboard. */}
            <div aria-hidden="true">
              <button type="button">Decoration</button>
            </div>
          </>,
        ),
      ],
    });
    const close = within(view).getByRole("button", { name: "Close" });
    const note = within(view).getByTestId("note");
    const decoration = within(view).getByText("Decoration");

    // The editable block is the first stop: the wrap from the end lands on it.
    close.focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(note);
    expect(press("Tab", { shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(close);

    // The stops between the ends are the browser's own steps, in its order:
    // the first summary and the aria-hidden button are among them, the
    // non-editable block and the second summary are not.
    const summary = within(view).getByText("More");
    summary.tabIndex = 0; // jsdom cannot focus a summary without it
    summary.focus();
    expect(press("Tab")).toBe(true);
    decoration.focus();
    expect(press("Tab")).toBe(true);
    expect(document.activeElement).toBe(decoration);
  });

  it("ends the cycle on a summary or an aria-hidden control when it is the last stop", () => {
    // With the view's own buttons out of the way (one item: only Close, which
    // comes last), the first stop decides where the wrap from Close lands.
    // What a closed details folds away is not rendered, so it is no stop.
    const first = openView({
      items: [
        withControls(
          <details>
            <button type="button">Folded away</button>
            <summary>More</summary>
          </details>,
        ),
      ],
    });
    within(first.view).getByRole("button", { name: "Close" }).focus();
    const summary = within(first.view).getByText("More");
    summary.tabIndex = 0; // jsdom cannot focus a summary without it
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(summary);
    cleanup();

    // A summary is a stop by itself, with no tabindex written on it. jsdom
    // does not move the focus to one, so what is checked is that the view
    // asks for it, and that the control after it is not taken for the first.
    const plain = openView({
      items: [
        withControls(
          <>
            <details>
              <summary>More</summary>
            </details>
            <button type="button">After the summary</button>
          </>,
        ),
      ],
    });
    const plainSummary = within(plain.view).getByText("More");
    const after = within(plain.view).getByRole("button", { name: "After the summary" });
    expect(plainSummary.hasAttribute("tabindex")).toBe(false);
    const focusSummary = vi.spyOn(plainSummary, "focus");
    within(plain.view).getByRole("button", { name: "Close" }).focus();
    expect(press("Tab")).toBe(false);
    expect(focusSummary).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(after);
    // The summary comes before this button: Shift+Tab from it is the
    // browser's own step back, not a wrap to the end.
    after.focus();
    expect(press("Tab", { shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(after);
    cleanup();

    const second = openView({
      items: [
        withControls(
          <div aria-hidden="true">
            <button type="button">Decoration</button>
          </div>,
        ),
      ],
    });
    within(second.view).getByRole("button", { name: "Close" }).focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(within(second.view).getByText("Decoration"));
  });

  it("treats a radio group as one stop", () => {
    const { view } = openView({
      items: [
        withControls(
          <>
            <input type="radio" name="size" aria-label="Small" />
            <input type="radio" name="size" aria-label="Medium" defaultChecked />
            <input type="radio" name="size" aria-label="Large" />
          </>,
        ),
      ],
    });
    const close = within(view).getByRole("button", { name: "Close" });

    // The group is entered at its checked radio, not at its first one.
    close.focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(within(view).getByLabelText("Medium"));
    cleanup();

    // Nothing checked: the first one stands for the group.
    const unchecked = openView({
      items: [
        withControls(
          <>
            <input type="radio" name="size" aria-label="Small" />
            <input type="radio" name="size" aria-label="Large" />
          </>,
        ),
      ],
    });
    within(unchecked.view).getByRole("button", { name: "Close" }).focus();
    expect(press("Tab")).toBe(false);
    expect(document.activeElement).toBe(within(unchecked.view).getByLabelText("Small"));
    cleanup();

    // Radios without a name are no group — each is a stop, checked or not —
    // and the same name under another form is another group.
    for (const content of [
      <>
        <input type="radio" aria-label="First" />
        <input type="radio" aria-label="Second" defaultChecked />
      </>,
      <>
        <form>
          <input type="radio" name="size" aria-label="First" />
        </form>
        <form>
          <input type="radio" name="size" aria-label="Second" defaultChecked />
        </form>
      </>,
    ]) {
      const apart = openView({ items: [withControls(content)] });
      within(apart.view).getByRole("button", { name: "Close" }).focus();
      expect(press("Tab")).toBe(false);
      expect(document.activeElement).toBe(within(apart.view).getByLabelText("First"));
      cleanup();
    }
  });

  it("follows the fallback item once the original is gone", () => {
    const [a, b, c] = THREE as [EnlargedItem, EnlargedItem, EnlargedItem];
    const { view, rerender } = openView({ startIndex: 1 });
    expect(shownSrc(view)).toBe("/shot-2.png");

    // B goes away: its place is taken by the one after it.
    rerender(<Opener items={[a, c]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-3.png");

    // That item is the shown one from now on: it is followed when it moves…
    rerender(<Opener items={[picture(0), a, c]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-3.png");
    expect(within(view).getByText("3 / 3")).toBeTruthy();

    // …and B coming back does not take the view back.
    rerender(<Opener items={[picture(0), a, b, c]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-3.png");
    expect(within(view).getByText("4 / 4")).toBeTruthy();
  });

  it("sits above the fullscreen layer and below the dialogs", () => {
    const { view } = openView();
    const backdrop = view.parentElement!;
    expect(backdrop.className.split(/\s+/)).toContain("z-[98]");
    const own = Number(/\bz-\[(\d+)\]/.exec(backdrop.className)![1]);

    // The real values, read from the sources: the fullscreen layers, the
    // menus a fullscreen cell opens and the player raised over a layer are
    // below the view; the dialogs (the quick finder, the close-task dialog,
    // the action modal) are above it.
    const below = [
      ...tiersIn("terminal", "TerminalFullscreenLayer.tsx"),
      ...tiersIn("terminal", "TerminalLayoutGrid.tsx"),
      ...tiersIn("speech", "SpeechPlayer.tsx"),
      ...tiersIn("speech", "PlayerDock.tsx"),
    ];
    const dialogs = [
      Math.max(...tiersIn("search", "QuickFinder.tsx")),
      ...tiersIn("terminal", "CloseTaskDialog.tsx"),
      ...tiersIn("projects", "ActionModal.tsx"),
    ];
    expect(below).toEqual(expect.arrayContaining([90, 95, 96]));
    expect(dialogs.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...below)).toBeLessThan(own);
    expect(Math.min(...dialogs)).toBeGreaterThan(own);
  });

  it("fits only the item's own picture, not pictures nested in the content", () => {
    const wrapped: EnlargedItem = {
      key: "wrapped",
      caption: "A card with an icon",
      content: (
        <div data-testid="card">
          <svg data-testid="icon" viewBox="0 0 16 16" width="16" height="16" />
          <p>Some text</p>
        </div>
      ),
    };
    const { view } = openView({ items: [wrapped] });
    const stage = within(view).getByTestId("card").parentElement!;
    const classes = stage.className.split(/\s+/);

    // The fit rules select the stage's direct child only…
    expect(classes).toEqual(expect.arrayContaining(["[&>svg]:w-full", "[&>img]:max-h-[76vh]"]));
    // …so no rule of the stage reaches the icon inside the card.
    expect(classes.filter((c) => /^\[&_/.test(c))).toEqual([]);
    expect(within(view).getByTestId("icon").getAttribute("class")).toBeNull();
  });

  it("falls back to the neighbour at the item's last position", () => {
    const { view, rerender } = openView({ startIndex: 1 });
    expect(shownSrc(view)).toBe("/shot-2.png");

    // An item arrives in front: the shown one moves from position 1 to 2.
    rerender(<Opener items={[picture(0), ...THREE]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-2.png");

    // The shown item goes away: its place (2) is taken by the one after it,
    // not by the one at the position it was opened at (1).
    rerender(<Opener items={[picture(0), picture(1), picture(3)]} startIndex={1} />);
    expect(shownSrc(view)).toBe("/shot-3.png");
    expect(within(view).getByText("3 / 3")).toBeTruthy();
  });

  it("scrolls content that does not fit instead of clipping it", () => {
    const table: EnlargedItem = {
      key: "table",
      caption: "A wide table",
      content: <table data-testid="wide-table" style={{ width: 5000, height: 5000 }} />,
    };
    const { view } = openView({ items: [table] });
    const classes = within(view).getByTestId("wide-table").parentElement!.className.split(/\s+/);

    // Anything but a picture can be larger than the stage: it is reached by
    // scrolling, from its start (a plain centred flex box would cut that off).
    expect(classes).toContain("overflow-auto");
    expect(classes).not.toContain("overflow-hidden");
    expect(classes).toEqual(expect.arrayContaining(["items-center-safe", "justify-center-safe"]));
    // A top-level picture or inline SVG is still scaled to fit.
    expect(classes).toEqual(
      expect.arrayContaining([
        "[&>img]:block",
        "[&>img]:h-auto",
        "[&>img]:max-h-[76vh]",
        "[&>img]:w-auto",
        "[&>img]:max-w-full",
        "[&>img]:object-contain",
        "[&>svg]:block",
        "[&>svg]:h-auto",
        "[&>svg]:max-h-[76vh]",
        "[&>svg]:w-full",
        "[&>svg]:max-w-full",
      ]),
    );
  });

  describe("under a dialog opened above it", () => {
    /**
     * Another modal dialog on the body, opened while the view is mounted (the
     * quick finder by its shortcut, an alert), with the focus in its field and
     * its own key handler.
     */
    function openDialogAbove(attrs: Record<string, string>) {
      const onDialogKey = vi.fn();
      const dialog = document.createElement("div");
      for (const [name, value] of Object.entries(attrs)) dialog.setAttribute(name, value);
      const field = document.createElement("input");
      const button = document.createElement("button");
      dialog.append(field, button);
      dialog.addEventListener("keydown", (e) => onDialogKey(e.key));
      document.body.append(dialog);
      field.focus();
      return { dialog, field, button, onDialogKey };
    }

    afterEach(() => {
      for (const el of document.querySelectorAll("[data-above]")) el.remove();
    });

    it.each([
      ["an aria-modal dialog", { role: "dialog", "aria-modal": "true", "data-above": "" }],
      ["an alert dialog", { role: "alertdialog", "data-above": "" }],
    ])("leaves the keys to a dialog opened above it (%s)", (_name, attrs) => {
      const onClose = vi.fn();
      const { view } = openView({ onClose, startIndex: 1 });
      const { field, button, onDialogKey } = openDialogAbove(attrs);

      // Escape is the upper dialog's: it gets there uncancelled and the view
      // stays open.
      expect(press("Escape")).toBe(true);
      expect(onDialogKey).toHaveBeenLastCalledWith("Escape");
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Enlarged view" })).toBe(view);
      expect(document.activeElement).toBe(field);

      // Tab is the upper dialog's own cycle: not cancelled, the focus not
      // pulled into the view — from its field and from its last control.
      expect(press("Tab")).toBe(true);
      expect(document.activeElement).toBe(field);
      button.focus();
      expect(press("Tab")).toBe(true);
      expect(press("Tab", { shiftKey: true })).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(onDialogKey).toHaveBeenLastCalledWith("Tab");

      // An arrow does not step the view underneath.
      expect(press("ArrowRight")).toBe(true);
      expect(onDialogKey).toHaveBeenLastCalledWith("ArrowRight");
      expect(shownSrc(view)).toBe("/shot-2.png");
      expect(onDialogKey).toHaveBeenCalledTimes(5);
    });

    it("leaves the focus in a dialog opened above it when it closes", () => {
      const { view, opener } = openView();
      const { field } = openDialogAbove({ role: "dialog", "aria-modal": "true", "data-above": "" });

      // Closed from under the dialog (a click does not move the focus here).
      fireEvent.click(within(view).getByRole("button", { name: "Close" }));

      expect(screen.queryByRole("dialog", { name: "Enlarged view" })).toBeNull();
      expect(document.activeElement).toBe(field);
      expect(document.activeElement).not.toBe(opener);
    });

    it("takes the keys back once the dialog above is gone", () => {
      const onClose = vi.fn();
      openView({ onClose });
      const { dialog } = openDialogAbove({ role: "dialog", "aria-modal": "true", "data-above": "" });

      dialog.remove();
      expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
