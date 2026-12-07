import { useCallback, useEffect, useRef, useState } from "react";
import { useIsMobile } from "../shell/useIsMobile";
import { useSidebarState } from "../shell/useSidebarState";
import { AnswerCarousel } from "./answerCarousel";
import { setAnswerPaneOpen } from "./answerPaneState";
import { dismissAttentionOnArrival } from "./attentionArrival";
import { swipeOrder, swipeTarget } from "./swipeOrder";
import type { RegisterSwipeTarget, SwipeSlot } from "./swipeTargets";
import { reconnectOnActivate } from "./terminalInstances";
import { ALL_SCOPE } from "./allScope";
import { getActivityState } from "./useTerminalActivityChannel";
import { writeTerminalFocus, type SessionMeta } from "./useTerminalSessions";
import { useTerminalSwipe, type SwipeDirection } from "./useTerminalSwipe";

/**
 * What a surface needs to switch sessions by swipe. The order is always the
 * GLOBAL one — every project's sessions, minus those minimised on /terminals —
 * even on a project tab, because a swipe always lands on /terminals.
 */
export interface SessionSwipeInputs {
  /** True on /terminals (the answer carousel); false on a project tab (slide, then navigate). */
  follow: boolean;
  /** The cross-project session list, in global order. */
  sessions: SessionMeta[];
  /** The sessions minimised on the global surface. */
  minimisedIds: readonly string[];
}

/** Matches the `.terminal-slide-out` transition in index.css. */
export const SLIDE_OUT_MS = 200;

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/** Close the on-screen keyboard: blur the composer (or any text field) that holds it. */
function blurTextInput(): void {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur();
}

type Targets = Record<string, Partial<Record<Exclude<SwipeSlot, "pane">, HTMLElement>>>;

/**
 * The mobile session swipe of one terminals surface: collects the cells'
 * swipe targets, attaches `useTerminalSwipe` to the visible cell, freezes the
 * swipe order at gesture start and owns the commit.
 *
 * Commit, in order: blur the focused text field, write the target as the
 * global surface's focus, navigate to /terminals (a project tab slides the
 * terminal area out first), open the target's answer pane, and treat the
 * landing as an arrival (`dismissAttentionOnArrival`).
 *
 * On /terminals (`follow`) a locked drag also drives the answer carousel (see
 * `AnswerCarousel`), unless the user prefers reduced motion: then nothing
 * follows the finger and a commit swaps directly.
 */
export function useSessionSwipe(opts: {
  swipe: SessionSwipeInputs | undefined;
  visibleId: string | null;
  /** The surface's own focus setter; used on /terminals, where the surface IS the global one. */
  onFocusHere: (id: string) => void;
  onNavTo: (path: string) => void;
}): {
  /** Provide through `SwipeTargetsContext` so cells can report their elements. */
  register: RegisterSwipeTarget;
  /** The direction the terminal area is sliding out toward, while it does. */
  slideDir: SwipeDirection | null;
  /** Switch to the neighbour in `dir`; the answer carousel can call it too. */
  commit: (dir: SwipeDirection) => void;
} {
  const { swipe, visibleId } = opts;
  const isMobile = useIsMobile();
  const leftOpen = useSidebarState("leftSidebar").expanded;
  const rightOpen = useSidebarState("rightSidebar").expanded;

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
    return swipeOrder({
      sessions: s.sessions,
      activityOf: getActivityState,
      minimisedIds: s.minimisedIds,
      visibleId: from,
    });
  };

  const [slideDir, setSlideDir] = useState<SwipeDirection | null>(null);
  const slideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (slideTimer.current) clearTimeout(slideTimer.current);
    },
    [],
  );

  const arrive = (id: string) => {
    setAnswerPaneOpen(id, true);
    dismissAttentionOnArrival(id);
  };

  /** The commit; returns the session switched to, or null when it did nothing. */
  const switchTo = (dir: SwipeDirection): string | null => {
    const order = frozenOrder.current ?? computeOrder();
    frozenOrder.current = null;
    const { swipe: s, visibleId: from, onFocusHere, onNavTo } = live.current;
    if (!s || slideTimer.current) return null;
    const target = swipeTarget(order, from, dir);
    // A one-session order steps back onto itself: nothing to switch to.
    if (!target || target === from) return null;
    // Closed elsewhere since the order was frozen.
    if (!s.sessions.some((x) => x.id === target)) return null;

    blurTextInput();
    // Written before any navigation, so /terminals mounts with the target shown.
    writeTerminalFocus(ALL_SCOPE, target);
    // The swipe is the activation (ADR 0010), in both modes: /terminals mounts
    // on the stored focus without running its focus handler, so a project
    // tab's target would otherwise land still disconnected.
    reconnectOnActivate(target);
    if (s.follow) {
      // Already on /terminals: this surface is the global one.
      onFocusHere(target);
      arrive(target);
      return target;
    }
    const land = () => {
      slideTimer.current = null;
      setSlideDir(null);
      onNavTo("/terminals");
      arrive(target);
    };
    if (prefersReducedMotion()) {
      land();
      return target;
    }
    setSlideDir(dir);
    slideTimer.current = setTimeout(land, SLIDE_OUT_MS);
    return target;
  };
  const commit = (dir: SwipeDirection) => {
    switchTo(dir);
  };

  const enabled = !!swipe && isMobile && !leftOpen && !rightOpen;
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
    follow: swipe?.follow ?? false,
    onStart: () => {
      // A drag still animating home lands before the new one starts.
      carousel.settle(null);
      frozenOrder.current = computeOrder();
    },
    onDrag: (dx, dir) => {
      if (!live.current.swipe?.follow || prefersReducedMotion()) return;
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

  return { register, slideDir, commit };
}
