import { configDefaults, defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { playwright } from "@vitest/browser-playwright";
import { isApiPath } from "./server/lib/api-path";

// Four test projects, run one after the other (`sequence.groupOrder`).
//
// `browser` (jsdom) and `node` are the in-process suites. `layout` renders
// `*.layout.test.tsx` in real headless Chromium with the shipped, Tailwind-compiled
// index.css, for assertions jsdom cannot make (boxes, overflow, visibility).
// `pnpm test` runs those three. `node-slow` holds the suites that drive real
// processes — shell scripts, the panel launcher, git sync, the shutdown flush,
// the speech hooks — and runs on its own
// (`pnpm test:slow`); pre-push runs it only when a push touches what those
// suites execute (see .husky/pre-push). `pnpm test:all` runs all four.
//
// `environmentMatchGlobs` used to express the jsdom/node split, but vitest 4
// removed the option and ignores it silently: every server test was in fact
// running in jsdom, where Vite resolves browser conditions and Express 5's
// `"/{*splat}"` catch-all stopped matching — so `static-frontend`'s deep-link
// tests answered 404 while the product itself was correct under node.
// `projects` is the replacement, and an unknown key in it is rejected rather
// than ignored.
//
// The projects run in sequence, not interleaved in one worker pool: node tests
// touch servers and the filesystem, and running them alongside browser tests
// made them contend over machine-global state. All `browser` files finish
// before the first `node` file starts, all `node` files before `layout`, and all
// `layout` files before `node-slow`.

// The slow project is an allowlist: a new process-driving suite has to be placed
// here on purpose. Keep it in step with the `SLOW` subject pattern in
// .husky/pre-push (server/__tests__/test-projects.contract.test.ts checks both).
const SLOW_SUITES = [
  "server/__tests__/{setup-sh,update-sh,pull-sh,machine-id-sh,consumer-push-guard,blocked-terms,commit-hooks,pre-push-hook,pm,panel-ctl,entry-args,launcher-toolchain,setup-codex,setup-shortcut}.test.ts",
  "server/lib/__tests__/{entryArgs,syncRepo,syncRole,trackedFiles,terminal-manager.close.integration,shutdown-preferences}.test.ts",
  "server/lib/push/__tests__/markIcon.runtime.test.ts",
  "server/lib/wiki/__tests__/cli-script.test.ts",
  "scripts/__tests__/{install-speech-hook,install-leak-guard,install-pocket.runtime,test-queue}.test.ts",
  "hooks/__tests__/*.test.ts",
];

// Layout suites render components that fetch `/api/*` (e.g. `GET /api/skills`), and no
// panel server answers in the test browser. Vite's SPA fallback used to answer such a GET
// with index.html, and transforming that page pre-transforms `/src/main.tsx` — the whole
// app graph. That crawl met deps no layout suite imports (@tanstack/react-query, zod),
// re-optimized mid-run and reloaded the page, so whichever test file was importing at that
// moment failed with "Failed to fetch dynamically imported module". Answer 404 instead,
// as a missing route would, before the fallback sees the request. Unmounted and matched
// with the production server's own `isApiPath`: a connect mount path also takes
// `/api.<anything>`, which the production server serves as an SPA route.
function layoutApiNotFound(): Plugin {
  return {
    name: "layout-api-not-found",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (!isApiPath(pathname)) {
          next();
          return;
        }
        res.statusCode = 404;
        res.end();
      });
    },
  };
}

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [react()],
        legacy: {
          inconsistentCjsInterop: true,
        },
        test: {
          name: "browser",
          environment: "jsdom",
          // jsdom's default origin is http://localhost:3000, so every `new WebSocket(...)` built
          // from `window.location.host` dialled whatever dev server held port 3000 — and its
          // events, from another realm, made undici throw unhandled errors that failed the run.
          // Port 1 (tcpmux) has nothing listening on a dev machine: the dial is refused at once.
          environmentOptions: {
            jsdom: { url: "http://localhost:1/" },
          },
          sequence: {
            groupOrder: 0,
          },
          globals: true,
          setupFiles: ["./src/test-setup.ts"],
          include: ["src/**/__tests__/**/*.test.{ts,tsx}"],
          // Layout suites measure real boxes; jsdom reports zeros for all of them.
          exclude: [...configDefaults.exclude, "**/*.layout.test.tsx"],
        },
      },
      {
        // No react plugin and no DOM setup file: these suites drive real child
        // processes, HTTP servers and the filesystem, and must never depend on
        // a DOM. The one piece of setup they share is the git-environment strip.
        legacy: {
          inconsistentCjsInterop: true,
        },
        test: {
          name: "node",
          environment: "node",
          sequence: {
            groupOrder: 1,
          },
          globals: true,
          setupFiles: ["./test-setup.node.ts"],
          include: [
            "server/**/*.test.ts",
            "scripts/**/__tests__/**/*.test.ts",
            "hooks/**/__tests__/**/*.test.ts",
            "shared/**/__tests__/**/*.test.ts",
          ],
          exclude: [...configDefaults.exclude, ...SLOW_SUITES],
        },
      },
      {
        plugins: [react(), tailwindcss(), layoutApiNotFound()],
        // Pre-bundled up front: a dep first met mid-run makes Vite re-optimize
        // and reload the page, and the test file in flight fails to import.
        // `entries` does not help: a warm cache is reused even when new suites
        // appear. Keep this list in step with every layout suite's imports.
        optimizeDeps: {
          include: [
            "@tanstack/react-query",
            "zod",
            "@xterm/xterm",
            "@xterm/addon-fit",
            "@xterm/addon-web-links",
            "anytts",
            "anytts/text",
            "lucide-react",
            "mermaid",
            "react-router-dom",
            "react-markdown",
            "remark-gfm",
            "rehype-raw",
            "rehype-highlight",
            "highlight.js",
            "fuse.js",
            "mdast-util-from-markdown",
            "qrcode",
            "react-dom/client",
          ],
        },
        test: {
          name: "layout",
          sequence: {
            groupOrder: 2,
          },
          include: ["src/**/__tests__/**/*.layout.test.tsx"],
          setupFiles: ["./src/test/layout-setup.ts"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            // A failure screenshot lands in `__screenshots__/<name>.test.tsx/`, a
            // directory named like a test file, which breaks globbing contract tests.
            screenshotFailures: false,
            instances: [{ browser: "chromium" }],
          },
        },
      },
      {
        // Same environment and setup as `node`, but one file at a time: these
        // suites contend over the machine (ports, `pgrep`, the pnpm store). The
        // project-wide timeout replaces the per-test overrides they used to
        // carry. Default pool (forks): they chdir, mutate env and spawn children.
        legacy: {
          inconsistentCjsInterop: true,
        },
        test: {
          name: "node-slow",
          environment: "node",
          sequence: {
            groupOrder: 3,
          },
          fileParallelism: false,
          testTimeout: 120_000,
          globals: true,
          setupFiles: ["./test-setup.node.ts"],
          include: SLOW_SUITES,
        },
      },
    ],
  },
});
