/** The space kept between a menu and the edge of its page. */
const EDGE = 8;

/** The horizontal bounds an absolutely placed child of `el` is cut off or scrolled at. */
function pageBounds(el: HTMLElement): { left: number; right: number } {
  let box = el.parentElement;
  while (box && !/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowX)) box = box.parentElement;
  const page = box ?? document.documentElement;
  // The client box, so a vertical scrollbar is not counted as room.
  const left = page.getBoundingClientRect().left + page.clientLeft;
  return { left, right: left + page.clientWidth };
}

/**
 * The viewport left for a `width` wide menu of `anchor` that would open at `left`: moved as far as
 * it needs to stay inside its page. A menu wider than the page keeps its left edge in, as what is
 * past that edge could not be scrolled to.
 */
export function clampToPage(anchor: HTMLElement, left: number, width: number): number {
  const page = pageBounds(anchor);
  return Math.max(Math.min(left, page.right - EDGE - width), page.left + EDGE);
}
