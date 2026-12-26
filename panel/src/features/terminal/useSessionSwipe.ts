import { useCallback, useEffect, useRef, useState } from "react";
import { useIsMobile } from "../shell/useIsMobile";
import { useSidebarState } from "../shell/useSidebarState";
import { AnswerCarousel } from "./answerCarousel";
import { setAnswerPaneOpen } from "./answerPaneState";
import { dismissAttentionOnArrival } from "./attentionArrival";
import { sessionOrder, swipeOrder, swipeTarget } from "./swipeOrder";
import type { RegisterSwipeTarget, SwipeSlot } from "./swipeTargets";
import { reconnectOnActivate } from "./terminalInstances";
import { getActivityState } from "./useTerminalActivityChannel";
import type { SessionMeta } from "./useTerminalSessions";
import { useTerminalSwipe, type SwipeDirection } from "./useTerminalSwipe";

/** What a surface needs to switch sessions by swipe. */
export interface SessionSwipeInputs {
  /**
   * How the sessions are stepped through: by the priority `swipeOrder` (the
   * global view) or in plain session order (a project tab).
   */
  order: "priority" | "session";
  /** The surface's own sessions, in session order. */
  sessions: SessionMeta[];
  /** The sessions minimised on the surface. */
  minimisedIds: readonly string[];
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/** Close the on-screen keyboard: blur the composer (or any text field) that holds it. */
export function blurTextInput(): void {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur();
}

/** The mobile swipes are off on a desktop and while a side panel is open. */
export function useSwipesEnabled(): boolean {
  const isMobile = useIsMobile();
  const leftOpen = useSidebarState("leftSidebar").expanded;
  const rightOpen = useSidebarState("rightSidebar").expanded;
  return isMobile && !leftOpen && !rightOpen;
}

type Targets = Record<string, Partial<Record<Exclude<SwipeSlot, "pane">, HTMLElement>>>;

/**
 * The mobile session swipe of one terminals surface: collects the cells'
 * swipe targets, attaches `useTerminalSwipe` to the visible cell, freezes the
 * swipe order at gesture start and owns the commit.
 *
 * Commit, in order: blur the focused text field, reconnect the target if its
 * socket died, focus it on this surface, open its answer pane, and treat the
 * landing as an arrival (`dismissAttentionOnArrival`).
 *
 * A locked drag also drives the answer carousel (see `AnswerCarousel`), unless
 * the user prefers reduced motion: then nothing follows the finger and a
 * commit swaps directly.
 */
export function useSessionSwipe(opts: {
  swipe: SessionSwipeInputs | undefined;
  visibleId: string | null;
  /** The surface's own focus setter, which also stores the focus. */
  onFocusHere: (id: string) => void;
}): {
  /** Provide through `SwipeTargetsContext` so cells can report their elements. */
  register: RegisterSwipeTarget;
  /** The composer rows of the visible session's answer pane, while it is open. */
  composer: HTMLElement | null;
  /** Switch to the neighbour in `dir`; the answer carousel can call it too. */
  commit: (dir: SwipeDirection) => void;
} {
  const { swipe, visibleId } = opts;
  const swipesEnabled = useSwipesEnabled();

  // Latest inputs, read at gesture time so a re-render never reattaches listeners.
  const live = useRef(opts);
  live.current = opts;

  const [targets, setTargets] = useState<Targets>({});
  // Pane roots are only ever written to by the carousel, never listened on:
  // kept in a ref, so a pane opening does not re-render the surface.
  const panes = useRef(new Map<string, HTMLElement>());
  // Frozen at touchstart so the neighbour cannot change under the finger.
  const frozenOrder = useRef<string[] | null>(null);
  const [carousel] = useState(
    () =>
      new AnswerCarousel({
        paneOf: (id) => panes.current.get(id),
        currentId: () => live.current.visibleId,
        neighbour: (dir) => {
          const order = frozenOrder.current;
          return order ? swipeTarget(order, live.current.visibleId, dir) : null;
        },
      }),
  );
  const register = useCallback<RegisterSwipeTarget>((sessionId, slot, el) => {
    if (slot === "pane") {
      if (!el) {
        panes.current.delete(sessionId);
        return;
      }
      panes.current.set(sessionId, el);
      carousel.paneMounted(sessionId);
      return;
    }
    setTargets((prev) => {
      if ((prev[sessionId]?.[slot] ?? null) === el) return prev;
      const entry = { ...prev[sessionId] };
      if (el) entry[slot] = el;
      else delete entry[slot];
      return { ...prev, [sessionId]: entry };
    });
  }, [carousel]);

  const computeOrder = (): string[] => {
    const { swipe: s, visibleId: from } = live.current;
    if (!s) return [];
    if (s.order === "session") return sessionOrder(s);
    return swipeOrder({
      sessions: s.sessions,
      activityOf: getActivityState,
      minimisedIds: s.minimisedIds,
      visibleId: from,
    });
  };

  /** The commit; returns the session switched to, or null when it did nothing. */
  const switchTo = (dir: SwipeDirection): string | null => {
    const order = frozenOrder.current ?? computeOrder();
    frozenOrder.current = null;
    const { swipe: s, visibleId: from, onFocusHere } = live.current;
    if (!s) return null;
    const target = swipeTarget(order, from, dir);
    // A one-session order steps back onto itself: nothing to switch to.
    if (!target || target === from) return null;
    // Closed elsewhere since the order was frozen.
    if (!s.sessions.some((x) => x.id === target)) return null;

    blurTextInput();
    // The swipe is the activation (ADR 0010).
    reconnectOnActivate(target);
    onFocusHere(target);
    setAnswerPaneOpen(target, true);
    dismissAttentionOnArrival(target);
    return target;
  };
  const commit = (dir: SwipeDirection) => {
    switchTo(dir);
  };

  const enabled = !!swipe && swipesEnabled;
  // The swipe detaching mid-drag (a side panel opening, leaving mobile), the
  // visible session changing, or the surface unmounting: put the panes back
  // at once. Runs before `useTerminalSwipe`'s own detach cancel (declared
  // first), which then finds nothing to animate; a mere target change (the
  // visible pane registering) is left to that cancel. After a commit this is
  // a no-op.
  useEffect(() => {
    return () => carousel.settle(null);
  }, [carousel, enabled, visibleId]);

  const visible = visibleId ? targets[visibleId] : undefined;
  useTerminalSwipe({
    // The answer pane body sits inside the terminal area; the hook dedupes.
    targets: [visible?.body ?? null, visible?.area ?? null],
    enabled,
    onStart: () => {
      // A drag still animating home lands before the new one starts.
      carousel.settle(null);
      frozenOrder.current = computeOrder();
    },
    onDrag: (dx, dir) => {
      if (prefersReducedMotion()) return;
      carousel.drag(dx, dir);
    },
    onCommit: (dir) => {
      const landed = switchTo(dir);
      carousel.settle(landed);
    },
    onCancel: () => {
      frozenOrder.current = null;
      carousel.cancel();
    },
  });

  return { register, composer: visible?.composer ?? null, commit };
}
