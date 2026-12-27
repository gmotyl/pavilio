import { resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

/**
 * The raw-fetch rule: the address of a migrated route family (e.g. `/api/git`) at the start of a
 * string or template literal in client production code fails lint, whatever it is passed to, and
 * the message names the family client to use instead. The family clients themselves
 * (`src/lib/api/`) and tests may still write the address.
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

  it("flags a migrated address kept in a constant", async () => {
    for (const code of [
      `const URL = "/api/git/status";\nexport const r = () => fetch(URL);\n`,
      "export const url = (p: string) => `/api/git/file?path=${p}`;\n",
    ]) {
      const messages = await lint(code, PROD);
      expect(messages, code).toHaveLength(1);
      expect(messages[0].line).toBe(1);
      expect(messages[0].message).toContain("gitApi");
    }
  });

  it("flags a migrated address passed to something other than fetch", async () => {
    for (const call of ['apiGet("/api/projects")', 'fetchFn("/api/projects/acme")', "apiGet(`/api/projects/${1}`)"]) {
      const messages = await lint(`export const r = ${call};\n`, PROD);
      expect(messages, call).toHaveLength(1);
      expect(messages[0].message).toContain("projectsApi");
    }
  });

  it("ignores the address inside a log message", async () => {
    for (const text of ['"[git] GET /api/git/status failed"', "`[git] GET /api/git/${1} failed`", "`${1}/api/git/status`"]) {
      expect(await lint(`console.warn(${text});\n`, PROD), text).toEqual([]);
    }
    // A look-alike family is not the address either, wherever it is written.
    expect(await lint(`export const URL = "/api/gitx/status";\n`, PROD)).toEqual([]);
  });

  it("lint names terminalApi for a terminal address", async () => {
    for (const code of [
      `const URL = "/api/terminal/os-users";\nexport const r = () => fetch(URL);\n`,
      `export const r = apiGet("/api/terminal/restorable");\n`,
      "export const r = (id: string) => fetch(`/api/terminal/sessions/${id}`, { method: \"DELETE\" });\n",
    ]) {
      const messages = await lint(code, PROD);
      expect(messages, code).toHaveLength(1);
      expect(messages[0].message).toContain("terminalApi");
    }
  });

  it("lint names agentSettingsApi for an agent-settings address", async () => {
    for (const code of [
      `const URL = "/api/agent-settings";\nexport const r = () => fetch(URL);\n`,
      `export const r = apiGet("/api/agent-settings/actions");\n`,
      "export const r = (p: string) => fetch(`/api/agent-settings/read?path=${p}`);\n",
    ]) {
      const messages = await lint(code, PROD);
      expect(messages, code).toHaveLength(1);
      expect(messages[0].message).toContain("agentSettingsApi");
    }
  });

  it("flags a migrated address in the answer-pane machine, whose scope lists its own selectors", async () => {
    const messages = await lint(`export const URL = "/api/git/status";\n`, "src/features/terminal/answerPaneMachine.ts");
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain("gitApi");
  });
});
