import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { gitApi } from "../git";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  // A fresh Response per call: a body can be read only once.
  fetchMock.mockImplementation(async () => new Response("null", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const REPO = "/srv/my repo";
const R = encodeURIComponent(REPO);
const SHA = "a".repeat(40);

/** The URL of every fetch so far, in order. */
const urls = () => fetchMock.mock.calls.map((c) => c[0] as string);

describe("gitApi", () => {
  it("gitApi builds each endpoint's URL and query string as before", async () => {
    // Each pair: the call, then the URL the replaced call site built.
    const cases: [() => Promise<unknown>, string][] = [
      [() => gitApi.status(), "/api/git/status"],
      [() => gitApi.status(REPO), `/api/git/status?repo=${R}`],
      // An empty repo is the workspace repo: the param is dropped, not sent empty.
      [() => gitApi.status(""), "/api/git/status"],
      [() => gitApi.branch(REPO), `/api/git/branch?repo=${R}`],
      [() => gitApi.suggestMessage(REPO), `/api/git/suggest-message?repo=${R}`],
      [() => gitApi.branches(), "/api/git/branches"],
      [() => gitApi.branches(REPO), `/api/git/branches?repo=${R}`],
      [() => gitApi.worktrees(REPO), `/api/git/worktrees?repo=${R}`],
      [() => gitApi.log(30), "/api/git/log?limit=30"],
      [() => gitApi.log(5, REPO), `/api/git/log?limit=5&repo=${R}`],
      [() => gitApi.commitFiles(SHA), `/api/git/commit-files?sha=${SHA}`],
      [() => gitApi.commitFiles(SHA, REPO), `/api/git/commit-files?sha=${SHA}&repo=${R}`],
      [() => gitApi.resolve(REPO, "origin/feat x"), `/api/git/resolve?repo=${R}&ref=origin%2Ffeat%20x`],
      [() => gitApi.tree(REPO), `/api/git/tree?repo=${R}`],
      [() => gitApi.tree(REPO, SHA), `/api/git/tree?repo=${R}&ref=${SHA}`],
      [() => gitApi.changed(REPO, "main", SHA), `/api/git/changed?repo=${R}&base=main&head=${SHA}`],
      [() => gitApi.diff({ file: "a b.ts" }), "/api/git/diff?file=a%20b.ts"],
      [() => gitApi.diff({ file: "a.ts", repo: REPO }), `/api/git/diff?file=a.ts&repo=${R}`],
      [() => gitApi.diff({ sha: SHA, file: "d/n.md", repo: REPO }), `/api/git/diff?sha=${SHA}&file=d%2Fn.md&repo=${R}`],
      [() => gitApi.diff({ file: "a.ts", repo: REPO, against: "HEAD" }), `/api/git/diff?file=a.ts&repo=${R}&against=HEAD`],
      [() => gitApi.diffRef(REPO, "b", SHA, "s/a.ts"), `/api/git/diff-ref?repo=${R}&base=b&head=${SHA}&path=s%2Fa.ts`],
      [() => gitApi.file("s/a.ts"), "/api/git/file?path=s%2Fa.ts"],
      [() => gitApi.file("s/a.ts", { repo: REPO }), `/api/git/file?repo=${R}&path=s%2Fa.ts`],
      [() => gitApi.file("s/a.ts", { repo: REPO, ref: SHA }), `/api/git/file?repo=${R}&ref=${SHA}&path=s%2Fa.ts`],
      [() => gitApi.grep(REPO, "a&b"), `/api/git/grep?q=a%26b&repo=${R}`],
      [() => gitApi.grep(REPO, "x", { files: ["a.ts", "b c.ts"] }), `/api/git/grep?q=x&repo=${R}&files=${encodeURIComponent("a.ts,b c.ts")}`],
    ];
    for (const [call] of cases) await call();
    expect(urls()).toEqual(cases.map(([, url]) => url));
    // GETs: every call site but grep called `fetch(url)` with nothing else.
    for (const call of fetchMock.mock.calls.slice(0, -2)) expect(call, call[0]).toHaveLength(1);
  });

  it("gitApi reads file and diff-ref as text and forwards grep's signal", async () => {
    fetchMock.mockImplementation(async () => new Response("plain text"));
    await expect(gitApi.file("a.ts")).resolves.toBe("plain text");
    await expect(gitApi.diffRef(REPO, "b", "h", "a.ts")).resolves.toBe("plain text");

    fetchMock.mockImplementation(async () => new Response("[]"));
    const controller = new AbortController();
    await gitApi.grep(REPO, "x", { signal: controller.signal });
    expect(fetchMock.mock.lastCall?.[1]).toEqual({ signal: controller.signal });
    // grep always passed an init, signal or not.
    await gitApi.grep(REPO, "x");
    expect(fetchMock.mock.lastCall).toHaveLength(2);
  });

  it("gitApi sends each POST body unchanged", async () => {
    const cases: [() => Promise<unknown>, string, unknown][] = [
      [() => gitApi.stage({ files: ["a.ts"], repo: REPO }), "/api/git/stage", { files: ["a.ts"], repo: REPO }],
      [() => gitApi.commit({ message: "m", repo: undefined }), "/api/git/commit", { message: "m" }],
      [() => gitApi.push({ repo: REPO }), "/api/git/push", { repo: REPO }],
      [() => gitApi.fetch({ repo: REPO }), "/api/git/fetch", { repo: REPO }],
      [() => gitApi.clone({ project: "p", repo: "skills", path: "~/s" }), "/api/git/clone", { project: "p", repo: "skills", path: "~/s" }],
      [() => gitApi.checkout({ branch: "feat/x", repo: REPO, track: true }), "/api/git/checkout", { branch: "feat/x", repo: REPO, track: true }],
    ];
    for (const [call] of cases) await call();
    cases.forEach(([, url, body], i) => {
      expect(fetchMock.mock.calls[i]).toEqual([
        url,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ]);
    });
  });
});
