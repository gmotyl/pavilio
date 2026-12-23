import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

const WIDGET = new URL("../widget.html", import.meta.url);
const NOW = new Date(2026, 0, 15, 14, 2).getTime();
const MIN = 60_000;

type Session = { name: string; state: string; since: number };
type Project = { name: string; sessions: Session[] };
type DomWindow = Window & typeof globalThis;
type JsdomModule = {
  JSDOM: new (html: string, options: object) => { window: DomWindow };
};

// jsdom ships no types; a non-literal specifier keeps tsc out.
const JSDOM_MODULE: string = "jsdom";
let JSDOM: JsdomModule["JSDOM"];
let html: string;

beforeAll(async () => {
  ({ JSDOM } = (await import(JSDOM_MODULE)) as JsdomModule);
  html = readFileSync(WIDGET, "utf8");
});

const session = (state: string, name = "alpha-1", minutes = 0): Session => ({
  name,
  state,
  since: NOW - minutes * MIN,
});
const project = (name: string, ...sessions: Session[]): Project => ({ name, sessions });
const feed = (projects: unknown, sentAt: unknown = NOW, v: unknown = 1) => ({ v, sentAt, projects });
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => project(`p${i}`, session("idle")));

/** The widget in the host's frame: a stub `phonebox`, a clock the test moves, and a chosen size. */
function open({ width = 720, height = 340 } = {}) {
  let now = NOW;
  let handler: (value: unknown) => void = () => {};
  const intervals: { fn: () => void; ms: number; next: number }[] = [];
  const errors: unknown[] = [];

  const { window } = new JSDOM(`<!doctype html><meta charset="utf-8">${html}`, {
    runScripts: "dangerously",
    beforeParse(w: DomWindow & { phonebox: unknown }) {
      w.phonebox = {
        on: (kind: string, fn: (value: unknown) => void) => {
          if (kind === "push") handler = fn;
        },
      };
      w.Date.now = () => now;
      w.setInterval = ((fn: () => void, ms: number) => intervals.push({ fn, ms, next: now + ms })) as never;
      Object.assign(w, { innerWidth: width, innerHeight: height });
      w.addEventListener("error", (e) => errors.push(e.error));
    },
  });
  const { document } = window;
  const all = (selector: string, root: ParentNode = document) =>
    [...root.querySelectorAll<HTMLElement>(selector)];
  const text = (selector: string) => all(selector).map((el) => el.textContent);

  return {
    window,
    document,
    errors,
    all,
    text,
    push: (data: unknown) => handler({ pavilio: { data, at: now, expiresAt: null } }),
    pushRaw: (value: unknown) => handler(value),
    /** Moves the clock and runs the timers that fall due, without any new feed. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = intervals.filter((t) => t.next <= end).sort((a, b) => a.next - b.next)[0];
        if (!due) break;
        now = due.next;
        due.next += due.ms;
        due.fn();
      }
      now = end;
    },
    resize(w: number, h: number) {
      Object.assign(window, { innerWidth: w, innerHeight: h });
      window.dispatchEvent(new window.Event("resize"));
    },
    dots: (tile: HTMLElement) => all(".dot", tile).map((dot) => dot.className.replace("dot ", "")),
    message: () => {
      const el = document.querySelector<HTMLElement>("#message")!;
      return el.hidden ? null : el.textContent;
    },
    offline: () => {
      const el = document.querySelector<HTMLElement>("#offline")!;
      return el.hidden ? null : el.textContent;
    },
    grid: () => document.querySelector<HTMLElement>("#tiles")!,
  };
}

/** Whether nothing hides the element, or anything it sits in. */
function displayed(window: DomWindow, el: HTMLElement) {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

/** Every style rule with the media query it sits in. */
function rules(window: DomWindow) {
  const found: { media: string; selector: string; css: string }[] = [];
  const walk = (list: CSSRuleList, media: string) => {
    for (const rule of list as unknown as (CSSStyleRule & CSSMediaRule)[]) {
      if (rule.selectorText) found.push({ media, selector: rule.selectorText, css: rule.style.cssText });
      else if (rule.media) walk(rule.cssRules, rule.media.mediaText);
    }
  };
  for (const sheet of window.document.styleSheets) walk(sheet.cssRules, "");
  return found;
}

describe("PhoneBox tiles widget", () => {
  it("one tile per project with a dot per session", () => {
    const w = open();
    w.push(
      feed([
        project("alpha", session("busy"), session("idle"), session("idle")),
        project("empty"),
        project("beta", session("idle")),
      ]),
    );

    expect(w.text(".tile .name")).toEqual(["alpha", "beta"]);
    expect(w.all(".tile").map((tile) => w.dots(tile).length)).toEqual([3, 1]);
    for (const tile of w.all(".tile")) {
      expect(w.all(".state", tile)).toHaveLength(1);
      expect(tile.lastElementChild!.className).toBe("state");
    }
    expect(w.message()).toBeNull();
  });

  it("dots distinguish attention, busy and idle", () => {
    const w = open();
    w.push(feed([project("alpha", session("attention"), session("busy"), session("idle"))]));

    const [attention, busy, idle] = w.all(".dot").map((dot) => w.window.getComputedStyle(dot));
    expect(w.dots(w.all(".tile")[0])).toEqual(["attention", "busy", "idle"]);
    expect(attention.backgroundColor).toBe("rgb(74, 222, 128)");
    expect(busy.backgroundColor).toBe("rgb(248, 113, 113)");
    expect(idle.backgroundColor).toMatch(/^(|transparent|rgba\(0, 0, 0, 0\))$/);
    expect(idle.borderTopStyle).toBe("solid");
    expect(busy.borderTopStyle).not.toBe("solid");

    const animated = rules(w.window).filter((rule) => rule.css.includes("animation"));
    expect(animated).toEqual([
      { media: "", selector: ".dot.attention::after", css: expect.stringMatching(/pulse.*infinite/) },
      {
        media: "(prefers-reduced-motion: reduce)",
        selector: ".dot.attention::after",
        css: expect.stringContaining("none"),
      },
    ]);

    // Anything else would repaint on every frame of a phone that is always on.
    const pulse = [...w.document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules] as CSSKeyframesRule[])
      .find((rule) => rule.name === "pulse")!;
    const moved = ([...pulse.cssRules] as CSSKeyframeRule[]).flatMap((frame) => [...frame.style]);
    expect([...new Set(moved)].sort()).toEqual(["opacity", "transform"]);
  });

  it("a waiting tile names the longest-waiting session and counts the rest", () => {
    const w = open();
    w.push(
      feed([
        project("alpha", session("attention", "short", 1), session("attention", "long", 4), session("busy", "older", 9)),
        project("beta", session("attention", "single", 0)),
        project("gamma", session("busy")),
      ]),
    );

    expect(w.text(".state")).toEqual(["long · 4 min +1", "single · <1 min", "1 working"]);
    const [waiting, , calm] = w.all(".tile").map((tile) => w.window.getComputedStyle(tile));
    expect(waiting.borderTopColor).toBe("rgb(74, 222, 128)");
    expect(calm.borderTopColor).not.toBe(waiting.borderTopColor);
    expect(calm.backgroundColor).not.toBe(waiting.backgroundColor);
  });

  it("counts waiting sessions whose start is unknown", () => {
    const w = open();
    const unknown = (name: string) => ({ name, state: "attention" }) as Session;
    w.push(
      feed([
        project("alpha", unknown("one"), unknown("two"), unknown("three")),
        project("beta", unknown("one"), session("attention", "timed", 4)),
      ]),
    );
    expect(w.text(".state")).toEqual(["one +2", "timed · 4 min +1"]);
    expect(w.errors).toEqual([]);
  });

  it("portrait shows the name, the time and the count of a waiting tile", () => {
    const w = open({ width: 300, height: 548 });
    w.push(feed([project("alpha", session("attention", "one", 4), session("attention", "two", 1))]));
    expect(w.grid().className).toBe("narrow");
    for (const [selector, text] of [[".name", "alpha"], [".who", "one"], [".time", "4 min +1"]]) {
      const [el] = w.all(selector);
      expect(el.textContent).toBe(text);
      expect(displayed(w.window, el), selector).toBe(true);
    }
  });

  it("waiting times advance every 15 s without a new feed", () => {
    const w = open();
    w.push(feed([project("alpha", { ...session("attention", "one"), since: NOW - 50_000 })]));
    expect(w.text(".state")).toEqual(["one · <1 min"]);
    w.advance(15_000);
    expect(w.text(".state")).toEqual(["one · 1 min"]);
  });

  it("long waits read in hours and days", () => {
    const w = open();
    w.push(
      feed([59, 60, 47 * 60 + 59, 48 * 60].map((min) => project(`p${min}`, session("attention", "one", min)))),
    );
    expect(w.text(".state")).toEqual(["one · 59 min", "one · 1 h", "one · 47 h", "one · 2 d"]);
  });

  it("a tile without attention counts working sessions or reads idle", () => {
    const w = open();
    w.push(
      feed([
        project("alpha", session("busy"), session("busy"), session("idle")),
        project("beta", session("idle"), session("idle")),
      ]),
    );
    expect(w.text(".state")).toEqual(["2 working", "idle"]);
    expect(w.dots(w.all(".tile")[0])).toEqual(["busy", "busy", "idle"]);
    expect(w.all(".tile.waiting")).toEqual([]);
  });

  it("tiles keep the feed's order when states change", () => {
    const w = open();
    const names = ["gamma", "alpha", "beta"];
    for (const waiting of [null, "beta", "alpha"]) {
      w.push(feed(names.map((name) => project(name, session(name === waiting ? "attention" : "idle")))));
      expect(w.text(".tile .name")).toEqual(names);
      expect(w.text(".tile.waiting .name")).toEqual(waiting ? [waiting] : []);
    }
  });

  it("column count follows width and project count", () => {
    const layout = (w: ReturnType<typeof open>) => [
      w.grid().style.gridTemplateColumns.match(/repeat\((\d+)/)?.[1],
      w.grid().style.gridTemplateRows.match(/repeat\((\d+)/)?.[1],
    ];
    const scale = (w: ReturnType<typeof open>) => Number(w.grid().style.getPropertyValue("--k"));

    const w = open({ width: 720, height: 340 });
    w.push(feed(many(5)));
    expect(layout(w)).toEqual(["3", "2"]);
    const landscapeScale = scale(w);
    w.push(feed(many(15)));
    expect(layout(w)).toEqual(["3", "5"]);
    expect(scale(w)).toBeLessThan(landscapeScale);

    w.resize(300, 548);
    expect(layout(w)).toEqual(["2", "8"]);
    w.push(feed(many(5)));
    expect(layout(w)).toEqual(["2", "3"]);
  });

  // Heights: 340 or 548, less 20 of padding, less 32 for the offline bar, split over the rows.
  it.each([
    { size: [720, 340], count: 9, offline: false, k: "0.877", low: false, dot: "17.5px" },
    { size: [720, 340], count: 9, offline: true, k: "1.000", low: true, dot: "20px" },
    { size: [720, 340], count: 15, offline: false, k: "0.925", low: true, dot: "18.5px" },
    { size: [720, 340], count: 15, offline: true, k: "0.825", low: true, dot: "16.5px" },
    { size: [300, 548], count: 9, offline: false, k: "0.892", low: false, dot: "17.8px" },
    { size: [300, 548], count: 9, offline: true, k: "0.835", low: false, dot: "16.7px" },
    { size: [300, 548], count: 15, offline: false, k: "0.723", low: true, dot: "14.4px" },
    { size: [300, 548], count: 15, offline: true, k: "0.676", low: true, dot: "13.5px" },
  ])("fits $count tiles in $size, offline $offline", ({ size: [width, height], count, offline, k, low, dot }) => {
    const w = open({ width, height });
    w.push(feed(many(count), offline ? NOW - 10 * MIN : NOW));
    expect(w.offline() !== null).toBe(offline);
    expect(w.grid().style.getPropertyValue("--k")).toBe(k);
    expect(w.grid().classList.contains("low")).toBe(low);
    expect(w.window.getComputedStyle(w.all(".tile")[0]).display).toBe(low ? "grid" : "flex");
    for (const dots of w.all(".dots")) expect(dots.style.getPropertyValue("--dot")).toBe(dot);
  });

  it("dots shrink when a project has too many for one line", () => {
    const w = open({ width: 300, height: 548 });
    w.push(feed([project("alpha", session("idle")), project("beta", ...Array.from({ length: 9 }, () => session("idle")))]));
    // 135 px of tile, less 30 of padding and border, over nine dots with eight gaps of 0.45 dot.
    expect(w.all(".dots").map((dots) => dots.style.getPropertyValue("--dot"))).toEqual(["20px", "8.3px"]);
  });

  it("shows and clears the offline bar", () => {
    const w = open();
    w.push(feed([project("alpha", session("idle"))]));
    w.advance(150_000);
    expect(w.offline()).toBeNull();
    w.advance(15_000);
    expect(w.offline()).toBe("Panel offline since 14:02");
    expect(w.text(".tile .name")).toEqual(["alpha"]);
    const widget = w.document.querySelector<HTMLElement>("#widget")!;
    expect(widget.lastElementChild!.id).toBe("offline");
    expect(w.window.getComputedStyle(widget).flexDirection).toBe("column");

    w.push(feed([project("alpha", session("idle"))], NOW + 165_000));
    expect(w.offline()).toBeNull();
  });

  it("labels a feed that is already old when the widget opens", () => {
    const w = open();
    w.push(feed([], NOW - 62 * MIN));
    expect(w.offline()).toBe("Panel offline since 13:00");
    expect(w.message()).toBe("No sessions");
  });

  it("has a message for no feed, no sessions and an unknown version", () => {
    const w = open();
    expect(w.message()).toBe("Waiting for the panel");
    w.pushRaw({ other: { data: 21.5 } });
    expect(w.message()).toBe("Waiting for the panel");

    w.push(feed([]));
    expect(w.message()).toBe("No sessions");

    w.push(feed(many(2)));
    expect(w.message()).toBeNull();
    w.push(feed(many(2), NOW, 2));
    expect(w.message()).toBe("Copy the widget code again");
    expect(w.all(".tile")).toEqual([]);

    w.push(feed(many(2)));
    expect(w.all(".tile")).toHaveLength(2);
    w.pushRaw({ other: { data: 21.5 } });
    expect(w.message()).toBe("Waiting for the panel");
    expect(w.all(".tile")).toEqual([]);
  });

  it("survives a malformed feed", () => {
    const w = open();
    w.push(feed([project("alpha", session("idle"))]));
    for (const bad of [null, "text", 7, [], feed(null), feed("x"), feed([], "soon"), feed([], -1e300)]) {
      expect(() => w.push(bad)).not.toThrow();
      expect(w.text(".tile .name")).toEqual(["alpha"]);
      expect(w.offline()).toBeNull();
    }
    for (const value of [null, undefined, "text"]) expect(() => w.pushRaw(value)).not.toThrow();

    w.push(
      feed([
        null,
        { name: "no-sessions" },
        { name: 5, sessions: [session("idle")] },
        { name: "beta", sessions: [null, { state: "attention" }, session("unheard-of", "x")] },
      ]),
    );
    expect(w.text(".tile .name")).toEqual(["beta"]);
    expect(w.text(".state")).toEqual(["Unnamed session"]);
    expect(w.dots(w.all(".tile")[0])).toEqual(["attention", "idle"]);
    w.advance(15_000);
    expect(w.errors).toEqual([]);
  });

  it("keeps the tiles in place when another key is pushed", () => {
    const w = open();
    const data = feed([project("alpha", session("attention"))]);
    w.push(data);
    const tile = w.all(".tile")[0];
    w.pushRaw({ other: { data: 1 }, pavilio: { data: structuredClone(data) } });
    expect(w.all(".tile")[0]).toBe(tile);
  });

  it("renders names as text and loads nothing external", () => {
    const w = open();
    const markup = '<img src=x onerror="document.title=1"><b>hi</b>';
    w.push(feed([project(markup, session("attention", markup, 4))]));
    expect(w.text(".tile .name")).toEqual([markup]);
    expect(w.text(".state")).toEqual([`${markup} · 4 min`]);
    expect(w.all("img, b")).toEqual([]);

    expect(html).not.toMatch(/https?:|\/\/[a-z]|url\(|@import|\bsrc\s*=|\bhref\s*=|<link|fetch\(/i);
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});
