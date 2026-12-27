import tseslint from "typescript-eslint";

/**
 * ESLint carries no recommended presets, only the gates below on client production code, all but
 * the last through `no-restricted-syntax`:
 * - raw fetch: a migrated route family goes through its typed client in `src/lib/api/`, so no
 *   string or template literal elsewhere may start with the family's address, whether it is
 *   fetched there, kept in a constant or passed on. Migrating another family adds it to FAMILIES.
 * - style gate: no stylesheet import outside `main.tsx`, and no `style` object of literals only;
 *   static look is Tailwind utilities. Existing hits are frozen in eslint-suppressions.json; a fixed
 *   site must leave it via `eslint --prune-suppressions`, or `pnpm lint` fails.
 * - machine purity: the answer-pane machine takes only `import type` imports, the speech-host
 *   machine value imports from its own files alone, and neither touches a timer, clock, randomness,
 *   DOM or ambient browser-state global (`no-restricted-globals` as well, for the globals).
 * - host size: `useSpeechHost.ts` holds wiring alone, so `max-lines` caps it at 500, comments and
 *   blank lines counted. Over the cap, a rule belongs in the machine; do not raise the number.
 * A later block setting `no-restricted-syntax` replaces its whole selector list, so each scope lists
 * all of its own.
 */
const FAMILIES = [
  { family: "git", client: "gitApi" },
  { family: "projects", client: "projectsApi" },
  { family: "todo", client: "todoApi" },
  { family: "push", client: "pushApi" },
  { family: "phonebox", client: "phoneboxApi" },
  { family: "keep-awake", client: "keepAwakeApi" },
  { family: "terminal", client: "terminalApi" },
  { family: "agent-settings", client: "agentSettingsApi" },
];

// esquery regex literals end at the first `/`, so the slashes in the URL are written `\x2F`.
const startsWith = (family) => `/^\\x2Fapi\\x2F${family}(\\x2F|\\?|$)/`;

const rawFetch = FAMILIES.flatMap(({ family, client }) => {
  const message = `Use ${client} from src/lib/api/ instead of writing the /api/${family} address by hand.`;
  return [
    { selector: `Literal[value=${startsWith(family)}]`, message },
    { selector: `TemplateLiteral[quasis.0.value.cooked=${startsWith(family)}]`, message },
  ];
});

const cssImport = [
  {
    // `.css` alone or with a Vite query suffix (`?inline`, `?url`, `?raw`).
    selector: "ImportDeclaration[source.value=/\\.css($|\\?)/]",
    message: "Style with Tailwind utilities; index.css is imported once by main.tsx.",
  },
];

// Flags an object with no runtime value: every property value is a literal (string, number,
// negated number, template without expressions) and there is no spread. esquery 1.7 cannot chain
// two child steps inside `:has` (`> Property > X` never matches), so the value is tested through
// attribute paths on the Property.
const staticValue =
  '[value.type="Literal"], [value.type="TemplateLiteral"][value.expressions.length=0], ' +
  '[value.type="UnaryExpression"][value.argument.type="Literal"]';
const staticStyle = [
  {
    selector:
      'JSXAttribute[name.name="style"] > JSXExpressionContainer > ObjectExpression' +
      `:not(:has(> Property:not(${staticValue}), > SpreadElement))`,
    message: "Static style belongs in Tailwind utilities.",
  },
];

// The answer-pane machine is a pure function: data in, data out. Only a declaration that is
// type-only as a whole passes: `import { type X }` is reported too, so whether a line can load a
// module is read off its keyword alone, never off each specifier. Re-exports and dynamic imports
// load a module as well, and so does a CommonJS `require()`.
const MACHINE = "src/features/terminal/answerPaneMachine.ts";
const PURITY_MSG = "The answer-pane machine is pure: only `import type` imports are allowed.";
const machineImports = [
  'ImportDeclaration[importKind!="type"]',
  'TSImportEqualsDeclaration[importKind!="type"]',
  'ExportNamedDeclaration[source][exportKind!="type"]',
  'ExportAllDeclaration[exportKind!="type"]',
  "ImportExpression",
  'CallExpression[callee.name="require"]',
].map((selector) => ({ selector, message: PURITY_MSG }));

// The speech-host machine is one pure function too, written as one file per region plus the two
// queues, so its files may load each other and nothing else. The list names regions before their
// files exist: they are covered from the day they appear. A target is allowed only spelled
// `./<file>`; an alias, a package or another folder's file of the same name is not. Loading at run
// time is barred whatever the target.
const SPEECH_MACHINE = [
  "speechHostMachine",
  "speechHostRun",
  "speechHostSynthesis",
  "speechHostAutoplay",
  "autoplayQueue",
  "utteranceQueue",
];
const ownFile = `[source.value=/^\\.\\x2F(${SPEECH_MACHINE.join("|")})(\\.ts)?$/]`;
const speechMachineImports = [
  `ImportDeclaration[importKind!="type"]:not(${ownFile})`,
  'TSImportEqualsDeclaration[importKind!="type"]',
  `ExportNamedDeclaration[source][exportKind!="type"]:not(${ownFile})`,
  `ExportAllDeclaration[exportKind!="type"]:not(${ownFile})`,
  "ImportExpression",
  'CallExpression[callee.name="require"]',
].map((selector) => ({
  selector,
  message:
    "The speech-host machine is pure: value imports only from its own files, everything else by `import type`.",
}));

// Math.random by any spelling: computed access (`Math["random"]`) reaches it as surely as the
// dotted form, and so does Math itself handed anywhere whole — destructured, bound to an alias,
// passed as an argument or packed into an object (`const m = Math; m.random()`). So Math is read
// only as the object of a dotted member; a property or key merely named `Math` is not Math.
const machineRandom = [
  'MemberExpression[object.name="Math"][property.name="random"]',
  'MemberExpression[object.name="Math"][computed=true]',
  'Identifier[name="Math"]:not(MemberExpression > Identifier.object, ' +
    "MemberExpression[computed=false] > Identifier.property, Property > Identifier.key)",
].map((selector) => ({ selector, message: "A state machine is pure: no Math.random." }));
// A global only: a local binding of the same name (the machine's `window` parameter) is not one.
const machineGlobals = [
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "Date",
  "performance",
  "window",
  "document",
  // The global object reaches every banned global as a property (`globalThis.setTimeout`).
  "globalThis",
  "self",
  "queueMicrotask",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  // Ambient browser state and I/O: what the machine knows arrives in its facts and events.
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "fetch",
  "crypto",
  "indexedDB",
  "XMLHttpRequest",
  "WebSocket",
  "matchMedia",
  "getComputedStyle",
].map((name) => ({
  name,
  message: "A state machine is pure: timers, the clock, the DOM and browser state belong to the store that runs it.",
}));

const TESTS = ["**/__tests__/**", "**/*.test.*"];
const restrict = (...lists) => ({ "no-restricted-syntax": ["error", ...lists.flat()] });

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
    ignores: TESTS,
    languageOptions: { parser: tseslint.parser },
    plugins: { "react-hooks": reactHooksPlaceholder },
    // Those directives disable a rule that never runs here, so they are always "unused".
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: restrict(rawFetch, cssImport, staticStyle),
  },
  // The family clients are where the raw fetch lives.
  { files: ["src/lib/api/**"], ignores: TESTS, rules: restrict(cssImport, staticStyle) },
  // The shared test harness loads index.css and sizes containers inline, like tests do.
  { files: ["src/test/**"], rules: restrict(rawFetch) },
  // The one place index.css enters.
  { files: ["src/main.tsx"], rules: restrict(rawFetch, staticStyle) },
  {
    files: [MACHINE],
    rules: {
      ...restrict(rawFetch, cssImport, staticStyle, machineImports, machineRandom),
      "no-restricted-globals": ["error", ...machineGlobals],
    },
  },
  {
    files: SPEECH_MACHINE.map((name) => `src/features/speech/${name}.ts`),
    rules: {
      ...restrict(rawFetch, cssImport, staticStyle, speechMachineImports, machineRandom),
      "no-restricted-globals": ["error", ...machineGlobals],
    },
  },
  {
    // Sets this one rule and no other, so the file keeps the general block's restrictions.
    files: ["src/features/speech/useSpeechHost.ts"],
    rules: { "max-lines": ["error", { max: 500, skipBlankLines: false, skipComments: false }] },
  },
];
