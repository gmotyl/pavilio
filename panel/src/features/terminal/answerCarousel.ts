import { getAnswerPaneState, setAnswerPaneOpen } from "./answerPaneState";
import type { SwipeDirection } from "./useTerminalSwipe";

/** Matches the `.answer-carousel-return` transition in index.css. */
const CAROUSEL_RETURN_MS = 200;
const RETURN_CLASS = "answer-carousel-return";

/** The neighbour whose pane the drag revealed, and what its pane was before. */
interface Reveal {
  id: string;
  dir: SwipeDirection;
  wasOpen: boolean;
}

interface CarouselInputs {
  /** The answer pane root of a session, while it is mounted. */
  paneOf: (id: string) => HTMLElement | undefined;
  /** The session shown in the cell being dragged. */
  currentId: () => string | null;
  /** The neighbour in `dir` from the gesture's frozen swipe order, if any. */
  neighbour: (dir: SwipeDirection) => string | null;
}

/** "next" comes in from the right, "previous" from the left. */
const baseOffset = (dir: SwipeDirection): string => (dir === "next" ? "100%" : "-100%");

/**
 * The answer carousel of /terminals (mobile): while a horizontal drag is in
 * progress, the visible cell's answer pane and its swipe-order neighbour's
 * pane follow the finger. Only the two pane roots are written to — inline
 * `transform` (and `visibility: visible` on the neighbour's, which sits in a
 * still-hidden cell) — so no xterm moves and React does not re-render per
 * touchmove; writes are batched to one animation frame.
 *
 * The neighbour's pane is opened for the drag if it was closed, without
 * `byUser`, and put back the way it was when the drag is cancelled (after the
 * panes have animated home), reversed toward the other neighbour, or abandoned
 * (unmount, the swipe detaching). A commit clears the styles and leaves the
 * target's pane open — the commit opens it anyway.
 *
 * Not a hook: one instance per surface, driven by `useSessionSwipe`.
 */
export class AnswerCarousel {
  private reveal: Reveal | null = null;
  private dx = 0;
  private frame: number | null = null;
  private returnTimer: ReturnType<typeof setTimeout> | null = null;
  /** Every pane root a style was written to, so a reset reaches all of them. */
  private readonly touched = new Set<HTMLElement>();

  constructor(private readonly inputs: CarouselInputs) {}

  /** A locked drag of `dx` px toward `dir`. */
  drag(dx: number, dir: SwipeDirection): void {
    // A new drag while the last one is still animating home: land that one now.
    if (this.returnTimer) this.settle(null);
    const current = this.inputs.currentId();
    const target = this.inputs.neighbour(dir);
    const id = target && target !== current ? target : null;
    if (this.reveal && this.reveal.id !== id) {
      // The drag reversed onto another neighbour (or onto none).
      this.restore(this.reveal);
      this.reveal = null;
    }
    if (id) {
      if (this.reveal) {
        this.reveal.dir = dir; // a two-session order: the same pane, other side
      } else {
        const wasOpen = getAnswerPaneState(id).open;
        this.reveal = { id, dir, wasOpen };
        if (!wasOpen) setAnswerPaneOpen(id, true);
      }
    }
    this.dx = id ? dx : 0;
    this.schedule();
  }

  /** The drag was released short of the threshold: animate home, then restore. */
  cancel(): void {
    this.cancelFrame();
    if (!this.reveal && this.touched.size === 0) return;
    const current = this.currentPane();
    if (current) this.write(current, "translateX(0px)", true);
    const reveal = this.reveal;
    const neighbour = reveal ? this.inputs.paneOf(reveal.id) : undefined;
    if (reveal && neighbour) this.write(neighbour, `translateX(${baseOffset(reveal.dir)})`, true);
    if (this.returnTimer) clearTimeout(this.returnTimer);
    this.returnTimer = setTimeout(() => this.settle(null), CAROUSEL_RETURN_MS);
  }

  /**
   * End the carousel at once: clear every style and put the neighbour's pane
   * back as it was — unless it is `landedOn`, the session a commit just
   * switched to, whose pane stays open.
   */
  settle(landedOn: string | null): void {
    this.cancelFrame();
    if (this.returnTimer) {
      clearTimeout(this.returnTimer);
      this.returnTimer = null;
    }
    for (const el of this.touched) this.reset(el);
    this.touched.clear();
    const reveal = this.reveal;
    this.reveal = null;
    this.dx = 0;
    if (reveal && reveal.id !== landedOn) this.restore(reveal);
  }

  /** A pane root mounted: the neighbour's pane appears a render after the drag opened it. */
  paneMounted(id: string): void {
    if (this.reveal?.id === id && !this.returnTimer) this.schedule();
  }

  private schedule(): void {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.paint();
    });
  }

  private cancelFrame(): void {
    if (this.frame === null) return;
    cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private paint(): void {
    const current = this.currentPane();
    if (current) this.write(current, `translateX(${this.dx}px)`, false);
    const reveal = this.reveal;
    const neighbour = reveal ? this.inputs.paneOf(reveal.id) : undefined;
    if (reveal && neighbour) {
      neighbour.style.visibility = "visible";
      this.write(neighbour, `translateX(calc(${baseOffset(reveal.dir)} + ${this.dx}px))`, false);
    }
  }

  private currentPane(): HTMLElement | undefined {
    const id = this.inputs.currentId();
    return id ? this.inputs.paneOf(id) : undefined;
  }

  private write(el: HTMLElement, transform: string, animate: boolean): void {
    el.classList.toggle(RETURN_CLASS, animate);
    el.style.transform = transform;
    this.touched.add(el);
  }

  private reset(el: HTMLElement): void {
    el.classList.remove(RETURN_CLASS);
    el.style.transform = "";
    el.style.visibility = "";
  }

  /** Clear the neighbour's styles and put its open state back. */
  private restore(reveal: Reveal): void {
    const el = this.inputs.paneOf(reveal.id);
    if (el) {
      this.reset(el);
      this.touched.delete(el);
    }
    if (!reveal.wasOpen) setAnswerPaneOpen(reveal.id, false);
  }
}
