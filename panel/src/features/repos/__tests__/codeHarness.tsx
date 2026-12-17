import { act, render } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { useRealtimeBridge, type RealtimeFrameLike, type RealtimeListener } from "../../../lib/query/realtimeBridge";
import { queryWrapper } from "../../../test-support/queryWrapper";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { jsonResponse, stubFetch, type FetchHandler } from "../../../test-utils";
import ReposTab from "../ReposTab";
import type { RepoEntry } from "../../projects/useProjects";

export const MAIN = "/root/pavilio";
export const FEAT = "/root/pavilio-feat";
export const MISSING = "/root/notes";
export const SITE = "/root/site";

export const REPOS: RepoEntry[] = [
  { name: "pavilio", path: MAIN, present: true },
  { name: "notes", path: MISSING, present: false },
  { name: "site", path: SITE, present: true },
];

export const TS_SOURCE = [
  'import x from "y";',
  "export function alpha() {",
  "  const inner = 1;",
  "}",
  "export interface Beta { a: string }",
  "type Gamma = string;",
  "export const DELTA = 1;",
  "class Epsilon {}",
  "export enum Zeta { A }",
  "export default async function omega() {}",
].join("\n");

export const A_CONTENT = Array.from({ length: 20 }, (_, i) => (i === 14 ? "const area = width * height;" : `line ${i + 1}`)).join("\n");
export const A_DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -14,3 +14,3 @@",
  " line 14",
  "-const area = w * h;",
  "+const area = width * height;",
  " line 16",
].join("\n");

const TREES: Record<string, { path: string; status: string | null; add?: number; del?: number }[]> = {
  [MAIN]: [
    { path: "README.md", status: null },
    { path: "src/a.ts", status: "M", add: 1, del: 1 },
    { path: "src/b.ts", status: null },
  ],
  [FEAT]: [{ path: "src/feat.ts", status: "?" }],
  [SITE]: [{ path: "index.html", status: null }],
};

const WORKTREES: Record<string, { path: string; head: string; branch: string | null }[]> = {
  [MAIN]: [
    { path: MAIN, head: "a".repeat(40), branch: "main" },
    { path: FEAT, head: "b".repeat(40), branch: "feat/x" },
  ],
  [SITE]: [{ path: SITE, head: "c".repeat(40), branch: "main" }],
};

const STATUS: Record<string, { status: string; path: string }[]> = {
  [MAIN]: [{ status: "M", path: "src/a.ts" }],
  [FEAT]: [
    { status: "??", path: "src/feat.ts" },
    { status: "M", path: "x.ts" },
  ],
};

/** What `/api/git/branch` reports per checkout. */
export const HEADS: Record<string, string> = { [MAIN]: "main", [FEAT]: "feat/x", [SITE]: "main" };

export const REMOTE = [
  { ref: "origin/feat/story-pr-header", remote: "origin", name: "feat/story-pr-header" },
  { ref: "origin/fix/story-index-retry", remote: "origin", name: "fix/story-index-retry" },
];

/** `/api/git/branches` for a checkout: local branches split from remote-only ones. */
export const branchListing = (repo: string, local = ["main", "feat/x"], remote = REMOTE) => ({
  current: HEADS[repo] ?? "main",
  branches: [...local, ...remote.map((r) => r.ref)],
  local,
  remote,
});

export const GREP = [
  { relativePath: "src/a.ts", project: "", matches: [{ line: 15, text: "const area = width * height;" }] },
  {
    relativePath: "src/b.ts",
    project: "",
    matches: [
      { line: 2, text: "area one" },
      { line: 9, text: "area two" },
    ],
  },
];

/** What /api/git/resolve pins HEAD and any other ref to. */
export const HEAD_SHA = "f".repeat(40);
export const BASE_SHA = "e".repeat(40);

const text = (body: string) => new Response(body, { status: 200, headers: { "Content-Type": "text/plain" } });

/** `routes` answer before the defaults: URL fragment → handler. */
export function codeFetch(routes: Record<string, FetchHandler> = {}) {
  return stubFetch(routes, (url: string) => {
    const u = new URL(url, "http://x");
    const repo = u.searchParams.get("repo") ?? "";
    if (u.pathname === "/api/prs") return jsonResponse({ prs: [], unavailable: [] });
    // The PRs view reads the file index for its rows' stories.
    if (u.pathname === "/api/files/index") return jsonResponse([]);
    if (u.pathname === "/api/git/resolve") return jsonResponse({ sha: u.searchParams.get("ref") === "HEAD" ? HEAD_SHA : BASE_SHA });
    if (u.pathname === "/api/git/tree") return jsonResponse({ files: TREES[repo] ?? [] });
    if (u.pathname === "/api/git/worktrees") return jsonResponse(WORKTREES[repo] ?? []);
    if (u.pathname === "/api/git/status") return jsonResponse(STATUS[repo] ?? []);
    if (u.pathname === "/api/git/grep") return jsonResponse(GREP);
    if (u.pathname === "/api/git/branch") return jsonResponse({ branch: HEADS[repo] ?? "main" });
    if (u.pathname === "/api/git/branches") return jsonResponse(branchListing(repo));
    if (u.pathname === "/api/git/suggest-message") return jsonResponse({ suggestion: "" });
    if (u.pathname === "/api/git/fetch") return jsonResponse({ ok: true });
    if (u.pathname === "/api/git/diff") return jsonResponse({ diff: u.searchParams.get("file") === "src/a.ts" ? A_DIFF : "" });
    if (u.pathname === "/api/git/file") {
      const path = u.searchParams.get("path");
      return text(path === "src/a.ts" ? A_CONTENT : path === "src/b.ts" ? TS_SOURCE : `content of ${path}`);
    }
    return jsonResponse(null);
  });
}

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

/** A stand-in for the realtime channel, feeding the app's bridge in every rendered tree. */
const frameListeners = new Set<RealtimeListener>();
const subscribe = (listener: RealtimeListener) => {
  frameListeners.add(listener);
  return () => {
    frameListeners.delete(listener);
  };
};

/** Deliver a realtime frame to the bridge, as the server's broadcast would. */
export const pushFrame = (frame: RealtimeFrameLike) => act(() => frameListeners.forEach((l) => l(frame)));

/** The app root's realtime bridge: `git-change` and the rest reach the cache through it. */
function Bridge() {
  useRealtimeBridge(subscribe);
  return null;
}

export function renderCode(
  search = "?view=code",
  routes: Record<string, FetchHandler> = {},
  initial: RepoEntry[] = REPOS,
  client?: QueryClient,
) {
  const fetch = codeFetch(routes);
  const tree = (repos: RepoEntry[]) => (
    <MemoryRouter initialEntries={[`/project/pavilio/repos${search}`]}>
      <Bridge />
      <Routes>
        <Route
          path="/project/:name/:section"
          element={
            <>
              <ReposTab project="pavilio" repos={repos} />
              <Search />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
  // ReposTab reads the file index from the query cache: each render gets a fresh one unless given.
  const query = queryWrapper(client);
  const utils = render(tree(initial), { wrapper: query.wrapper });
  /** Same mounted tree, new linked repos (as when the project's repo list refreshes). */
  const setRepos = (repos: RepoEntry[]) => utils.rerender(tree(repos));
  return { fetch, setRepos, client: query.client, ...utils };
}

export const urlParams = (el: HTMLElement) => new URLSearchParams(el.textContent ?? "");

export const calls = (fetch: ReturnType<typeof stubFetch>, fragment: string) =>
  fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.includes(fragment));

/** A ResizeObserver the test drives: `resize(width)` reports a new content width to every observer. */
export class DrivenResizeObserver {
  static all: DrivenResizeObserver[] = [];
  constructor(private cb: ResizeObserverCallback) {
    DrivenResizeObserver.all.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    DrivenResizeObserver.all = DrivenResizeObserver.all.filter((o) => o !== this);
  }
  static resize(width: number): void {
    act(() => {
      for (const o of DrivenResizeObserver.all) {
        o.cb([{ contentRect: { width } } as ResizeObserverEntry], o as unknown as ResizeObserver);
      }
    });
  }
}
