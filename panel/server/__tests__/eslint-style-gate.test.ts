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
