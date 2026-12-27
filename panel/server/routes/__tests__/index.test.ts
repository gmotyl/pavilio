import { describe, expect, it } from "vitest";
import express, { type Express, type RequestHandler } from "express";
import request from "supertest";

import { mountApiRoutes, type ApiRoutesContext } from "../index.js";
import authMobileRouter from "../auth-mobile.js";
import mobileAccessRouter from "../mobile-access.js";
import mockupsRouter from "../mockups.js";
import markRouter from "../mark.js";
import qaRouter from "../qa.js";
import projectsRouter from "../projects.js";
import filesRouter from "../files.js";
import skillsRouter from "../skills.js";
import gitRouter from "../git.js";
import prsRouter from "../prs.js";
import codeRouter from "../code.js";
import agentsRouter from "../agents.js";
import searchRouter from "../search.js";
import imagesRouter from "../images.js";
import agentSettingsRouter from "../agent-settings.js";
import terminalRouter from "../terminal.js";
import autoSyncRouter from "../auto-sync.js";
import archiveRouter from "../archive.js";
import systemRouter from "../system.js";
import preferencesRouter from "../preferences.js";
import activityLedRouter from "../activityLed.js";
import keepAwakeRouter from "../keepAwake.js";
import speechRouter from "../speech.js";
import { createSpeechEnginesRouter } from "../speechEngines.js";
import { createSpeechVoicesRouter } from "../speechVoices.js";
import { createPageCacheRouter } from "../pageCache.js";
import { createAnswerCacheRouter } from "../answerCache.js";
import scriptsRouter from "../scripts.js";
import { createTodoRouter } from "../todo.js";
import pushRouter from "../push.js";
import phoneboxRouter, { hideUnreadableBody } from "../phonebox.js";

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
  "/api/keep-awake",
  "/api/speech", // speech
  "/api/speech", // engines
  "/api/speech", // voices
  "/api/speech/page-cache",
  "/api/speech/answer-cache",
  "/api", // scripts
  "POST /api/time/append",
  "GET /api/time/range",
  "PATCH /api/time/entry/:id",
  "DELETE /api/time/entry/:id",
  "GET /api/time/today",
  "/api/todo",
  "/api/push",
  "/api/phonebox", // routes
  "/api/phonebox", // unreadable body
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

/** Inert stand-ins: mounting only builds routers, it never calls into these. */
const STUB_CTX: ApiRoutesContext = {
  ttsHolder: {} as ApiRoutesContext["ttsHolder"],
  openaiCatalog: {} as ApiRoutesContext["openaiCatalog"],
  openaiBaseUrl: () => undefined,
  answerCache: {} as ApiRoutesContext["answerCache"],
  workspaceRoot: "/tmp/pavilio-routes-test-workspace",
  projectsDir: "/tmp/pavilio-routes-test-workspace/projects",
  hostname: "routes-test-host",
};

/**
 * A router's route table as sorted `<METHODS> <path>` entries — what tells
 * two fresh routers from different factories apart when identity cannot.
 */
function routeFingerprint(router: unknown): string[] {
  const stack = (router as { stack?: RouterLayer[] }).stack ?? [];
  return stack
    .flatMap((layer) => (layer.route ? [mountPathOf(layer, [])] : []))
    .sort();
}

function mountedApp(): Express {
  const app = express();
  mountApiRoutes(app, STUB_CTX);
  return app;
}

describe("mountApiRoutes", () => {
  it("mountApiRoutes mounts every prefix in the pre-split order", () => {
    const app = mountedApp();
    const mounts = layersOf(app).map((layer) => mountPathOf(layer, CANDIDATES));
    expect(mounts).toEqual(EXPECTED_MOUNTS);
  });

  it("/api/speech/usage is not mounted", async () => {
    const app = mountedApp();

    expect((await request(app).get("/api/speech/usage")).status).toBe(404);
    expect((await request(app).post("/api/speech/usage").send({ engine: "edge", chars: 5 })).status).toBe(404);
  });

  it("projects prefix mounts mockups, mark, qa before projects", () => {
    const app = mountedApp();
    const projectsHandles = layersOf(app)
      .filter((layer) => !layer.route && mountPathOf(layer, CANDIDATES) === "/api/projects")
      .map((layer) => layer.handle);
    const expected: RequestHandler[] = [mockupsRouter, markRouter, qaRouter, projectsRouter];
    expect(projectsHandles).toHaveLength(expected.length);
    expected.forEach((router, i) => expect(projectsHandles[i]).toBe(router));
  });

  it("every router mounts in its pre-split slot", () => {
    const app = mountedApp();
    const useHandles = layersOf(app)
      .filter((layer) => !layer.route)
      .map((layer) => layer.handle);
    // One entry per `use` layer, in EXPECTED_MOUNTS order. Static routers are
    // pinned by identity; the speech factories build a fresh router per call,
    // so those slots are pinned by the full route table of a router the same
    // factory builds — page-cache and answer-cache both register `/`, so a
    // single shared path would not tell them apart.
    const slots: Array<{ name: string; router: unknown } | { name: string; factory: () => unknown }> = [
      { name: "auth-mobile", router: authMobileRouter },
      { name: "mobile-access", router: mobileAccessRouter },
      { name: "mockups", router: mockupsRouter },
      { name: "mark", router: markRouter },
      { name: "qa", router: qaRouter },
      { name: "projects", router: projectsRouter },
      { name: "files", router: filesRouter },
      { name: "skills", router: skillsRouter },
      { name: "git", router: gitRouter },
      { name: "prs", router: prsRouter },
      { name: "code", router: codeRouter },
      { name: "agents", router: agentsRouter },
      { name: "search", router: searchRouter },
      { name: "images", router: imagesRouter },
      { name: "agent-settings", router: agentSettingsRouter },
      { name: "terminal", router: terminalRouter },
      { name: "auto-sync", router: autoSyncRouter },
      { name: "archive", router: archiveRouter },
      { name: "system", router: systemRouter },
      { name: "preferences", router: preferencesRouter },
      { name: "activity-led", router: activityLedRouter },
      { name: "keep-awake", router: keepAwakeRouter },
      { name: "speech", router: speechRouter },
      {
        name: "speech engines",
        factory: () => createSpeechEnginesRouter({ holder: STUB_CTX.ttsHolder, catalog: STUB_CTX.openaiCatalog }),
      },
      {
        name: "speech voices",
        factory: () =>
          createSpeechVoicesRouter({
            catalog: STUB_CTX.openaiCatalog,
            baseUrl: STUB_CTX.openaiBaseUrl,
            workspaceRoot: STUB_CTX.workspaceRoot,
            holder: STUB_CTX.ttsHolder,
          }),
      },
      { name: "page-cache", factory: () => createPageCacheRouter() },
      { name: "answer-cache", factory: () => createAnswerCacheRouter({ cache: STUB_CTX.answerCache }) },
      { name: "scripts", router: scriptsRouter },
      {
        name: "todo",
        factory: () => createTodoRouter({ workspaceRoot: STUB_CTX.workspaceRoot, projectsDir: STUB_CTX.projectsDir }),
      },
      { name: "push", router: pushRouter },
      { name: "phonebox", router: phoneboxRouter },
      { name: "phonebox unreadable body", router: hideUnreadableBody },
    ];
    // The fingerprints must be distinct, or a swap between two factory slots
    // would go unnoticed.
    const fingerprints = slots.flatMap((slot) => ("factory" in slot ? [routeFingerprint(slot.factory()).join("|")] : []));
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
    expect(useHandles).toHaveLength(slots.length);
    slots.forEach((slot, i) => {
      if ("router" in slot) {
        expect(useHandles[i], `slot ${i} (${slot.name})`).toBe(slot.router);
        return;
      }
      expect(routeFingerprint(useHandles[i]), `slot ${i} (${slot.name})`).toEqual(routeFingerprint(slot.factory()));
    });
  });
});
