import { resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * The raw-fetch rule: a `fetch` to a migrated route family (`/api/git`, `/api/projects`) from
 * client production code fails lint and names the family client to use instead. The family
 * clients themselves (`src/lib/api/`) and tests may still call `fetch` directly.
 */
const PANEL = resolve(__dirname, "../..");
const eslint = new ESLint({ cwd: PANEL });

async function lint(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: resolve(PANEL, file), warnIgnored: false });
  return result?.messages ?? [];
}

const PROD = "src/features/example/Example.tsx";

describe("eslint raw-fetch rule", () => {
  it("flags a raw fetch to /api/git with a string literal", async () => {
    const messages = await lint(`export const r = fetch("/api/git/status");\n`, PROD);
    expect(messages).toHaveLength(1);
    expect(messages[0].ruleId).toBe("no-restricted-syntax");
    expect(messages[0].message).toContain("gitApi");
    expect(messages[0].message).toContain("src/lib/api/");
  });

  it("flags a raw fetch to /api/projects with a template literal", async () => {
    const code = "export const r = (p: string) => fetch(`/api/projects/${p}/wiki`);\n";
    const messages = await lint(code, PROD);
    expect(messages).toHaveLength(1);
    expect(messages[0].ruleId).toBe("no-restricted-syntax");
    expect(messages[0].message).toContain("projectsApi");
    // Bare family roots and query strings are the family too.
    for (const url of ['"/api/projects"', '"/api/git?repo=x"', "`/api/projects?x=${1}`"]) {
      expect(await lint(`export const r = fetch(${url});\n`, PROD)).toHaveLength(1);
    }
  });

  it("ignores unmigrated families and look-alike prefixes", async () => {
    for (const url of ['"/api/files/read"', '"/api/gitx"', '"/api/projectsx"', "`/api/gitx/${1}`", '"/apix/git"']) {
      expect(await lint(`export const r = fetch(${url});\n`, PROD), url).toEqual([]);
    }
  });

  it("ignores src/lib/api and test files", async () => {
    const code = `export const r = fetch("/api/git/status");\n`;
    for (const file of [
      "src/lib/api/git.ts",
      "src/features/example/__tests__/Example.test.tsx",
      "src/features/example/Example.test.ts",
    ]) {
      expect(await lint(code, file), file).toEqual([]);
    }
  });
});
