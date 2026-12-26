import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { ESLint } from "eslint";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The style gate: client production code may not import a stylesheet (only `main.tsx` brings in
 * `index.css`) and may not pass `style` an object of literals only — static look is Tailwind
 * utilities. A style object with any runtime value is allowed.
 */
const PANEL = resolve(__dirname, "../..");
const eslint = new ESLint({ cwd: PANEL });

async function lint(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: resolve(PANEL, file), warnIgnored: false });
  return result?.messages ?? [];
}

const PROD = "src/features/example/Thing.tsx";
const CSS_MSG = "Style with Tailwind utilities; index.css is imported once by main.tsx.";
const STYLE_MSG = "Static style belongs in Tailwind utilities.";

const component = (style: string) => `export const T = (w: number) => <div style={${style}} />;\n`;

describe("eslint style gate", () => {
  it("flags a css import in a component", async () => {
    const messages = await lint(`import "./x";\nimport "./Thing.css";\n`, PROD);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ ruleId: "no-restricted-syntax", line: 2, message: CSS_MSG });
  });

  it("flags a css import with a query suffix", async () => {
    for (const source of ["./Thing.css?inline", "./Thing.css?url", "./Thing.css?raw"]) {
      const messages = await lint(`import s from "${source}";\nexport { s };\n`, PROD);
      expect(messages, source).toHaveLength(1);
      expect(messages[0]).toMatchObject({ ruleId: "no-restricted-syntax", line: 1, message: CSS_MSG });
    }
    // A module whose name only contains ".css" is not a stylesheet.
    expect(await lint(`import "./x.cssish";\n`, PROD)).toEqual([]);
  });

  it("allows the index.css import in main.tsx", async () => {
    expect(await lint(`import "./index.css";\n`, "src/main.tsx")).toEqual([]);
    // main.tsx keeps the other rules.
    const fetched = await lint(`export const r = fetch("/api/git/status");\n`, "src/main.tsx");
    expect(fetched).toHaveLength(1);
  });

  it("flags a style object of literals", async () => {
    for (const style of [
      '{ color: "#fff", padding: 4, top: -2 }',
      "{ margin: `0 auto` }",
      '{ "--tile-w": "40px" }',
    ]) {
      const messages = await lint(component(style), PROD);
      expect(messages, style).toHaveLength(1);
      expect(messages[0]).toMatchObject({ ruleId: "no-restricted-syntax", message: STYLE_MSG });
    }
  });

  it("allows a style object with a runtime value", async () => {
    for (const style of [
      "{ width: w }",
      '{ color: "#fff", width: w * 2 }',
      "{ top: -w }",
      "{ width: w > 1 ? 1 : 2 }",
      "{ ...base }",
      "{ w }",
      "styles",
    ]) {
      expect(await lint(component(style), PROD), style).toEqual([]);
    }
  });

  it("allows a CSS variable fed from a template with an expression", async () => {
    expect(await lint(component('{ "--tile-w": `${w}px` }'), PROD)).toEqual([]);
  });

  it("keeps the raw-fetch rule alongside the style rules", async () => {
    const code = `import "./a.css";\nexport const r = fetch("/api/git/status");\n`;
    expect((await lint(code, PROD)).map((m) => m.line)).toEqual([1, 2]);
    // Family clients may fetch, but not import stylesheets.
    expect((await lint(code, "src/lib/api/git.ts")).map((m) => m.line)).toEqual([1]);
  });

  it("allows the shared test harness to import index.css", async () => {
    expect(await lint(`import "../index.css";\n`, "src/test/layout-setup.ts")).toEqual([]);
    expect(await lint(component('{ width: "40px" }'), "src/test/layoutHarness.tsx")).toEqual([]);
    // The harness keeps the raw-fetch rule.
    const fetched = await lint(`export const r = fetch("/api/git/status");\n`, "src/test/layout-setup.ts");
    expect(fetched).toHaveLength(1);
  });

  it("eslint: answer-pane machine rejects value imports and timer/clock/DOM globals", async () => {
    const MACHINE = "src/features/terminal/answerPaneMachine.ts";
    const offending = [
      'import { a } from "./a";',
      'import { type B } from "./b";',
      'import "./c";',
      'export { d } from "./d";',
      'export * from "./e";',
      'export const f = () => import("./f");',
      "export const g = setTimeout(() => {}, 1);",
      "export const h = setInterval(() => {}, 1);",
      "clearTimeout(1);",
      "clearInterval(1);",
      "export const i = Date.now();",
      "export const j = Math.random();",
      "export const k = performance.now();",
      "export const l = window.innerWidth;",
      "export const m = document.body;",
      // Reaching a global through the global object, or Math.random through an alias.
      "globalThis.setTimeout(() => {}, 1);",
      "self.setTimeout(() => {}, 1);",
      "export const n = globalThis.performance.now();",
      'export const o = Math["random"]();',
      "export const { random } = Math;",
      "queueMicrotask(() => {});",
      "requestAnimationFrame(() => {});",
      "cancelAnimationFrame(1);",
      // CommonJS loads a module as surely as an import does.
      'export const p = require("./p");',
      // Math bound or handed on whole: any alias reaches Math.random unseen.
      "export const q = Math;",
      "let r; r = Math;",
      "export const s = Object.values(Math);",
      "export const t = { Math };",
      // Ambient browser state, read without a timer or the DOM tree.
      "export const u = navigator.language;",
      "export const v = location.href;",
      "history.back();",
      'export const w = localStorage.getItem("w");',
      'export const x = sessionStorage.getItem("x");',
      'export const y = fetch("/y");',
      "export const z = crypto.randomUUID();",
      'export const aa = indexedDB.open("aa");',
      "export const ab = new XMLHttpRequest();",
      'export const ac = new WebSocket("ws://ac");',
      'export const ad = matchMedia("(min-width: 1px)");',
      "export const ae = getComputedStyle;",
    ];
    const messages = await lint(`${offending.join("\n")}\n`, MACHINE);
    expect(messages.map((m) => m.line)).toEqual(offending.map((_, index) => index + 1));
    expect(messages.map((m) => m.ruleId)).toEqual([
      ...Array(6).fill("no-restricted-syntax"),
      ...Array(5).fill("no-restricted-globals"),
      "no-restricted-syntax",
      ...Array(3).fill("no-restricted-globals"),
      ...Array(3).fill("no-restricted-globals"),
      ...Array(2).fill("no-restricted-syntax"),
      ...Array(3).fill("no-restricted-globals"),
      ...Array(5).fill("no-restricted-syntax"),
      ...Array(12).fill("no-restricted-globals"),
    ]);

    const allowed = [
      'import type { A } from "./a";',
      'export type { B } from "./b";',
      // A local binding named like a global is not the global.
      "export function spellOf(window: string): string { return window; }",
      "export const parts = { window: 1 };",
      "export const read = parts.window;",
      // Math read through a named member is allowed; only the whole object is barred.
      "export const top = Math.max(1, 2);",
      "export const key = { Math: 1 };",
      "export const prop = key.Math;",
      "export function locate(location: string): string { return location; }",
    ];
    expect(await lint(`${allowed.join("\n")}\n`, MACHINE)).toEqual([]);
    // The block covers the machine alone: the store keeps its timers.
    expect(await lint("export const t = setTimeout(() => {}, 1);\n", "src/features/terminal/answerWaiting.ts")).toEqual(
      [],
    );
  });

  describe("speech-host machine", () => {
    // The regions of later parts are listed before they exist: covered from the day they appear.
    const SPEECH_MACHINE = [
      "speechHostMachine",
      "speechHostRun",
      "speechHostSynthesis",
      "speechHostAutoplay",
      "autoplayQueue",
      "utteranceQueue",
    ];
    const PURITY_MSG =
      "The speech-host machine is pure: value imports only from its own files, everything else by `import type`.";

    it("the speech-host machine may import values only from its own files", async () => {
      const offending = [
        'import { a } from "./voices";',
        // Type-only means the whole declaration, as in the answer-pane machine.
        'import { type B } from "./types";',
        'import "./c";',
        'export { d } from "./d";',
        'export * from "./e";',
        'import { useRef } from "react";',
        // The hook and the store sit outside the list, however close their names are.
        'import { f } from "./useSpeechHost";',
        'import { g } from "./speechHostStore";',
        'import { h } from "./speechHostTypes";',
        'import { i } from "./speechHostRunner";',
        // Same name, other place: an alias, a package, another folder, a loader query.
        'import { j } from "@/features/speech/speechHostRun";',
        'import { k } from "speechHostRun";',
        'import { l } from "../terminal/utteranceQueue";',
        'import m from "./speechHostRun?raw";',
        // Loading at run time is barred whatever the target.
        'export const n = () => import("./speechHostRun");',
        "export const o = (name: string) => import(name);",
        'export const p = require("./speechHostRun");',
        'import q = require("./speechHostRun");',
      ];
      const allowed = [
        ...SPEECH_MACHINE.flatMap((name) => [
          `import { a } from "./${name}";`,
          `export { b } from "./${name}";`,
          `export * from "./${name}";`,
        ]),
        'import type { C } from "./types";',
        'import type { D } from "react";',
        'export type { E } from "./speechHostTypes";',
        "export const f = 1;",
      ];
      for (const name of SPEECH_MACHINE) {
        const file = `src/features/speech/${name}.ts`;
        const messages = await lint(`${offending.join("\n")}\n`, file);
        expect(messages.map((m) => m.line), name).toEqual(offending.map((_, index) => index + 1));
        expect(new Set(messages.map((m) => `${m.ruleId}: ${m.message}`)), name).toEqual(
          new Set([`no-restricted-syntax: ${PURITY_MSG}`]),
        );
        expect(await lint(`${allowed.join("\n")}\n`, file), name).toEqual([]);
        // The block replaces the general one, so it carries that one's restrictions too.
        const general = `import type S from "./x.css";\nexport const r = fetch("/api/git/status");\n`;
        const kept = await lint(general, file);
        expect(kept.filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.line), name).toEqual([1, 2]);
      }
      // The block covers the machine alone.
      expect(await lint('import { a } from "./voices";\n', "src/features/speech/speechHostStore.ts")).toEqual([]);
    });

    it("the speech-host machine may not reach timers, the clock or the browser", async () => {
      const globals = [
        "setTimeout(() => {}, 1);",
        "setInterval(() => {}, 1);",
        "clearTimeout(1);",
        "clearInterval(1);",
        "queueMicrotask(() => {});",
        "requestAnimationFrame(() => {});",
        "cancelAnimationFrame(1);",
        "export const a = Date.now();",
        "export const b = performance.now();",
        "export const c = window.innerWidth;",
        "export const d = document.body;",
        "globalThis.setTimeout(() => {}, 1);",
        "self.setTimeout(() => {}, 1);",
        "export const e = navigator.language;",
        "export const f = location.href;",
        "history.back();",
        'export const g = localStorage.getItem("g");',
        'export const h = sessionStorage.getItem("h");',
        'export const i = fetch("/i");',
        "export const j = crypto.randomUUID();",
        'export const k = indexedDB.open("k");',
        "export const l = new XMLHttpRequest();",
        'export const m = new WebSocket("ws://m");',
        'export const n = matchMedia("(min-width: 1px)");',
        "export const o = getComputedStyle;",
      ];
      const random = [
        "export const p = Math.random();",
        'export const q = Math["random"]();',
        "export const { random } = Math;",
        "export const r = Math;",
      ];
      const code = `${[...globals, ...random].join("\n")}\n`;
      for (const name of SPEECH_MACHINE) {
        const file = `src/features/speech/${name}.ts`;
        const messages = await lint(code, file);
        expect(messages.map((m) => m.line), name).toEqual([...globals, ...random].map((_, index) => index + 1));
        expect(messages.map((m) => m.ruleId), name).toEqual([
          ...globals.map(() => "no-restricted-globals"),
          ...random.map(() => "no-restricted-syntax"),
        ]);
        expect(await lint("export const top = Math.max(1, 2);\n", file), name).toEqual([]);
      }
      // The store runs the effects, so it keeps them.
      expect(
        await lint("export const t = setTimeout(() => {}, 1);\n", "src/features/speech/speechHostStore.ts"),
      ).toEqual([]);
    });
  });

  it("caps the speech host at 500 lines, comments and blank lines counted", async () => {
    const HOST = "src/features/speech/useSpeechHost.ts";
    const lines = (count: number) => "// a comment\n\n".repeat(count / 2);
    expect(await lint(lines(500), HOST)).toEqual([]);
    const over = await lint(`${lines(500)}export {};\n`, HOST);
    expect(over.map((m) => m.ruleId)).toEqual(["max-lines"]);
    // The cap is this file's alone, and does not replace the general restrictions.
    expect(await lint(lines(600), "src/features/speech/useSpeechPlayer.ts")).toEqual([]);
    const fetched = await lint(`export const r = fetch("/api/git/status");\n`, HOST);
    expect(fetched.map((m) => m.ruleId)).toEqual(["no-restricted-syntax"]);
  });

  describe("suppressions", () => {
    const dir = mkdtempSync(join(tmpdir(), "style-gate-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const run = promisify(execFile);

    it("reports an unused suppression as a lint failure", async () => {
      // main.tsx has no hits, so an entry for it is what a fixed site leaves behind.
      const file = join(dir, "suppressions.json");
      writeFileSync(file, JSON.stringify({ "src/main.tsx": { "no-restricted-syntax": { count: 1 } } }));
      const bin = resolve(PANEL, "node_modules/.bin/eslint");
      const err = await run(bin, ["--suppressions-location", file, "src/main.tsx"], { cwd: PANEL }).then(
        () => null,
        (e: { code: number; stderr: string }) => e,
      );
      expect(err?.code).toBe(2);
      expect(err?.stderr).toContain("suppressions left that do not occur anymore");
    });
  });
});
