import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { COMPUTED_SPECIFIER, specifiersOf } from "../../../../test-support/importSpecifiers";
import { EVENT_TYPES } from "../answerPaneMachine";

/**
 * The drift gate's guards for the answer-pane machine (the purity gate is the
 * ESLint block in `eslint.config.js`):
 *
 * - one entry: the machine is reached only through the waiting store, whose
 *   runtime export list is frozen. A new importer or a new export is a
 *   deliberate edit here;
 * - coverage: every event the machine handles has its own
 *   `describe("event: <type>")` in `answerPaneMachine.test.ts`, and every rule
 *   in a closed list has a test tagged with it.
 *
 * Each check names what it found missing or out of place.
 */
const TERMINAL = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(TERMINAL, "..", "..");
const MACHINE = join(TERMINAL, "answerPaneMachine.ts");
const STORE = join(TERMINAL, "answerWaiting.ts");
const MACHINE_TEST = join(TERMINAL, "__tests__", "answerPaneMachine.test.ts");

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : productionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [path];
  });
}

/** `file` relative to src/, with forward slashes. */
const rel = (file: string) => relative(SRC, file).split("\\").join("/");

/** Whether `specifier`, written in `file`, names the machine module. */
function namesMachine(file: string, specifier: string): boolean {
  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(file), specifier).replace(/\.tsx?$/, "");
  return target === MACHINE.replace(/\.ts$/, "");
}

/**
 * Files under src/ allowed a specifier computed at runtime, which the importer
 * check cannot resolve. Each entry says why it cannot reach the machine.
 */
const COMPUTED_ALLOWED = new Set([
  // Vitest's browser setup file, never bundled: `reset()` imports the literal
  // specifiers listed in the same file (preferences, session store, realtime
  // channel) to clear tab-scoped singletons between tests.
  "test-setup.ts",
]);

/** The runtime names `answerWaiting.ts` exports today. Frozen: PR2 replaces it with the `dispatch` list. */
const STORE_EXPORTS = Object.freeze([
  "__resetAnswerWaitingForTests",
  "beginWaiting",
  "forgetAnswerWaiting",
  "getAnswerWaiting",
  "holdAnswer",
  "isAnswerHeld",
  "noteAgentStarting",
  "noteNewestAnswer",
  "noteSpeaking",
  "noteTransport",
  "noteUtterance",
  "releaseAnswer",
  "showWave",
  "subscribeAnswerWaiting",
  "useAnswerHeld",
  "useAnswerWaiting",
  "watchSessionActivity",
]);

/**
 * The rule tags each needing at least one test. `[WAVE-STEP]` (back from the
 * wave lands on the newest answer) joins in PR2, with the wave step moving
 * into the machine; until then it has nothing to tag.
 */
const RULE_TAGS = ["[ADR-0016]", "[ADR-0018]", "[HOLD]", "[NO-TIMER]"] as const;

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

/** The first-argument names of every `describe(...)` call in `source`. */
function describeNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (!ts.isIdentifier(node.expression) || node.expression.text !== "describe") return;
    const [first] = node.arguments;
    if (first && ts.isStringLiteralLike(first)) names.push(first.text);
  });
  return names;
}

const TEST_FUNCTIONS = new Set(["it", "test", "describe"]);
const MODIFIERS = new Set(["only", "skip", "todo", "concurrent", "sequential", "fails"]);

/** Whether `node` is `it`/`test`/`describe`, bare or behind modifiers (`it.only`, `describe.skip`). */
function isTestFunction(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return TEST_FUNCTIONS.has(node.text);
  return ts.isPropertyAccessExpression(node) && MODIFIERS.has(node.name.text) && isTestFunction(node.expression);
}

/** The text a name argument starts with: a literal's text, or a template's static head. */
function nameText(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return undefined;
}

/** `node` without `as`/`satisfies`/parentheses around it. */
function unwrap(node: ts.Expression): ts.Expression {
  let inner = node;
  while (ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isParenthesizedExpression(inner)) {
    inner = inner.expression;
  }
  return inner;
}

/**
 * The array a `.each(table)` reads: an array literal, or the one bound to
 * `table` by the nearest enclosing block that declares it. That nearest
 * declaration decides even without an initializer (`let rows;`): an outer
 * table of the same name is shadowed, so there is no table to read.
 */
function tableOf(node: ts.Expression): ts.ArrayLiteralExpression | undefined {
  const table = unwrap(node);
  if (ts.isArrayLiteralExpression(table)) return table;
  if (!ts.isIdentifier(table)) return undefined;
  const name = table.text;
  for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
          return declaration.initializer && tableOf(declaration.initializer);
        }
      }
    }
  }
  return undefined;
}

/** The value at `path` inside an object/array literal, or undefined when it is not statically there. */
function literalAt(source: ts.Expression | undefined, path: readonly string[]): ts.Expression | undefined {
  let value = source && unwrap(source);
  for (const key of path) {
    if (value === undefined) return undefined;
    if (ts.isArrayLiteralExpression(value) && /^\d+$/.test(key)) {
      value = value.elements[Number(key)];
    } else if (ts.isObjectLiteralExpression(value)) {
      const property = value.properties.find(
        (p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) &&
          (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name) || ts.isNumericLiteral(p.name)) &&
          p.name.text === key,
      );
      value = property?.initializer;
    } else {
      return undefined;
    }
    value = value && unwrap(value);
  }
  return value;
}

/**
 * Vitest's `formatTitle` (4.x): `%#`/`%$` are the row index and read no cell;
 * every other `%` specifier reads the next cell — `%%` included, which prints
 * `%` yet still takes a cell; `$key` reads a property of an object first cell,
 * or `$<n>` the n-th cell of an array row.
 */
const SPECIFIER = /%[sdjifoOc%#$]/g;
/** The specifiers that print a string cell's text: `%s` as is, `%j`/`%o`/`%O` quoted. */
const RENDERS_TEXT = new Set(["%s", "%j", "%o", "%O"]);
const ATTRIBUTE = /\$([$\w.]+)/g;

/**
 * The labels one `.each` row contributes to `template`: the text of each
 * string cell the rendered name shows. A cell no specifier or `$key` reads,
 * or one a numeric specifier turns into a number, is not in the name.
 */
function renderedCells(template: string, row: ts.Expression): string[] {
  const unwrapped = unwrap(row);
  const cells = ts.isArrayLiteralExpression(unwrapped) ? [...unwrapped.elements] : [unwrapped];
  const objectFirst = cells[0] !== undefined && ts.isObjectLiteralExpression(unwrap(cells[0]));
  const shown: (ts.Expression | undefined)[] = [];
  let next = 0;
  let last = 0;
  const attributes = (text: string) => {
    for (const [, key] of text.matchAll(ATTRIBUTE)) {
      const byIndex = /^\d+$/.test(key) ? cells[Number(key)] : undefined;
      if (objectFirst) shown.push(literalAt(cells[0], key.replace(/\[(\d+)\]/g, ".$1").split(".")) ?? byIndex);
      else shown.push(byIndex);
    }
  };
  for (const match of template.matchAll(SPECIFIER)) {
    attributes(template.slice(last, match.index));
    last = match.index + match[0].length;
    if (match[0] === "%#" || match[0] === "%$") continue;
    const cell = cells[next++];
    if (RENDERS_TEXT.has(match[0])) shown.push(cell);
  }
  attributes(template.slice(last));
  return shown.flatMap((cell) => {
    const text = cell && nameText(unwrap(cell));
    return text === undefined ? [] : [text];
  });
}

/** The labels an `.each` table adds to `template`, across its rows. */
function rowLabels(template: string, table: ts.ArrayLiteralExpression): string[] {
  return table.elements.flatMap((row) => renderedCells(template, row));
}

/**
 * The names of the tests in `source`: the first argument of every
 * `it`/`test`/`describe` call (modifiers such as `.only`/`.skip` included),
 * and for `.each(table)(name, …)` the name plus the string cells of the
 * table's rows that the name renders. Any other string — a constant,
 * an assertion message, a comment — is not a test name, so a tag written
 * there does not count.
 */
function testNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (isTestFunction(callee)) {
      const name = nameText(node.arguments[0]);
      if (name !== undefined) names.push(name);
      return;
    }
    // `it.each(table)(name, fn)`: the callee is itself the `.each(table)` call.
    if (
      ts.isCallExpression(callee) &&
      ts.isPropertyAccessExpression(callee.expression) &&
      callee.expression.name.text === "each" &&
      isTestFunction(callee.expression.expression)
    ) {
      const name = nameText(node.arguments[0]);
      if (name === undefined) return;
      names.push(name);
      // A template name's specifiers past its static head are unknown; the
      // head's own read the first cells.
      const table = callee.arguments[0] && tableOf(callee.arguments[0]);
      if (table) names.push(...rowLabels(name, table));
    }
  });
  return names;
}

describe("answer-pane machine drift gate", () => {
  it("only answerWaiting imports the answer-pane machine", () => {
    const files = productionFiles(SRC);
    // A walk that matched nothing would make this a test that can only pass.
    expect(files).toContain(STORE);

    const importers = files.filter(
      (file) =>
        file !== MACHINE &&
        specifiersOf(file, readFileSync(file, "utf8")).some((specifier) => namesMachine(file, specifier)),
    );
    expect(importers.map(rel).filter((file) => file !== rel(STORE))).toEqual([]);
    // The store is the entry; without it the check above says nothing.
    expect(importers.map(rel)).toContain(rel(STORE));
  });

  it("no production file loads a computed specifier the importer check cannot see", () => {
    // `import(modulePath)` could load the machine without naming it, and the
    // check above resolves relative specifiers only.
    const computed = productionFiles(SRC)
      .filter((file) => specifiersOf(file, readFileSync(file, "utf8")).includes(COMPUTED_SPECIFIER))
      .map(rel);
    expect(computed.filter((file) => !COMPUTED_ALLOWED.has(file))).toEqual([]);
    // An allowlist entry whose file no longer computes a specifier is stale.
    expect([...COMPUTED_ALLOWED].filter((file) => !computed.includes(file))).toEqual([]);
  });

  it("answerWaiting export list is frozen", async () => {
    const names = Object.keys(await import("../answerWaiting")).sort();
    expect(names).toEqual([...STORE_EXPORTS]);
  });

  it("every machine event has a describe block", () => {
    expect(EVENT_TYPES.length).toBeGreaterThan(0);
    const described = new Set(describeNames(parse(MACHINE_TEST)));
    const missing = EVENT_TYPES.filter((type) => !described.has(`event: ${type}`));
    expect(missing.map((type) => `describe("event: ${type}")`)).toEqual([]);
  });

  it("rule tags count only in test names and it.each row labels", () => {
    const source = ts.createSourceFile(
      "probe.test.ts",
      [
        'const note = "[ADR-0018] a constant is no test";',
        'expect(1, "[NO-TIMER] nor is an assertion message").toBe(1);',
        'it("[HOLD] a plain test", () => {});',
        'test.only(`[TPL] a template name`, () => {});',
        'describe.skip("[DESC] a describe", () => {});',
        'it.each([["[INLINE] an inline row", 1]])("%s", () => {});',
        "const rows = [[\"[ROW] a row from a table\", 1]] as const;",
        'describe("scope", () => { it.each(rows)("%#: %s", () => {}); });',
        'describe.each(rows)("[EACH] %s", () => {});',
        // Only the cells the name renders count.
        'it.each([["ordinary", "[UNRENDERED] a cell no specifier reads"]])("%s", () => {});',
        'it.each([[1, "[SECOND] read by the second specifier"]])("%d: %s", () => {});',
        'it.each([["[NUMBER] a cell %d turns into NaN", 1]])("%d", () => {});',
        'it.each([{ label: "[PROP] a referenced property", note: "[UNREF] an unreferenced one" }])("$label", () => {});',
        'it.each([{ case: { label: "[PATH] a property path" } }])("case $case.label", () => {});',
        'it.each([["first", "[INDEX] a cell named by index"]])("$1", () => {});',
        // The nearest binding wins, even one without an initializer.
        'const outer = [["[OUTER] an unrelated outer table"]];',
        'describe("shadow", () => { let outer; it.each(outer)("%s", () => {}); });',
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true,
    );
    const tags = testNames(source)
      .map((text) => /^\[[^\]]+\]/.exec(text)?.[0])
      .filter((tag) => tag !== undefined);
    expect([...new Set(tags)].sort()).toEqual(
      ["[DESC]", "[EACH]", "[HOLD]", "[INDEX]", "[INLINE]", "[PATH]", "[PROP]", "[ROW]", "[SECOND]", "[TPL]"].sort(),
    );
  });

  it("every listed rule tag has a test", () => {
    const names = testNames(parse(MACHINE_TEST));
    const untested = RULE_TAGS.filter((tag) => !names.some((text) => text.startsWith(tag)));
    expect(untested).toEqual([]);
  });
});
