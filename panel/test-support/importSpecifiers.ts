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
 * not one. Specifiers computed at runtime (a variable passed to `import()`) are
 * out of reach of a source scan and are not covered.
 */

/** The string a module-specifier node evaluates to, or a template's static prefix. */
function specifierText(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return undefined;
}

/** Every module specifier `source` (a file at `file`) depends on, read from its syntax tree. */
export function specifiersOf(file: string, source: string): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const add = (node: ts.Node | undefined) => {
    const text = specifierText(node);
    if (text !== undefined) found.push(text);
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
