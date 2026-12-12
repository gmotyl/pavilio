import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule, type Node, type Rule } from "postcss";

// Foreign DOM (xterm, typography, highlight.js) can only be styled by class.
// Match is on the exact class name: `.hljs-keyword` is not under `.hljs` — write
// `.hljs .hljs-keyword` so the root list stays closed.
const FOREIGN_ROOTS = [".xterm", ".prose", ".hljs"] as const;

// Class selectors that predate the gate. One entry per comma-separated selector
// (whitespace collapsed) so a slice can drop selectors one by one. Shrink only.
const LEGACY: readonly string[] = [
  ".font-mono",
  'html[data-host-mode="remote"] .sidebar-left',
  ".sidebar",
  ".sidebar-collapsed",
  ".sidebar.sidebar-left",
  ".sidebar.sidebar-right",
  ".sidebar.sidebar-collapsed",
  ".sidebar.sidebar-left.sidebar-collapsed",
  ".sidebar.sidebar-right.sidebar-collapsed",
  ".sidebar-backdrop",
  ".sidebar-backdrop.visible",
  ".sidebar-toggle",
  ".sidebar-toggle:hover",
  ".layout-container:hover .sidebar-toggle",
  ".sidebar-toggle.visible",
  ".sidebar-hamburger",
  ".sidebar-hamburger:hover",
  ".sidebar-hamburger-slot",
  ".drawer-hamburger-gap",
  ".tab-row-hamburger-inset",
  ".focus-toggle-sidebar-inset",
  ".diff-line-add",
  ".diff-line-remove",
  ".diff-line-header",
  ".code-block",
  ".diff-line::before",
  ".story-line",
  ".story-line-added",
  ".story-line-removed",
  ".diff-line.story-line-hit",
  ".story-line-sign",
  ".code-block > button",
  ".code-block:hover > button",
  ".code-block:focus-within > button",
  ".inline-code-wrap",
  ".inline-code-copy",
  ".inline-code-wrap:hover > .inline-code-copy",
  ".inline-code-wrap:focus-within > .inline-code-copy",
  ".quote-block > blockquote",
  ".file-tree-active",
  ".terminal-led",
  '.terminal-led[data-state="busy"]',
  '.terminal-led[data-state="attention"]',
  '.terminal-led[data-state="attention"][data-pulse="0"]',
  ".terminal-led-lg",
  ".project-activity-slot",
  ".session-speaker",
  ".session-speaker > svg",
  ".session-speaker-lg",
  ".terminal-speak",
  ".terminal-speech-controls",
  '.terminal-speak[data-speech="speaking"]',
  '.terminal-speak[data-speech="stalled"]',
  '.terminal-speak[data-pulse="1"]',
  '.speech-bar-primary[data-pulse="1"]',
  '.speech-bar-primary[data-pulse="0"]',
  ".terminal-speech-controls:hover",
  ".speech-bar",
  '.speech-bar[data-answer-open="1"]',
  ".viewer-speech-bar",
  ".viewer-speech-bar > *",
  ".viewer-speech-bar .speech-bar-btn:hover:not([disabled])",
  ".page-speech-row-host",
  ".page-speech-row-host:not(:empty)",
  ".page-speech-row-host > .viewer-speech-bar",
  ".speech-bar-row",
  ".speech-bar-btn",
  ".speech-bar-btn:hover:not([disabled])",
  ".speech-bar-btn[disabled]",
  '.speech-bar-btn[data-speech-mode="off"] svg',
  '.speech-bar-btn[data-page-cache="off"] svg',
  '.speech-bar-btn[data-speech-mode="off"]:hover svg',
  '.speech-bar-btn[data-page-cache="off"]:hover svg',
  '.speech-bar-btn[data-speech-mode="armed"]',
  '.speech-bar-btn[data-page-cache="on"]',
  '.speech-bar-btn[data-speech-mode="autoplay"]',
  '.speech-bar-btn[data-open="1"]',
  '.speech-bar-primary[data-speech="ready"]',
  '.speech-bar-primary[data-speech="speaking"]',
  '.speech-bar-primary[data-speech="paused"]',
  '.speech-bar-primary[data-speech="heard"]',
  '.speech-bar-primary[data-speech="preparing"]',
  '.speech-bar-primary[data-speech="stalled"]',
  '.speech-bar-primary[data-pending="1"]',
  ".speech-bar-sep",
  ".speech-bar-scrub",
  '.speech-bar-scrub[data-empty="1"]',
  ".speech-bar-seg",
  '.speech-bar-seg[data-segment="played"]',
  '.speech-bar-seg[data-segment="ready"]',
  '.speech-bar-seg[data-segment="warming"]',
  '.speech-bar-seg[data-segment="cold"]',
  '.speech-bar-seg[data-segment="playing"]',
  ".speech-bar-seg[data-hint]",
  ".speech-bar-launchers",
  ".speech-bar-launch",
  ".speech-bar-launch:hover",
  ".speech-bar-btn.speech-bar-unit-step",
  ".speech-bar-btn.speech-bar-unit-step[disabled]",
  ".speech-bar-btn.speech-bar-unit-step:hover:not([disabled])",
  '.speech-bar-btn.speech-bar-unit-step[data-loading="true"]:not([disabled])',
  '.speech-bar-btn.speech-bar-unit-step[data-loading="true"]:hover:not([disabled])',
  ".speech-bar-eye-wrap",
  ".speech-bar-row > :last-child:not(.speech-bar-rate)",
  ".speech-bar-pill",
  ".speech-bar-btn.speech-bar-answer-step",
  '.speech-bar[data-silent="1"] .speech-bar-row > :not([data-speech-mode]):not(.speech-bar-launchers):not(.speech-bar-eye-wrap)',
  ".answer-pane",
  ".answer-pane-body",
  ".answer-pane-waiting",
  ".answer-pane-waiting-label",
  ".answer-pane-waiting-count",
  ".answer-pane-waiting-next",
  ".answer-pane-waiting-next:hover .answer-pane-halo",
  ".answer-pane-waiting-next:focus-visible .answer-pane-halo",
  ".answer-pane-halo",
  ".answer-pane-wave",
  ".answer-pane-wave-crest",
  ".answer-pane-wave-crest:nth-child(1)",
  ".answer-pane-wave-crest:nth-child(2)",
  ".answer-pane-wave-crest:nth-child(3)",
  ".answer-pane-wave-crest:nth-child(4)",
  ".answer-pane-wave-crest:nth-child(5)",
  ".answer-pane-composer",
  ".answer-pane-chip-row",
  ".answer-pane-composer-well",
  ".command-picker",
  ".command-picker-group",
  ".command-picker-list",
  ".command-picker-option",
  '.command-picker-option[aria-selected="true"]',
  ".command-picker-name",
  '.command-picker-option[aria-selected="true"] .command-picker-name',
  ".command-picker-desc",
  ".command-picker-status",
  ".command-picker-foot",
  ".answer-pane-composer-field",
  ".answer-pane-composer-field:focus",
  ".answer-pane-composer-field::placeholder",
  ".answer-pane-composer-chips",
  ".answer-pane-composer-chip",
  ".answer-pane-command-chip",
  ".answer-pane-command-chip b",
  ".answer-pane-command-chip:hover",
  '.answer-pane-command-chip[aria-expanded="true"]',
  ".answer-pane-shortcut-chip",
  ".answer-pane-shortcut-chip:hover:not(:disabled)",
  ".answer-pane-shortcut-chip:disabled",
  ".answer-pane-shortcut-label",
  ".answer-pane-composer-chips > :not(.command-picker)",
  ".answer-pane-composer-send",
  ".answer-pane-composer-send:hover",
  ".answer-pane-grip",
  ".answer-pane-grip-bar",
  ".answer-pane-drag",
  ".answer-pane-send-failed",
  '.answer-pane-send-failed[data-state="pending"]',
  ".answer-pane-retry-row",
  ".answer-pane-retry-enter",
  ".answer-pane-retry-enter:hover",
  ".answer-pane-hint",
  ".answer-pane-hint-new",
  ".answer-pane-text",
  ".answer-pane-copy-all",
  ".boot-legend",
  ".boot-legend-leads",
  ".boot-legend-leads path",
  ".boot-legend-leads circle",
  ".boot-legend-callout",
  '.boot-legend-callout[data-leader="transport"]',
  '.boot-legend-callout[data-leader="eye"]',
  ".boot-legend-callout b",
  '.boot-legend-callout[data-solo="1"]',
  ".run-banner",
  ".run-banner[data-collapsed]",
  ".run-banner-top",
  ".run-banner-title",
  ".run-banner-grow",
  ".run-banner[data-done]",
  ".run-banner[data-done] .run-banner-top",
  ".run-banner-done-icon",
  ".run-banner-chevron",
  ".run-banner-chevron:hover",
  ".run-banner-via",
  ".run-banner-via b",
  ".run-banner-via:hover",
  ".run-banner-none",
  ".run-banner-run",
  ".run-banner-run:hover:not(:disabled)",
  ".run-banner-run:disabled",
  ".run-banner-archive",
  ".run-banner-archive:hover:not(:disabled)",
  ".run-banner-archive:disabled",
  ".run-banner-prompt",
  ".run-banner-wrap",
  ".run-banner-blocked",
  ".run-banner[data-done] > .run-banner-blocked",
  ".run-banner[data-collapsed] > .run-banner-blocked",
  ".run-banner-blocked-link",
  ".run-banner-objective",
  ".run-banner-objective:focus-visible",
  ".objective-field",
  ".objective-field > .run-banner-objective",
  ".objective-field-overlay",
  ".objective-field-overlay mark",
  ".objective-field[data-editing] > .run-banner-objective",
  ".objective-field-preview",
  ".objective-field-copy",
  ".objective-field-copy:hover:not(:disabled)",
  ".objective-field-copy:disabled",
  ".objective-field-copied",
  ".objective-field-copied[data-on]",
  ".run-banner-foot",
  ".objective-override-reset",
  ".objective-override-reset:hover",
  ".run-banner-progress",
  ".run-banner-progress [data-segment]",
  '.run-banner-progress [data-segment="done"]',
  ".run-banner-progress:has(.run-banner-progress-fill)",
  ".run-banner-progress-fill",
  ".run-banner-note",
  ".run-banner-objective:disabled",
  ".terminal-slide-out",
  ".terminal-slide-out-next",
  ".terminal-slide-out-previous",
  ".answer-carousel-return",
  ".alert-card",
  ".alert-action",
  ".alert-action:focus-visible",
  ".alert-countdown",
  '.alert-card[data-paused="1"] .alert-countdown',
  '.alert-card[data-swipe="dragging"]',
  '.alert-card[data-swipe="settling"]',
  '.alert-card[data-swipe="leaving"]',
  ".answer-pane-waiting .answer-pane-wave *",
  ".answer-pane-waiting-next .answer-pane-wave *",
  ".boot-legend *",
  ".alert-card[data-swipe]",
  ".wikilink-missing",
  ".play-from-here-layer",
  ".play-from-here",
  ".play-from-here svg",
  ".play-from-here[data-shown]",
  ".play-from-here:focus-visible",
  ".play-from-here:hover",
  ".play-from-here[data-playing]",
  ".is-active",
];

type Violations = { unlisted: string[]; stale: string[] };

const normalise = (selector: string): string =>
  selector.split(/\s+/).join(" ").trim();

// Scans outside `[...]`, quotes and escapes; `(...)` is entered so `:is(.x)` counts.
const hasClass = (selector: string): boolean => {
  let bracket = 0;
  let quote = "";
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "\\") i++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "[") bracket++;
    else if (c === "]") bracket--;
    else if (c === "." && bracket === 0) return true;
  }
  return false;
};

const COMBINATORS = new Set([" ", "\t", "\n", ">", "+", "~"]);

const firstCompound = (selector: string): string => {
  let depth = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && COMBINATORS.has(c)) return selector.slice(0, i);
  }
  return selector;
};

// The compound must open with the root class, ending at the class name.
const startsAtForeignRoot = (
  selector: string,
  roots: readonly string[],
): boolean => {
  const compound = firstCompound(selector.trim());
  return roots.some((root) => {
    if (!compound.startsWith(root)) return false;
    const next = compound[root.length];
    return (
      next === undefined ||
      next === "." ||
      next === ":" ||
      next === "[" ||
      next === "#"
    );
  });
};

const isKeyframes = (name: string): boolean =>
  /^(-[a-z]+-)?keyframes$/.test(name);

const insideKeyframes = (rule: Rule): boolean => {
  for (let p: Node | undefined = rule.parent; p; p = p.parent) {
    if (p.type === "atrule" && isKeyframes((p as AtRule).name)) return true;
  }
  return false;
};

// Design allowlist. `@media`/`@container` are wrappers, not styles: the rules
// inside them are checked like any other.
const ALLOWED_AT_RULES = new Set([
  "import",
  "plugin",
  "theme",
  "font-face",
  "media",
  "container",
]);

// A class-free selector must open with a type selector, `*` or `:root`.
const startsAtElement = (selector: string): boolean =>
  /^([a-zA-Z][\w-]*|\*|:root(?![\w-]))/.test(selector);

function checkIndexCss(
  css: string,
  roots: readonly string[],
  legacy: readonly string[],
): Violations {
  const allowed = new Set(legacy.map(normalise));
  const matched = new Set<string>();
  const unlisted: string[] = [];
  const flag = (entry: string) => {
    if (!unlisted.includes(entry)) unlisted.push(entry);
  };
  const root = postcss.parse(css);
  root.walk((node) => {
    if (node.type === "atrule") {
      const at = node as AtRule;
      const parent = at.parent;
      const ok =
        ALLOWED_AT_RULES.has(at.name) ||
        isKeyframes(at.name) ||
        (at.name === "layer" && at.params.trim() === "base") ||
        (at.name === "apply" &&
          parent?.type === "rule" &&
          (parent as Rule).selectors.every((s) => allowed.has(normalise(s))));
      if (!ok) flag(normalise(`@${at.name} ${at.params}`));
      return;
    }
    if (node.type !== "rule") return;
    const rule = node as Rule;
    if (insideKeyframes(rule)) return;
    for (const raw of rule.selectors) {
      const selector = normalise(raw);
      // Nested rules would inherit a LEGACY parent unchecked; index.css has none.
      if (selector.includes("&")) flag(selector);
      else if (!hasClass(selector)) {
        if (!startsAtElement(selector)) flag(selector);
      } else if (startsAtForeignRoot(selector, roots)) continue;
      else if (allowed.has(selector)) matched.add(selector);
      else flag(selector);
    }
  });
  const stale = [...allowed].filter((entry) => !matched.has(entry));
  return { unlisted, stale };
}

const INDEX_CSS = readFileSync(join(__dirname, "..", "index.css"), "utf8");

describe("index.css style gate", () => {
  it("index.css has no class rule outside foreign roots and LEGACY", () => {
    expect(checkIndexCss(INDEX_CSS, FOREIGN_ROOTS, LEGACY).unlisted).toEqual(
      [],
    );
  });

  it("every LEGACY entry still matches a rule", () => {
    expect(checkIndexCss(INDEX_CSS, FOREIGN_ROOTS, LEGACY).stale).toEqual([]);
  });

  it.each([
    [".prose h1 { color: red; }"],
    [".prose > .code-block:first-child > pre { margin: 0; }"],
    [".xterm, .xterm .xterm-viewport { touch-action: none; }"],
    [".xterm .xterm-viewport::-webkit-scrollbar { display: none; }"],
    [".hljs .hljs-keyword { color: red; }"],
    ["@media (max-width: 767px) { .prose table { width: 100%; } }"],
    [":root { --x: 1; } body, *::before { margin: 0; }"],
    ['html[data-x="1"] nav[data-y] { color: red; }'],
    ['input[type="checkbox"] { accent-color: red; }'],
    ["@media (max-width: 767px) { .prose p { margin: 0; } }"],
    ["@layer base { body { margin: 0; } }"],
    ["@keyframes spin { from { opacity: 0; } to { opacity: 1; } }"],
    ["@-webkit-keyframes spin { from { opacity: 0; } }"],
    // Passes by design: it starts at a foreign root.
    [".prose .speech-row { display: flex; }"],
    ["@theme { --animate-spin: spin 1s; }"],
  ])("a foreign-root selector is allowed: %s", (css) => {
    expect(checkIndexCss(css, FOREIGN_ROOTS, [])).toEqual({
      unlisted: [],
      stale: [],
    });
  });

  it.each([
    [".speech-row { display: flex; }", ".speech-row"],
    [".prose h1, .speech-row { color: red; }", ".speech-row"],
    [
      "@container (max-width: 409px) { .speech-row button { width: 40px; } }",
      ".speech-row button",
    ],
    ["@layer base { .card { color: red; } }", ".card"],
    ["[data-x] { color: red; }", "[data-x]"],
    ["#id { color: red; }", "#id"],
    [":hover { color: red; }", ":hover"],
    ["::selection { color: red; }", "::selection"],
    ["body { & .x { color: red; } }", "& .x"],
    ["pre code.hljs { padding: 0; }", "pre code.hljs"],
    [".hljs-keyword { color: red; }", ".hljs-keyword"],
    [".prose-wide { width: 100%; }", ".prose-wide"],
    ["div :is(.row) { color: red; }", "div :is(.row)"],
  ])("a new component selector is rejected: %s", (css, selector) => {
    expect(checkIndexCss(css, FOREIGN_ROOTS, []).unlisted).toEqual([selector]);
  });

  it.each([
    ["@utility x { display: flex; }", ["@utility x"]],
    ["@layer components { .x { color: red; } }", ["@layer components", ".x"]],
    ["@layer base, components;", ["@layer base, components"]],
    ["@custom-variant dark (&:is(.dark *));", ["@custom-variant dark (&:is(.dark *))"]],
    ["@supports (display: grid) { body { color: red; } }", ["@supports (display: grid)"]],
    ["body { @apply flex; }", ["@apply flex"]],
    ["@unknown x { body { color: red; } }", ["@unknown x"]],
  ])("an at-rule outside the allowlist is rejected: %s", (css, expected) => {
    expect(checkIndexCss(css, FOREIGN_ROOTS, []).unlisted).toEqual(expected);
  });

  it("@apply is allowed only inside a LEGACY rule", () => {
    expect(
      checkIndexCss(".a { @apply flex; }", FOREIGN_ROOTS, [".a"]).unlisted,
    ).toEqual([]);
  });

  it("a nested selector under a LEGACY parent is rejected", () => {
    expect(
      checkIndexCss(".a { &:hover { color: red; } }", FOREIGN_ROOTS, [".a"])
        .unlisted,
    ).toEqual(["&:hover"]);
  });

  it("a LEGACY entry matches per selector and goes stale once removed", () => {
    const css = ".a, .b   .c { color: red; }";
    expect(checkIndexCss(css, FOREIGN_ROOTS, [".a", ".b .c"])).toEqual({
      unlisted: [],
      stale: [],
    });
    expect(checkIndexCss(css, FOREIGN_ROOTS, [".a", ".gone"])).toEqual({
      unlisted: [".b .c"],
      stale: [".gone"],
    });
  });
});
