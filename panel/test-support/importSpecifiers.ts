import ts from "typescript";

/**
 * Reads the module specifiers a source file depends on from its TypeScript
 * syntax tree, for the import-direction guards.
 *
 * Covered forms: static imports, re-exports, side-effect imports, dynamic
 * `import()` with a string or template literal (a template's static prefix is
 * what gets returned), `require()`, `import x = require()` and type positions
 * such as `typeof import("…")`. `import type` is included. A specifier is
 * taken at the value it evaluates to, so escapes are resolved, and text that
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

/** How a template literal with substitutions is reported: its static prefix, or always the computed marker. */
interface SpecifierOptions {
  templates?: "prefix" | "computed";
}

/** The string a module-specifier node evaluates to, a template's static prefix, or the computed marker. */
function specifierText(node: ts.Node, templates: "prefix" | "computed"): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (templates === "prefix" && ts.isTemplateExpression(node) && node.head.text !== "") {
    return node.head.text;
  }
  return COMPUTED_SPECIFIER;
}

/** Every module specifier `source` (a file at `file`) depends on, read from its syntax tree. */
export function specifiersOf(
  file: string,
  source: string,
  { templates = "prefix" }: SpecifierOptions = {},
): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const add = (node: ts.Node | undefined) => {
    if (node !== undefined) found.push(specifierText(node, templates));
  };

  const visit = (node: ts.Node) => {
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
