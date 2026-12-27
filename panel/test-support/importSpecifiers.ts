import ts from "typescript";

/**
 * Reads the module specifiers a source file depends on from its TypeScript
 * syntax tree, for the import-direction guards.
 *
 * Covered forms: static imports, re-exports, side-effect imports, dynamic
 * `import()` with a string or template literal (a template's static prefix is
 * what gets returned), `require()`, `import x = require()` and type positions
 * such as `typeof import("…")`. `import type` is included unless `typeOnly` says otherwise. A specifier is
 * taken at the value it evaluates to, so escapes are resolved, wrappers that
 * pass a value through (parentheses, `as`, `satisfies`, `!`, `<T>x`, the comma
 * operator) are seen through before the argument is classified, and text that
 * only looks like an import (inside a string, a comment or a regex literal) is
 * not one.
 *
 * A specifier computed at runtime cannot be resolved by a source scan, so it
 * is reported as {@link COMPUTED_SPECIFIER} instead of being dropped: an
 * `import()`/`require()` whose argument is not a literal (a variable, a call,
 * a concatenation) and a template whose static prefix is empty
 * (`` import(`${x}/y`) ``). By default a template with a non-empty prefix is
 * still reported as that prefix, which a guard resolves like any relative or
 * bare specifier. A guard that allows a closed set of specifiers must pass
 * `{ templates: "computed" }`, so every template with a substitution is
 * reported as the marker: a prefix such as `./` that resolves inside the
 * allowed set says nothing about where the substitution leads. A guard that
 * matches specifiers by path (relative ones only) ignores the marker; a guard
 * that allows a closed set of specifiers rejects it.
 */

/** Stands in for a specifier computed at runtime, which no source scan can resolve. */
export const COMPUTED_SPECIFIER = "<computed>";

interface SpecifierOptions {
  /** How a template literal with substitutions is reported: its static prefix, or always the computed marker. */
  templates?: "prefix" | "computed";
  /**
   * Whether a dependency that is type-only as a whole (`import type`, `export type … from`,
   * `typeof import("…")`) is reported. `import { type X }` is not one: its keyword alone does not say
   * that nothing is loaded, the rule the machine blocks in `eslint.config.js` follow too.
   *
   * `"skip-named"` skips those and also an import or re-export whose every name is marked `type`
   * (`import { type X }`, `export { type X } from "…"`), for a guard on what reaches the bundle.
   * `import {}`, `import "…"` and a default or namespace import beside type names are still reported.
   */
  typeOnly?: "include" | "skip" | "skip-named";
}

/**
 * The expression whose value `node` evaluates to, with every wrapper that
 * passes a value through unchanged removed: parentheses, `as`, `satisfies`,
 * `!`, `<T>x` and the comma operator (which yields its right operand).
 */
function unwrapValue(node: ts.Node): ts.Node {
  let current = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
    } else if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.CommaToken
    ) {
      current = current.right;
    } else {
      return current;
    }
  }
}

/** The string a module-specifier node evaluates to, a template's static prefix, or the computed marker. */
function specifierText(raw: ts.Node, templates: "prefix" | "computed"): string {
  const node = unwrapValue(raw);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (templates === "prefix" && ts.isTemplateExpression(node) && node.head.text !== "") {
    return node.head.text;
  }
  return COMPUTED_SPECIFIER;
}

/** Whether `node` names a module without ever loading it. */
function isTypeOnly(node: ts.Node): boolean {
  if (ts.isImportDeclaration(node)) return node.importClause?.isTypeOnly ?? false;
  if (ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node)) return node.isTypeOnly;
  return ts.isImportTypeNode(node);
}

/** Whether `node` is an import or re-export that names something, with every name marked `type`. */
function namesOnlyTypes(node: ts.Node): boolean {
  let names: ts.ImportClause["namedBindings"] | ts.ExportDeclaration["exportClause"];
  if (ts.isImportDeclaration(node) && !node.importClause?.name) names = node.importClause?.namedBindings;
  else if (ts.isExportDeclaration(node)) names = node.exportClause;
  if (!names || !(ts.isNamedImports(names) || ts.isNamedExports(names))) return false;
  return names.elements.length > 0 && names.elements.every((name) => name.isTypeOnly);
}

/** Every module specifier `source` (a file at `file`) depends on, read from its syntax tree. */
export function specifiersOf(
  file: string,
  source: string,
  { templates = "prefix", typeOnly = "include" }: SpecifierOptions = {},
): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node !== undefined) found.push(specifierText(node, templates));
  };

  const visit = (node: ts.Node) => {
    if (typeOnly !== "include" && isTypeOnly(node)) return;
    if (typeOnly === "skip-named" && namesOnlyTypes(node)) return;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isImport || isRequire) add(node.arguments[0]);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}
