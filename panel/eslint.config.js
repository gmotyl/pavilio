import tseslint from "typescript-eslint";

/**
 * ESLint carries one rule: client production code may not `fetch` a migrated route family
 * directly; it goes through that family's typed client in `src/lib/api/`. No recommended presets,
 * so ESLint reports nothing else. Migrating another family adds it to FAMILIES.
 */
const FAMILIES = [
  { family: "git", client: "gitApi" },
  { family: "projects", client: "projectsApi" },
];

// esquery regex literals end at the first `/`, so the slashes in the URL are written `\x2F`.
const startsWith = (family) => `/^\\x2Fapi\\x2F${family}(\\x2F|\\?|$)/`;

const rawFetch = FAMILIES.flatMap(({ family, client }) => {
  const message = `Use ${client} from src/lib/api/ instead of a raw fetch to /api/${family}.`;
  const call = 'CallExpression[callee.name="fetch"]';
  return [
    { selector: `${call}[arguments.0.type="Literal"][arguments.0.value=${startsWith(family)}]`, message },
    {
      selector: `${call}[arguments.0.type="TemplateLiteral"][arguments.0.quasis.0.value.cooked=${startsWith(family)}]`,
      message,
    },
  ];
});

// The client already carries `eslint-disable-next-line react-hooks/exhaustive-deps` comments from
// editors that run that plugin. ESLint fails on a directive naming an unknown rule, so the rule is
// declared here as a no-op; the plugin itself is not part of this config.
const reactHooksPlaceholder = {
  rules: { "exhaustive-deps": { meta: { type: "suggestion", schema: [] }, create: () => ({}) } },
};

export default [
  // Only the client TypeScript under src/ is linted; plain JS (hooks, scripts, the service
  // worker, this file) and build output are skipped rather than parsed without rules.
  { ignores: ["dist/**", "**/*.{js,mjs,cjs}"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/api/**", "**/__tests__/**", "**/*.test.*"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "react-hooks": reactHooksPlaceholder },
    // Those directives disable a rule that never runs here, so they are always "unused".
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { "no-restricted-syntax": ["error", ...rawFetch] },
  },
];
