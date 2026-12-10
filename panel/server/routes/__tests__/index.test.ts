import { describe, expect, it } from "vitest";
import express, { type Express, type RequestHandler } from "express";

import mockupsRouter from "../mockups.js";
import markRouter from "../mark.js";
import qaRouter from "../qa.js";
import projectsRouter from "../projects.js";

/**
 * Snapshot of the post-auth `/api` mount order as it stood in `startPanel`
 * before the split into `routes/<prefix>.routes.ts`. Hand-written on purpose:
 * Express matches in registration order, so a reshuffle while moving mounts
 * would silently change which router answers an overlapping path.
 *
 * `app.use` layers are listed by mount path; route layers (the time routes
 * registered with `app.get`/`app.post`/...) as `<METHOD> <path>`.
 */
const EXPECTED_MOUNTS = [
  "/api/auth",
  "/api/mobile-access",
  "/api/projects", // mockups
  "/api/projects", // mark
  "/api/projects", // qa
  "/api/projects", // projects
  "/api/files",
  "/api/skills",
  "/api/git",
  "/api/prs",
  "/api/code",
  "/api/agents",
  "/api/search",
  "/api/images",
  "/api/agent-settings",
  "/api/terminal",
  "/api/auto-sync",
  "/api/archive",
  "/api/system",
  "/api", // preferences
  "/api", // activity-led
  "/api/speech", // speech
  "/api/speech", // engines
  "/api/speech", // voices
  "/api/speech", // usage
  "/api/speech/page-cache",
  "/api/speech/answer-cache",
  "/api", // scripts
  "POST /api/time/append",
  "GET /api/time/range",
  "PATCH /api/time/entry/:id",
  "DELETE /api/time/entry/:id",
  "GET /api/time/today",
];

/** The slice of a router 2.x (Express 5) layer this test reads. */
interface RouterLayer {
  handle: unknown;
  path: string | undefined;
  route?: { path: string; methods: Record<string, boolean> };
  match(path: string): boolean;
}

function layersOf(app: Express): RouterLayer[] {
  return (app as unknown as { router: { stack: RouterLayer[] } }).router.stack;
}

// Express 5 (router 2.x) keeps a layer's mount path only inside the closure of
// its path-to-regexp matcher; nothing on the layer exposes it as a string. A
// successful `layer.match(p)` does set `layer.path` to the matched prefix,
// though. So a `use` layer is mounted at candidate `c` exactly when matching
// the probe `c + "/__probe__"` succeeds AND the matched prefix equals `c`: a
// shorter mount (e.g. `/api` probed with `/api/speech/__probe__`) matches but
// reports a shorter prefix, a longer or different mount does not match at all.
const PROBE_TAIL = "/__probe__";

function mountPathOf(layer: RouterLayer, candidates: string[]): string {
  if (layer.route) {
    const methods = Object.keys(layer.route.methods).map((m) => m.toUpperCase());
    return `${methods.join(",")} ${layer.route.path}`;
  }
  for (const candidate of candidates) {
    if (layer.match(candidate + PROBE_TAIL) && layer.path === candidate) return candidate;
  }
  return "<unknown mount>";
}

/** Every distinct `use` prefix in the snapshot, as probe candidates. */
const CANDIDATES = [...new Set(EXPECTED_MOUNTS.filter((p) => p.startsWith("/")))];

type MountApiRoutes = (app: Express, ctx: Record<string, unknown>) => void;

// Loaded through a non-literal specifier so tsc does not resolve it: the module
// lands in the next task, and until then this file must not break `lint`.
// Built from import.meta.url because vitest resolves a bare variable specifier
// against the project root, not against this file.
async function loadMountApiRoutes(): Promise<MountApiRoutes> {
  const specifier = new URL("../index.ts", import.meta.url).href;
  const mod = (await import(/* @vite-ignore */ specifier)) as { mountApiRoutes: MountApiRoutes };
  return mod.mountApiRoutes;
}

/** Inert stand-ins: mounting only builds routers, it never calls into these. */
const STUB_CTX: Record<string, unknown> = {
  ttsHolder: {},
  openaiCatalog: {},
  openaiBaseUrl: () => undefined,
  usageStore: {},
  answerCache: {},
  workspaceRoot: "/tmp/pavilio-routes-test-workspace",
  projectsDir: "/tmp/pavilio-routes-test-workspace/projects",
  hostname: "routes-test-host",
};

async function mountedApp(): Promise<Express> {
  const mountApiRoutes = await loadMountApiRoutes();
  const app = express();
  mountApiRoutes(app, STUB_CTX);
  return app;
}

describe("mountApiRoutes", () => {
  it("mountApiRoutes mounts every prefix in the pre-split order", async () => {
    const app = await mountedApp();
    const mounts = layersOf(app).map((layer) => mountPathOf(layer, CANDIDATES));
    expect(mounts).toEqual(EXPECTED_MOUNTS);
  });

  it("projects prefix mounts mockups, mark, qa before projects", async () => {
    const app = await mountedApp();
    const projectsHandles = layersOf(app)
      .filter((layer) => !layer.route && mountPathOf(layer, CANDIDATES) === "/api/projects")
      .map((layer) => layer.handle);
    const expected: RequestHandler[] = [mockupsRouter, markRouter, qaRouter, projectsRouter];
    expect(projectsHandles).toHaveLength(expected.length);
    expected.forEach((router, i) => expect(projectsHandles[i]).toBe(router));
  });
});
