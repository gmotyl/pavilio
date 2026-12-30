import { QueryClient } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch, type FetchHandler } from "../../../test-utils";
import { preferences, type PrFilter } from "../../../preferences/declarations";
import { readPreference, writePreference } from "../../../preferences/store";
import ReposTab from "../ReposTab";
import { prSpeechKey } from "../PrDescription";
import type { PullRequest } from "../usePrs";
import type { ReviewComment } from "../../../../server/lib/prs/provider";
import { linked, ME, PRS, pr, SHOP, SHOP_REPOS } from "./prFixtures";
import { queryDefaults } from "../../../lib/query/queryClient";
import { renderWithQuery, testQueryClient } from "../../../test-support/queryWrapper";

// The description's speech needs the panel's speech host; PrDescription.test
// covers that (Play, play-from-here, the empty body). Here only what the review hands it matters.
vi.mock("../PrDescription", async (importOriginal) => {
  const real = await importOriginal<typeof import("../PrDescription")>();
  return {
    ...real,
    default: ({ project, pr: p, body }: { project: string; pr: PullRequest; body: string | null | undefined }) => (
      <section aria-label="Pull request description" data-speech-key={real.prSpeechKey(project, p)}>
        {body === undefined ? "failed" : body === null ? "loading" : body}
      </section>
    ),
  };
});
// Comment markers speak through the panel's one host; only the call matters here.
const speech = vi.hoisted(() => ({ speakDocument: vi.fn(), stopDocument: vi.fn() }));
// A Markdown file's unfolded speech bar: the run itself is the host's (PrDescription.test).
vi.mock("../../speech/DocumentSpeechBar", () => ({
  DocumentSpeechBar: ({ docKey }: { docKey: string }) => <div data-testid="doc-speech-bar" data-key={docKey} />,
}));
vi.mock("../../speech/SpeechHostProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../speech/SpeechHostProvider")>()),
  usePageSpeech: () => speech,
  usePageHasRun: () => false,
  usePanelSpeech: () => ({ stateFor: () => "empty", onPause: () => {}, onResume: () => {} }),
}));

const REPO_PATH = "/root/git/prv/pavilio";
const REPOS = [{ name: "pavilio", path: REPO_PATH, present: true }];

/** A ResizeObserver the test drives: `resize(width)` reports a new content width to every observer. */
class DrivenResizeObserver {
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

// New side: "line N", except line 15 (changed) and 16 (added); old line 29 is deleted.
const CONTENT = Array.from({ length: 40 }, (_, i) =>
  i === 14 ? "const area = width * height;" : i === 15 ? "added 16" : `line ${i + 1}`,
).join("\n");
const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -12,7 +12,8 @@",
  " line 12",
  " line 13",
  " line 14",
  "-const area = w * h;",
  "+const area = width * height;",
  "+added 16",
  " line 17",
  " line 18",
  " line 19",
  "@@ -28,3 +29,2 @@",
  " line 29",
  "-removed 29",
  " line 30",
].join("\n");

const CHANGED = [
  { path: "src/a.ts", status: "M", add: 2, del: 2 },
  { path: "src/gone.ts", status: "D", add: 0, del: 3 },
];
const HEAD = "h".repeat(40);
const comment = (over: Partial<ReviewComment> & { id: number }): ReviewComment => ({
  replyTo: null,
  path: "src/a.ts",
  line: 15,
  side: "new",
  author: "anna",
  body: "Rename this?",
  createdAt: "2026-11-22T10:00:00Z",
  url: `https://github.com/gmotyl/pavilio/pull/1#discussion_r${over.id}`,
  // The head `open` answers with by default: these line numbers match the shown diff.
  commitId: HEAD,
  ...over,
});
// Two on src/a.ts (a thread on new line 15 with greg's reply), one on the deleted file.
const COMMENTS = [
  comment({ id: 1 }),
  comment({ id: 2, replyTo: 1, author: ME, body: "Done.", createdAt: "2026-11-22T11:00:00Z" }),
  comment({ id: 3, path: "src/gone.ts", line: 2, side: "old", author: "bob", body: "Why?" }),
];
const TREE = { files: [{ path: "README.md", status: null }, { path: "src/a.ts", status: null }, { path: "src/b.ts", status: null }] };

const text = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

interface Setup {
  search?: string;
  prs?: typeof PRS;
  repos?: typeof REPOS;
  open?: FetchHandler;
  changed?: FetchHandler;
  tree?: FetchHandler;
  file?: FetchHandler;
  list?: FetchHandler;
  comments?: FetchHandler;
  diffRef?: FetchHandler;
  /** The cache to render against; a fresh test client (nothing retried) by default. */
  client?: QueryClient;
}

const GONE_DIFF = ["diff --git a/src/gone.ts b/src/gone.ts", "--- a/src/gone.ts", "+++ /dev/null", "@@ -1,3 +0,0 @@", "-one", "-two", "-three"].join("\n");

function renderReview({ search = "?view=review&pr=pavilio%231", prs = PRS, repos = REPOS, open, changed, tree, file, list, comments, diffRef, client }: Setup = {}) {
  const fetch = stubFetch({
    // Before "/api/prs": the first matching fragment wins.
    "/api/prs/open": open ?? (() => jsonResponse({ head: HEAD, base: "b".repeat(40), body: "PR body text" })),
    "/api/prs/comments": comments ?? (() => jsonResponse([])),
    "/api/prs": list ?? { prs, unavailable: [] },
    "/api/git/changed": changed ?? (() => jsonResponse(CHANGED)),
    "/api/git/tree": tree ?? (() => jsonResponse(TREE)),
    "/api/git/diff-ref": diffRef ?? ((url: string) => text(url.includes("gone.ts") ? GONE_DIFF : DIFF)),
    "/api/git/file": file ?? ((url: string) =>
      url.includes("logo.png")
        ? jsonResponse({ error: "binary file", binary: true }, { status: 415 })
        : url.includes("huge.json")
          ? jsonResponse({ error: "file too large", tooLarge: true, size: 2.5 * 1024 * 1024 }, { status: 413 })
          : text(CONTENT)),
  });
  renderWithQuery(
    <MemoryRouter initialEntries={[`/project/pavilio/repos${search}`]}>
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
    </MemoryRouter>,
    { client },
  );
  return fetch;
}

/** The app's retry policy, without the backoff wait. */
const retryingClient = () => new QueryClient({ defaultOptions: { queries: { ...queryDefaults.queries, retryDelay: 0 } } });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));

const calls = (fetch: ReturnType<typeof stubFetch>, fragment: string) =>
  fetch.mock.calls.filter(([u]) => String(u).includes(fragment));
const treeArea = () => screen.getByTestId("review-tree");
const desc = () => screen.queryByRole("region", { name: "Pull request description" });
const descEntry = () => within(treeArea()).getByRole("button", { name: "Description" });
const FILE_A = "?view=review&pr=pavilio%231&file=src%2Fa.ts";
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const loaded = () => waitFor(() => expect(screen.getByTestId("ft-file-src/a.ts")).toBeInTheDocument());

beforeEach(() => {
  DrivenResizeObserver.all = [];
  vi.stubGlobal("ResizeObserver", DrivenResizeObserver);
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  vi.mocked(Element.prototype.scrollTo).mockClear();
  speech.speakDocument.mockClear();
  writePreference(preferences.reposPrFilter, { preset: "mine", author: null, repo: null }, "pavilio");
});

describe("ReviewView", () => {
  it("switcher lists filtered PRs and loads the picked one", async () => {
    const fetch = renderReview({ search: "?view=review" });
    const slot = screen.getByTestId("repos-context");
    const switcher = within(slot).getByTestId("pr-switcher");
    expect(screen.getByTestId("review-view")).toHaveTextContent("Pick a pull request");
    expect(switcher).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(switcher);
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    const pop = await waitFor(() => screen.getByRole("dialog", { name: "Pick a pull request" }));
    expect(within(pop).getByRole("group", { name: "Filter pull requests" })).toBeInTheDocument();
    await waitFor(() => expect(within(within(pop).getByRole("listbox")).getAllByRole("option").map((o) => o.getAttribute("data-number"))).toEqual(["1", "2"]));

    fireEvent.click(within(pop).getByRole("button", { name: /^All/ }));
    await waitFor(() => expect(within(within(pop).getByRole("listbox")).getAllByRole("option")).toHaveLength(6));
    fireEvent.click(within(pop).getByTestId("pr-row-pavilio#4"));

    expect(screen.queryByRole("dialog", { name: "Pick a pull request" })).toBeNull();
    expect(switcher).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("search").textContent).toContain("pr=pavilio%234");
    expect(switcher).toHaveTextContent("pavilio");
    expect(switcher).toHaveTextContent("#4 PR 4");
    await loaded();
    const [, init] = calls(fetch, "/api/prs/open")[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ repo: REPO_PATH, number: 4 });
  });

  it("a missing PR refetches the list once, even when each request outlasts the freshness window", async () => {
    // Every request looks older than the 15s freshness window by the time it completes.
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 20_000));
    const fetch = renderReview({ search: "?view=review&pr=pavilio%23999" });
    await screen.findByText(/is not an open pull request/);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(calls(fetch, "/api/prs?project=")).toHaveLength(2);
    vi.mocked(Date.now).mockRestore();
  });

  it("header shows state, branches, checks and the GitHub link", async () => {
    renderReview({
      search: "?view=review&pr=pavilio%237",
      prs: [pr({ number: 7, title: "feat: thing", author: "anna", head: "feat/thing", base: "main", checks: "pass" })],
    });
    const header = await waitFor(() => screen.getByTestId("review-header"));
    expect(within(header).getByRole("heading")).toHaveTextContent("feat: thing #7");
    expect(header).toHaveTextContent("Open");
    expect(header).toHaveTextContent("anna wants to merge feat/thing into main");
    expect(within(header).getByText("feat/thing").tagName).toBe("CODE");
    expect(header).toHaveTextContent("Checks passed");
    const link = within(header).getByRole("link", { name: "Open on GitHub ↗" });
    expect(link).toHaveAttribute("href", "https://github.com/gmotyl/pavilio/pull/7");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("review header says you for the viewer's GitLab MR", async () => {
    renderReview({
      search: "?view=review&pr=pavilio%237",
      prs: [pr({ number: 7, author: "gl-greg", viewer: "gl-greg", forge: "gitlab", head: "feat/thing" })],
    });
    const header = await waitFor(() => screen.getByTestId("review-header"));
    expect(header).toHaveTextContent("you wants to merge feat/thing into main");
  });

  it("empty viewer labels nobody you in the review header", async () => {
    renderReview({
      search: "?view=review&pr=pavilio%237",
      prs: [pr({ number: 7, author: "", viewer: "", head: "feat/thing" })],
    });
    const header = await waitFor(() => screen.getByTestId("review-header"));
    expect(header).not.toHaveTextContent("you wants");
  });

  it("GitLab review header shows !n and Open on GitLab", async () => {
    const MR = "https://gitlab.example.com/grp/pavilio/-/merge_requests/7";
    const glComments = COMMENTS.map((c) => ({ ...c, url: `${MR}#note_${c.id}` }));
    renderReview({
      search: "?view=review&pr=pavilio%237&file=src%2Fa.ts",
      prs: [pr({ number: 7, title: "feat: thing", head: "feat/thing", forge: "gitlab", url: MR })],
      comments: () => jsonResponse(glComments),
    });
    const header = await waitFor(() => screen.getByTestId("review-header"));
    expect(within(header).getByRole("heading")).toHaveTextContent("feat: thing !7");
    expect(header).not.toHaveTextContent("#7");
    const link = within(header).getByRole("link", { name: "Open on GitLab ↗" });
    expect(link).toHaveAttribute("href", MR);
    expect(link).toHaveAttribute("target", "_blank");
    expect(within(header).queryByRole("link", { name: "Open on GitHub ↗" })).toBeNull();
    // The number reads the GitLab way everywhere the review shows it.
    expect(descEntry()).toHaveTextContent("PR !7");
    expect(screen.getByTestId("pr-switcher")).toHaveTextContent("!7 feat: thing");

    // The forge reaches the thread popover.
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    fireEvent.focus(await within(viewer).findByRole("button", { name: "2 comments on line 15" }));
    const pop = await screen.findByRole("dialog", { name: "Comments on line 15" });
    expect(within(pop).getByRole("link", { name: "Reply on GitLab ↗" })).toHaveAttribute("href", `${MR}#note_1`);
    expect(pop).not.toHaveTextContent("GitHub");
  });

  it("renders tree and the linked file's viewer in Diff", async () => {
    const fetch = renderReview({ search: FILE_A });
    await loaded();
    const tree = treeArea();
    expect(tree).toHaveTextContent("at feat/1");
    expect(within(tree).getByRole("checkbox", { name: "Changed files only" })).toBeChecked();
    expect(within(tree).getByTestId("ft-file-src/gone.ts")).toBeInTheDocument();
    expect(within(tree).queryByTestId("ft-file-README.md")).toBeNull();
    expect(calls(fetch, "/api/git/changed")[0][0]).toBe(
      `/api/git/changed?repo=${encodeURIComponent(REPO_PATH)}&base=${"b".repeat(40)}&head=${"h".repeat(40)}`,
    );

    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    expect(within(viewer).getByTestId("file-viewer-header")).toHaveTextContent("src/a.ts");
    expect(within(viewer).getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
    expect(within(tree).getByTestId("ft-file-src/a.ts")).toHaveAttribute("aria-current", "true");
    expect(desc()).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Changes in this file" })).toBeNull();
  });

  it("unticking changed-only lists the whole repo at the PR head", async () => {
    const fetch = renderReview();
    await loaded();
    fireEvent.click(within(treeArea()).getByRole("checkbox", { name: "Changed files only" }));
    await waitFor(() => expect(screen.getByTestId("ft-file-README.md")).toBeInTheDocument());
    expect(calls(fetch, "/api/git/tree")[0][0]).toBe(
      `/api/git/tree?repo=${encodeURIComponent(REPO_PATH)}&ref=${"h".repeat(40)}`,
    );
    expect(screen.getByTestId("ft-file-src/a.ts")).toHaveAttribute("title", "src/a.ts (modified)");
    expect(screen.getByTestId("ft-file-src/b.ts")).toHaveClass("unchanged");
    // Deleted at head, so absent from the tree listing, yet still reviewable.
    expect(screen.getByTestId("ft-file-src/gone.ts")).toHaveAttribute("title", "src/gone.ts (deleted)");
  });

  it("code mode reads the file at the PR head", async () => {
    const fetch = renderReview({ search: FILE_A });
    await loaded();
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    fireEvent.click(within(viewer).getByRole("button", { name: "Code" }));
    // Line 40 sits past the diff's last hunk: only the file at head carries it.
    await waitFor(() => expect(viewer.querySelector('tr[data-line="40"]')).toHaveTextContent("line 40"));
    expect(calls(fetch, "/api/git/file").map(([u]) => u)).toContain(
      `/api/git/file?repo=${encodeURIComponent(REPO_PATH)}&ref=${"h".repeat(40)}&path=${encodeURIComponent("src/a.ts")}`,
    );
  });

  it("a file over the read cap shows its size instead of loading", async () => {
    renderReview({ search: "?view=review&pr=pavilio%231&file=huge.json" });
    expect(await screen.findByText("This file is too large to display (2.5 MB).")).toBeInTheDocument();
  });

  it("fetch failure shows Retry in the tree area", async () => {
    let fail = true;
    renderReview({
      open: () => (fail ? jsonResponse({ error: "fetch failed" }, { status: 502 }) : jsonResponse({ head: "h1", base: "b1" })),
    });
    const alert = await waitFor(() => within(treeArea()).getByRole("alert"));
    expect(alert).toHaveTextContent("Couldn't fetch this PR's branch");
    expect(screen.getByTestId("review-header")).toHaveTextContent("PR 1 #1");
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    // The Description entry doesn't wait for the branch.
    expect(descEntry()).toHaveAttribute("aria-current", "true");
    expect(desc()).toHaveTextContent("failed");

    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await loaded();
    expect(within(treeArea()).queryByRole("alert")).toBeNull();
    // The retried answer carried no body: the PR has no description.
    expect(desc()).toBeEmptyDOMElement();
  });

  it("Review has no description column at any width", async () => {
    renderReview();
    await loaded();
    const body = screen.getByTestId("review-body");
    for (const width of [1300, 1000, 800]) {
      DrivenResizeObserver.resize(width);
      expect(screen.queryByRole("complementary")).toBeNull();
      expect(body.querySelector(".rv-desc")).toBeNull();
      expect(body).not.toHaveClass("rv-nodesc");
      // The description lives in the viewer, not beside it.
      expect(desc()?.closest(".rv-main")).not.toBeNull();
      expect(body.children).toHaveLength(2);
    }
    expect(body).toHaveClass("rv-stack");
    DrivenResizeObserver.resize(1300);
    expect(body).not.toHaveClass("rv-stack");
  });

  it("Review opens on the Description entry", async () => {
    // An old link's line without a file is ignored.
    const fetch = renderReview({ search: "?view=review&pr=pavilio%231&line=15" });
    await loaded();
    const entry = descEntry();
    expect(entry).toHaveAttribute("aria-current", "true");
    const sep = within(treeArea()).getByRole("separator");
    const files = within(treeArea()).getByRole("navigation", { name: "Pull request files" });
    expect(before(entry, sep) && before(sep, files)).toBe(true);
    expect(within(files).getByTestId("ft-file-src/a.ts")).not.toHaveAttribute("aria-current");

    await waitFor(() => expect(desc()).toHaveTextContent("PR body text"));
    expect(desc()).toHaveAttribute("data-speech-key", prSpeechKey("pavilio", PRS[0]));
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(calls(fetch, "/api/git/diff-ref")).toHaveLength(0);
    // FileViewer jumps by scrolling its host box (scrollRowIntoHost), never via scrollIntoView.
    expect(Element.prototype.scrollTo).not.toHaveBeenCalled();
  });

  it("a deep link's file and line scroll the review pane to that line", async () => {
    renderReview({ search: `${FILE_A}&line=15` });
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    const scroll = vi.mocked(Element.prototype.scrollTo);
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.contexts).toContain(document.querySelector(".rv-main"));
  });

  it("an empty file parameter opens the Description", async () => {
    const fetch = renderReview({ search: "?view=review&pr=pavilio%231&file=" });
    await loaded();
    expect(descEntry()).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(desc()).toHaveTextContent("PR body text"));
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(calls(fetch, "/api/git/diff-ref")).toHaveLength(0);
  });

  it("a pull request that changes no files says so in the tree area", async () => {
    renderReview({ changed: () => jsonResponse([]) });
    const msg = await screen.findByText("This pull request changes no files.");
    expect(treeArea().contains(msg)).toBe(true);
    expect(within(treeArea()).getByRole("checkbox", { name: "Changed files only" })).toBeChecked();
    expect(within(treeArea()).queryByRole("navigation", { name: "Pull request files" })).toBeNull();
  });

  it("in a PR diff the comment lane is always present, so line numbers never shift", async () => {
    // Pending: the comments request never answers.
    renderReview({ search: FILE_A, comments: () => new Promise<Response>(() => {}) });
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(viewer.querySelector(".fv-cm-col")).not.toBeNull();
  });

  it("the comment lane stays when the comments request fails", async () => {
    renderReview({ search: FILE_A, comments: () => jsonResponse({ error: "boom" }, { status: 502 }) });
    await screen.findByTestId("review-comments-note");
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(viewer.querySelector(".fv-cm-col")).not.toBeNull();
  });

  it("Description entry stays first with the whole-repo tree", async () => {
    renderReview();
    await loaded();
    fireEvent.click(within(treeArea()).getByRole("checkbox", { name: "Changed files only" }));
    const readme = await waitFor(() => screen.getByTestId("ft-file-README.md"));
    const entry = descEntry();
    expect(entry).toHaveAttribute("aria-current", "true");
    const sep = within(treeArea()).getByRole("separator");
    expect(before(entry, sep) && before(sep, readme)).toBe(true);
    const rows = within(treeArea()).getAllByRole("button");
    expect(rows[0]).toBe(entry);
  });

  it("Review opens the linked file when the URL names one", async () => {
    // Comments never answer: the tree and diff must not wait for them.
    renderReview({ search: FILE_A, comments: () => new Promise<Response>(() => {}) });
    await loaded();
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    expect(within(viewer).getByTestId("file-viewer-header")).toHaveTextContent("src/a.ts");
    expect(within(viewer).getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(screen.getByTestId("ft-file-src/a.ts")).toHaveAttribute("aria-current", "true");
    expect(descEntry()).not.toHaveAttribute("aria-current");
    expect(desc()).toBeNull();
  });

  it("Picking Description clears file and line", async () => {
    renderReview({ search: `${FILE_A}&line=15` });
    await waitFor(() => screen.getByTestId("file-viewer"));
    fireEvent.click(descEntry());
    const search = screen.getByTestId("search").textContent ?? "";
    expect(search).toContain("pr=pavilio%231");
    expect(search).not.toContain("file=");
    expect(search).not.toContain("line=");
    expect(descEntry()).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("ft-file-src/a.ts")).not.toHaveAttribute("aria-current");
    expect(desc()).toHaveTextContent("PR body text");
    expect(screen.queryByTestId("file-viewer")).toBeNull();
  });

  it("Review shows comment counts in the file list and markers in the viewer", async () => {
    const fetch = renderReview({ search: FILE_A, comments: () => jsonResponse(COMMENTS) });
    await waitFor(() => expect(within(screen.getByTestId("ft-file-src/a.ts")).getByTitle("2 comments")).toBeInTheDocument());
    expect(within(screen.getByTestId("ft-file-src/gone.ts")).getByTitle("1 comment")).toBeInTheDocument();
    expect(calls(fetch, "/api/prs/comments").map(([u]) => u)).toEqual([`/api/prs/comments?repo=${encodeURIComponent(REPO_PATH)}&number=1`]);

    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    const marker = await within(viewer).findByRole("button", { name: "2 comments on line 15" });
    // Only this file's threads: the deleted file's comment isn't here.
    expect(within(viewer).getAllByRole("button", { name: /comments? on line/ })).toHaveLength(1);
    fireEvent.focus(marker);
    const pop = await screen.findByRole("dialog", { name: "Comments on line 15" });
    // `viewer` reaches the marker: greg's reply reads as "you".
    expect(pop).toHaveTextContent("you");
    expect(pop).toHaveTextContent("anna");
    fireEvent.click(within(pop).getByRole("button", { name: "Play all comments on line 15" }));
    expect(speech.speakDocument).toHaveBeenCalledWith(expect.objectContaining({ key: `${prSpeechKey("pavilio", PRS[0])}/t/1` }));
  });

  it("Review keeps the diff when comments fail and offers Retry", async () => {
    let fail = true;
    const fetch = renderReview({
      search: FILE_A,
      comments: () => (fail ? jsonResponse({ error: "boom" }, { status: 502 }) : jsonResponse(COMMENTS)),
    });
    const note = await screen.findByTestId("review-comments-note");
    expect(note).toHaveTextContent("Couldn't load review comments");
    const main = document.querySelector(".rv-main")!;
    expect(main.contains(note)).toBe(true);
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    expect(before(note, viewer)).toBe(true);
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(within(viewer).queryByRole("button", { name: /comments? on line/ })).toBeNull();

    expect(calls(fetch, "/api/prs/open")).toHaveLength(1);
    fail = false;
    fireEvent.click(within(note).getByRole("button", { name: "Retry" }));
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
    expect(screen.queryByTestId("review-comments-note")).toBeNull();
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(2);
    // The branch is opened again with them: comments are only ever overlaid on a diff fetched alongside.
    expect(calls(fetch, "/api/prs/open")).toHaveLength(2);
  });

  it("comments Retry after the PR was retargeted shows the new base's diff, never the old one with the new markers", async () => {
    const B1 = "b".repeat(40);
    const B2 = "c".repeat(40);
    let fail = true;
    let base = B1;
    // A deleted-side thread: its line numbers belong to the base the comments were made against.
    const left = [comment({ id: 7, line: 29, side: "old" })];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head: HEAD, base, body: "PR body text" }),
      comments: () => (fail ? jsonResponse({ error: "boom" }, { status: 502 }) : jsonResponse(left)),
      diffRef: async (url: string) => {
        if (url.includes(`base=${B2}`)) await held;
        return text(DIFF);
      },
    });
    const note = await screen.findByTestId("review-comments-note");
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));

    // Retargeted: same head, another base.
    base = B2;
    fail = false;
    fireEvent.click(within(note).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(true));
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(screen.getByText("Loading src/a.ts…")).toBeInTheDocument();

    await act(async () => release());
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 29" });
  });

  it("Re-open to the same head on a new base refetches the shown file before showing markers", async () => {
    const B1 = "b".repeat(40);
    const B2 = "c".repeat(40);
    const OLDER = "o".repeat(40);
    let base = B1;
    let commentsHead = OLDER;
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head: HEAD, base, body: "PR body text" }),
      comments: () => jsonResponse(COMMENTS.map((c) => ({ ...c, commitId: commentsHead }))),
      diffRef: async (url: string) => {
        if (url.includes(`base=${B2}`)) await held;
        return text(DIFF);
      },
    });
    const note = await screen.findByTestId("review-stale-note");
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));

    base = B2;
    commentsHead = HEAD;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(true));
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(screen.getByText("Loading src/a.ts…")).toBeInTheDocument();

    await act(async () => release());
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
  });

  it("prs/open is not retried", async () => {
    const fetch = renderReview({ client: retryingClient(), open: () => jsonResponse({ error: "gh: not logged in" }, { status: 502 }) });
    const alert = await waitFor(() => within(treeArea()).getByRole("alert"));
    expect(alert).toHaveTextContent("Couldn't fetch this PR's branch (HTTP 502)");
    await settle();
    expect(calls(fetch, "/api/prs/open")).toHaveLength(1);
    expect(within(treeArea()).getByRole("alert")).toHaveTextContent("Couldn't fetch this PR's branch (HTTP 502)");
  });

  it("comments retry refetches once", async () => {
    let fail = true;
    const fetch = renderReview({
      client: retryingClient(),
      search: FILE_A,
      comments: () => (fail ? jsonResponse({ error: "boom" }, { status: 502 }) : jsonResponse(COMMENTS)),
    });
    const note = await screen.findByTestId("review-comments-note");
    await settle();
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(1);

    fail = false;
    fireEvent.click(within(note).getByRole("button", { name: "Retry" }));
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
    await settle();
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(2);
  });

  it("re-open to a newer head never shows the old diff", async () => {
    const NEWER = "n".repeat(40);
    // The old diff's deleted line is unique to it; the new head's diff deletes another one.
    const OLD_MARK = "w * h";
    const NEW_DIFF = DIFF.replace("-const area = w * h;", "-const area = x * y;");
    let head = HEAD;
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head, base: "b".repeat(40), body: "PR body text" }),
      comments: () => jsonResponse(COMMENTS.map((c) => ({ ...c, commitId: NEWER }))),
      diffRef: async (url: string) => {
        if (!url.includes(`head=${NEWER}`)) return text(DIFF);
        await held;
        return text(NEW_DIFF);
      },
    });
    const note = await screen.findByTestId("review-stale-note");
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent(OLD_MARK));

    const showsOld = () => !!screen.queryByTestId("file-viewer")?.textContent?.includes(OLD_MARK);
    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(showsOld()));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    head = NEWER;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    seen.push(showsOld());
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`head=${NEWER}`))).toBe(true));
    expect(screen.getByText("Loading src/a.ts…")).toBeInTheDocument();

    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("x * y"));
    watch.disconnect();
    expect(seen).not.toContain(true);
  });

  it("a failed background re-open keeps the review", async () => {
    const client = testQueryClient();
    let fail = false;
    const fetch = renderReview({
      client,
      search: FILE_A,
      open: () => (fail ? jsonResponse({ error: "gh: not logged in" }, { status: 502 }) : jsonResponse({ head: HEAD, base: "b".repeat(40), body: "PR body text" })),
    });
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));

    // A websocket reconnect invalidates every query; this time the branch fetch fails.
    fail = true;
    await act(async () => void client.invalidateQueries());
    await waitFor(() => expect(calls(fetch, "/api/prs/open")).toHaveLength(2));
    await settle();
    expect(within(treeArea()).queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("ft-file-src/a.ts")).toBeInTheDocument();
    expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;");
  });

  it("a background answer with a newer head does not switch the review", async () => {
    const client = testQueryClient();
    const NEWER = "n".repeat(40);
    const OLD_MARK = "w * h";
    const NEW_DIFF = DIFF.replace("-const area = w * h;", "-const area = x * y;");
    let head = HEAD;
    const fetch = renderReview({
      client,
      search: FILE_A,
      open: () => jsonResponse({ head, base: "b".repeat(40), body: "PR body text" }),
      diffRef: (url: string) => text(url.includes(`head=${NEWER}`) ? NEW_DIFF : DIFF),
    });
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent(OLD_MARK));
    expect(screen.queryByTestId("review-stale-note")).toBeNull();

    // Pushed meanwhile: a reconnect's refetch of `open` answers the newer head.
    head = NEWER;
    await act(async () => void client.invalidateQueries());
    await waitFor(() => expect(calls(fetch, "/api/prs/open")).toHaveLength(2));
    const note = await screen.findByTestId("review-stale-note");
    await settle();
    expect(screen.getByTestId("file-viewer")).toHaveTextContent(OLD_MARK);
    expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`head=${NEWER}`))).toBe(false);

    // The user's Re-open moves the review.
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("x * y"));
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
  });

  it("a background retarget never moves comments onto the viewed diff", async () => {
    const client = testQueryClient();
    const B1 = "b".repeat(40);
    const B2 = "c".repeat(40);
    let base = B1;
    // Same head both times: only the base moves, and with it the old side's line numbers.
    const oldComments = [comment({ id: 7, line: 29, side: "old" })];
    const newComments = [comment({ id: 9, line: 28, side: "old" })];
    let comments = oldComments;
    const fetch = renderReview({
      client,
      search: FILE_A,
      open: () => jsonResponse({ head: HEAD, base, body: "PR body text" }),
      comments: () => jsonResponse(comments),
    });
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 29" });
    expect(screen.queryByTestId("review-stale-note")).toBeNull();

    // Retargeted meanwhile: a reconnect refetches both in the background.
    base = B2;
    comments = newComments;
    await act(async () => void client.invalidateQueries());
    await waitFor(() => expect(calls(fetch, "/api/prs/comments")).toHaveLength(2));
    const note = await screen.findByTestId("review-stale-note");
    await settle();
    const viewer = screen.getByTestId("file-viewer");
    expect(within(viewer).getByRole("button", { name: "1 comment on line 29" })).toBeInTheDocument();
    expect(within(viewer).queryByRole("button", { name: "1 comment on line 28" })).toBeNull();
    expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(false);

    // The user's Re-open moves both.
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(true));
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 28" });
    expect(within(screen.getByTestId("file-viewer")).queryByRole("button", { name: "1 comment on line 29" })).toBeNull();
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
  });

  it("a failed background comments refetch keeps the markers", async () => {
    const client = testQueryClient();
    let fail = false;
    const fetch = renderReview({
      client,
      search: FILE_A,
      comments: () => (fail ? jsonResponse({ error: "boom" }, { status: 502 }) : jsonResponse(COMMENTS)),
    });
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });

    fail = true;
    await act(async () => void client.invalidateQueries());
    await waitFor(() => expect(calls(fetch, "/api/prs/comments")).toHaveLength(2));
    await settle();
    expect(screen.queryByTestId("review-comments-note")).toBeNull();
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
    expect(within(screen.getByTestId("file-viewer")).getByRole("button", { name: "2 comments on line 15" })).toBeInTheDocument();
  });

  it("re-open to a new base never shows the old comments on the new diff", async () => {
    const B1 = "b".repeat(40);
    const B2 = "c".repeat(40);
    const OLDER = "o".repeat(40);
    let base = B1;
    // Against B1: a deleted-side thread on old line 29, and one lagging comment that offers Re-open.
    const oldComments = [comment({ id: 7, line: 29, side: "old" }), comment({ id: 8, commitId: OLDER })];
    const newComments = [comment({ id: 9 })];
    let hold = false;
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head: HEAD, base, body: "PR body text" }),
      comments: async () => {
        if (!hold) return jsonResponse(oldComments);
        await held;
        return jsonResponse(newComments);
      },
    });
    const note = await screen.findByTestId("review-stale-note");
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 29" });

    // Retargeted: the new base's diff lands before its comments.
    base = B2;
    hold = true;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));
    await settle();
    expect(within(screen.getByTestId("file-viewer")).queryByRole("button", { name: /comments? on line/ })).toBeNull();

    await act(async () => release());
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 15" });
  });

  it("Re-open never takes a comments answer requested before the retarget", async () => {
    const client = testQueryClient();
    const B1 = "b".repeat(40);
    const B2 = "c".repeat(40);
    let base = B1;
    const oldComments = [comment({ id: 7, line: 29, side: "old" })];
    const newComments = [comment({ id: 9, line: 28, side: "old" })];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let commentReads = 0;
    const fetch = renderReview({
      client,
      search: FILE_A,
      open: () => jsonResponse({ head: HEAD, base, body: "PR body text" }),
      comments: async () => {
        commentReads += 1;
        // The first load fails, so the comments query holds no data.
        if (commentReads === 1) return jsonResponse({ error: "boom" }, { status: 502 });
        // A background read asked before the retarget, answering late with the old base's comments.
        if (commentReads === 2) {
          await held;
          return jsonResponse(oldComments);
        }
        return jsonResponse(newComments);
      },
    });
    await screen.findByTestId("review-comments-note");
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));

    await act(async () => void client.invalidateQueries({ queryKey: ["prs", "pavilio", "comments"] }));
    await waitFor(() => expect(calls(fetch, "/api/prs/comments")).toHaveLength(2));
    // Retargeted after that read went out: the background open sees the new base.
    base = B2;
    await act(async () => void client.invalidateQueries({ queryKey: ["prs", "pavilio", "open"] }));
    const note = await screen.findByTestId("review-stale-note");

    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, "/api/git/diff-ref").some(([u]) => String(u).includes(`base=${B2}`))).toBe(true));
    await act(async () => release());
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "1 comment on line 28" });
    expect(within(screen.getByTestId("file-viewer")).queryByRole("button", { name: "1 comment on line 29" })).toBeNull();
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(3);
  });

  it("comments made at the viewed head get markers and no stale note", async () => {
    renderReview({ search: FILE_A, comments: () => jsonResponse(COMMENTS) });
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await within(viewer).findByRole("button", { name: "2 comments on line 15" });
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
  });

  it("comments whose lines refer to another head get no markers and a note offering to re-open", async () => {
    const NEWER = "n".repeat(40);
    // The PR was pushed after `open`: comments now carry line numbers for the newer head.
    const fresh = COMMENTS.map((c) => ({ ...c, commitId: NEWER }));
    let head = HEAD;
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head, base: "b".repeat(40), body: "PR body text" }),
      comments: () => jsonResponse(fresh),
    });
    const note = await screen.findByTestId("review-stale-note");
    expect(note).toHaveTextContent("This PR changed since it was opened — markers may be out of date.");
    expect(document.querySelector(".rv-main")!.contains(note)).toBe(true);
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    expect(before(note, viewer)).toBe(true);
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(within(viewer).queryByRole("button", { name: /comments? on line/ })).toBeNull();
    expect(within(screen.getByTestId("ft-file-src/a.ts")).queryByTitle(/comments?$/)).toBeNull();

    expect(calls(fetch, "/api/prs/open")).toHaveLength(1);
    head = NEWER;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, "/api/prs/open")).toHaveLength(2));
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
  });

  it("Re-open to a new head refetches the shown file and the whole-repo tree for that head", async () => {
    const NEWER = "n".repeat(40);
    let head = HEAD;
    // The new head's diff is held back: until it lands, the old diff must not show with new-head markers.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      search: FILE_A,
      open: () => jsonResponse({ head, base: "b".repeat(40), body: "PR body text" }),
      comments: () => jsonResponse(COMMENTS.map((c) => ({ ...c, commitId: NEWER }))),
      diffRef: async (url: string) => {
        if (url.includes(`head=${NEWER}`)) await held;
        return text(DIFF);
      },
    });
    const note = await screen.findByTestId("review-stale-note");
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));
    // The whole-repo tree, listed at the first head.
    fireEvent.click(within(treeArea()).getByRole("checkbox", { name: "Changed files only" }));
    await waitFor(() => expect(screen.getByTestId("ft-file-README.md")).toBeInTheDocument());
    expect(calls(fetch, "/api/git/tree").map(([u]) => String(u))).toEqual([expect.stringContaining(`ref=${HEAD}`)]);

    head = NEWER;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await waitFor(() => expect(calls(fetch, `/api/git/diff-ref`).some(([u]) => String(u).includes(`head=${NEWER}`))).toBe(true));
    expect(screen.queryByTestId("file-viewer")).toBeNull();
    expect(screen.getByText("Loading src/a.ts…")).toBeInTheDocument();
    await waitFor(() => expect(calls(fetch, "/api/git/tree").some(([u]) => String(u).includes(`ref=${NEWER}`))).toBe(true));

    await act(async () => release());
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
  });

  it("Re-open refetches comments that lag behind the viewed head", async () => {
    const OLDER = "o".repeat(40);
    // The diff is already at the newest head; only the first comments answer is behind it.
    let commentsHead = OLDER;
    const fetch = renderReview({
      search: FILE_A,
      comments: () => jsonResponse(COMMENTS.map((c) => ({ ...c, commitId: commentsHead }))),
    });
    const note = await screen.findByTestId("review-stale-note");
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await waitFor(() => expect(viewer).toHaveTextContent("const area = width * height;"));
    expect(within(viewer).queryByRole("button", { name: /comments? on line/ })).toBeNull();
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(1);

    commentsHead = HEAD;
    fireEvent.click(within(note).getByRole("button", { name: "Re-open" }));
    await within(await waitFor(() => screen.getByTestId("file-viewer"))).findByRole("button", { name: "2 comments on line 15" });
    expect(calls(fetch, "/api/prs/comments")).toHaveLength(2);
    expect(screen.queryByTestId("review-stale-note")).toBeNull();
  });

  it("picking Description from deep in a diff opens it at the top", async () => {
    renderReview({ search: FILE_A });
    await waitFor(() => expect(screen.getByTestId("file-viewer")).toHaveTextContent("const area = width * height;"));
    const main = document.querySelector<HTMLElement>(".rv-main")!;
    // jsdom has no layout: stand in a real scroll offset.
    Object.defineProperty(main, "scrollTop", { value: 900, writable: true, configurable: true });
    fireEvent.click(descEntry());
    await waitFor(() => expect(desc()).toHaveTextContent("PR body text"));
    expect(main.scrollTop).toBe(0);
  });

  it("a late response for the previous PR never shows its files", async () => {
    let release!: () => void;
    const late = new Promise<void>((r) => (release = r));
    const fetch = renderReview({
      open: async (_url, init) => {
        const { number } = JSON.parse(String(init?.body)) as { number: number };
        if (number === 1) await late;
        return jsonResponse({ head: `head${number}`, base: "base" });
      },
    });
    await waitFor(() => expect(calls(fetch, "/api/prs/open")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("pr-switcher"));
    fireEvent.click(await waitFor(() => screen.getByTestId("pr-row-pavilio#2")));
    await loaded();
    // Settle the late answer itself rather than sleeping for a guessed interval.
    const lateAnswer = fetch.mock.results[fetch.mock.calls.findIndex(([u]) => String(u).includes("/api/prs/open"))].value as Promise<Response>;
    await act(async () => {
      release();
      await lateAnswer;
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(calls(fetch, "/api/git/changed").map(([u]) => u)).toEqual([expect.stringContaining("head=head2")]);
    expect(screen.getByTestId("search").textContent).toContain("pr=pavilio%232");
  });
  it("selecting a deleted file renders its diff without reading the file", async () => {
    const fetch = renderReview();
    await loaded();
    fireEvent.click(screen.getByTestId("ft-file-src/gone.ts"));
    const viewer = await waitFor(() => {
      const v = screen.getByTestId("file-viewer");
      expect(within(v).getByTestId("file-viewer-header")).toHaveTextContent("src/gone.ts");
      return v;
    });
    expect(within(viewer).getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
    expect(viewer).toHaveTextContent("three");
    expect(calls(fetch, "/api/git/file").filter(([u]) => String(u).includes("gone.ts"))).toHaveLength(0);
  });

  it("switcher closes on Escape and on an outside click", async () => {
    renderReview({ search: "?view=review" });
    const switcher = screen.getByTestId("pr-switcher");
    fireEvent.click(switcher);
    expect(screen.getByRole("dialog", { name: "Pick a pull request" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Pick a pull request" })).toBeNull();
    expect(switcher).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(switcher);
    const pop = screen.getByRole("dialog", { name: "Pick a pull request" });
    fireEvent.mouseDown(pop);
    expect(screen.getByRole("dialog", { name: "Pick a pull request" })).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Pick a pull request" })).toBeNull();
  });

  it("a failed changed-files listing has its own message and Retry", async () => {
    let fail = true;
    renderReview({ changed: () => (fail ? jsonResponse({ error: "boom" }, { status: 500 }) : jsonResponse(CHANGED)) });
    const alert = await waitFor(() => within(treeArea()).getByRole("alert"));
    expect(alert).toHaveTextContent("Couldn't load this PR's changes");
    expect(alert).not.toHaveTextContent("Couldn't fetch this PR's branch");
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await loaded();
    expect(within(treeArea()).queryByRole("alert")).toBeNull();
  });

  it("missing history says so and offers to fetch more instead of a plain Retry", async () => {
    let fail = true;
    const fetch = renderReview({
      changed: () => (fail ? jsonResponse({ error: "base and head have no merge base", code: "no-merge-base" }, { status: 400 }) : jsonResponse(CHANGED)),
    });
    const alert = await waitFor(() => within(treeArea()).getByRole("alert"));
    expect(alert).toHaveTextContent("This clone is missing history needed to compare");
    expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();
    fail = false;
    fireEvent.click(within(alert).getByTestId("review-fetch-history"));
    await loaded();
    // Re-opening the PR is what deepens a shallow clone.
    expect(calls(fetch, "/api/prs/open")).toHaveLength(2);
  });

  it("a whole-tree listing failure can be retried and resets on re-toggle", async () => {
    let fail = true;
    const fetch = renderReview({ tree: () => (fail ? jsonResponse({ error: "boom" }, { status: 500 }) : jsonResponse(TREE)) });
    await loaded();
    const box = () => within(treeArea()).getByRole("checkbox", { name: "Changed files only" });
    fireEvent.click(box());
    const status = await waitFor(() => within(treeArea()).getByText(/Couldn't list the repo/));
    expect(calls(fetch, "/api/git/tree")).toHaveLength(1);

    // Re-toggling clears the error and refetches.
    fireEvent.click(box());
    fireEvent.click(box());
    await waitFor(() => expect(calls(fetch, "/api/git/tree")).toHaveLength(2));
    await waitFor(() => within(treeArea()).getByText(/Couldn't list the repo/));

    fail = false;
    fireEvent.click(within(treeArea()).getByTestId("review-tree-retry"));
    await waitFor(() => expect(screen.getByTestId("ft-file-README.md")).toBeInTheDocument());
    expect(within(treeArea()).queryByText(/Couldn't list the repo/)).toBeNull();
    expect(status).not.toBeInTheDocument();
  });

  it("a changed file too large to read whole keeps its patch", async () => {
    renderReview({ search: FILE_A, file: () => jsonResponse({ error: "file too large", tooLarge: true, size: 9 * 1024 * 1024 }, { status: 413 }) });
    await loaded();
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    expect(within(viewer).getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
    expect(viewer).toHaveTextContent("const area = width * height;");
    expect(screen.getByTestId("review-code-note")).toHaveTextContent("too large to load");
    // A modified file can't be rebuilt from its hunks: never promise Code will show it.
    expect(screen.getByTestId("review-code-note")).not.toHaveTextContent(/Code mode shows/);
    expect(screen.getByTestId("review-code-note")).toHaveTextContent("Diff shows the changes");
    expect(screen.queryByText(/too large to display/)).toBeNull();
  });


  it("switcher shows unavailable repos and retries a failed list", async () => {
    let fail = true;
    renderReview({
      search: "?view=review",
      list: () =>
        fail
          ? jsonResponse({ error: "boom" }, { status: 500 })
          : jsonResponse({ prs: PRS, unavailable: [{ repo: "api", reason: "failed" }] }),
    });
    fireEvent.click(screen.getByTestId("pr-switcher"));
    const pop = screen.getByRole("dialog", { name: "Pick a pull request" });
    const alert = await within(pop).findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load pull requests");
    fail = false;
    fireEvent.click(within(alert).getByTestId("pr-switcher-retry"));
    await waitFor(() => expect(within(within(pop).getByRole("listbox")).getAllByRole("option")).toHaveLength(2));
    const lines = within(within(pop).getByRole("list", { name: "Unavailable repositories" })).getAllByRole("listitem");
    expect(lines.map((l) => l.textContent)).toEqual(["apiCouldn't load pull requestsRetry"]);
  });

  it("switcher list has one tab stop, arrow navigation and returns focus to its trigger", async () => {
    renderReview({ search: "?view=review&pr=pavilio%232" });
    const trigger = screen.getByTestId("pr-switcher");
    fireEvent.click(trigger);
    const pop = screen.getByRole("dialog", { name: "Pick a pull request" });
    const options = () => within(within(pop).getByRole("listbox")).getAllByRole("option");
    await waitFor(() => expect(options()).toHaveLength(2));
    // The open PR is the list's single tab stop.
    expect(options().map((o) => o.tabIndex)).toEqual([-1, 0]);
    options()[1].focus();
    fireEvent.keyDown(options()[1], { key: "Home" });
    expect(options()[0]).toHaveFocus();
    fireEvent.keyDown(options()[0], { key: "ArrowDown" });
    expect(options()[1]).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Pick a pull request" })).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    const again = await waitFor(() => within(screen.getByRole("listbox", { name: "Open pull requests" })).getAllByRole("option"));
    again[0].focus();
    fireEvent.keyDown(again[0], { key: "Enter" });
    expect(screen.getByTestId("search").textContent).toContain("pr=pavilio%231");
    expect(trigger).toHaveFocus();
  });

  it("switcher popover is pulled back inside a narrow Repos tab", async () => {
    const rect = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON() {} }) as DOMRect;
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("rt")) return rect(0, 600);
      // Hung off a trigger 300px in, 560px wide: 260px past the tab's edge until shifted.
      if (this.classList.contains("rv-sw-pop")) return rect(300 + (parseFloat(this.style.left) || 0), 560);
      return real.call(this);
    });
    renderReview({ search: "?view=review" });
    fireEvent.click(screen.getByTestId("pr-switcher"));
    const pop = screen.getByRole("dialog", { name: "Pick a pull request" });
    expect(pop.style.maxWidth).toBe("584px");
    // right edge 860 → 592 (600 minus the 8px gutter)
    expect(pop.style.left).toBe("-268px");
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockRestore();
  });
});

describe("ReviewView — search in the PR switcher", () => {
  const setStored = (filter: Partial<PrFilter>) =>
    writePreference(preferences.reposPrFilter, { preset: "all", author: null, repo: null, ...filter }, "pavilio");
  const stored = () => readPreference(preferences.reposPrFilter, "pavilio");
  const trigger = () => screen.getByTestId("pr-switcher");
  const popover = () => screen.queryByRole("dialog", { name: "Pick a pull request" });
  const bar = () => within(popover() as HTMLElement).getByRole("group", { name: "Filter pull requests" });
  const field = () => within(bar()).getByRole("textbox", { name: "Search pull requests" });
  const type = (value: string) => fireEvent.change(field(), { target: { value } });
  const clear = () => within(bar()).queryByRole("button", { name: "Clear search" });
  const chip = (name: RegExp) => within(bar()).getByRole("button", { name });
  const repoSelect = () => within(bar()).queryByRole("combobox", { name: "Repository" }) as HTMLSelectElement;
  const rows = () => [...(popover() as HTMLElement).querySelectorAll<HTMLElement>(".pr-list [role=option]")];
  const rowNumbers = () => rows().map((r) => r.getAttribute("data-number"));
  const marks = (el: HTMLElement) => [...el.querySelectorAll("mark")].map((m) => m.textContent);
  const empty = () => within(popover() as HTMLElement).getByTestId("pr-switcher-empty");
  const pressEscape = () => fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
  const openedPr = () => new URLSearchParams(screen.getByTestId("search").textContent ?? "").get("pr");

  /** The shop's PRs under All, any author, any repo, with the switcher open. */
  const openShop = async (setup: Setup = {}, filter: Partial<PrFilter> = {}) => {
    setStored(filter);
    renderReview({ search: "?view=review", prs: SHOP, repos: SHOP_REPOS, ...setup });
    fireEvent.click(trigger());
    await waitFor(() => expect(within(popover() as HTMLElement).queryByText("Loading pull requests…")).toBeNull());
  };

  it("switcher opens with an empty focused search field and the repo select", async () => {
    await openShop();
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute("placeholder", "Number, title or branch");
    expect(field().parentElement?.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect([...bar().querySelectorAll("input, button, select")].map((c) => c.getAttribute("aria-label") ?? c.textContent)).toEqual([
      "Search pull requests",
      "Mine1",
      "Review requested1",
      "All4",
      "Repository",
      "Author",
    ]);
    expect([...repoSelect().options].map((o) => o.textContent)).toEqual(["Any repo", "shop-web", "shop-api", "shop-infra"]);
    expect(repoSelect()).not.toHaveClass("border-(--accent)");

    fireEvent.change(repoSelect(), { target: { value: "shop-web" } });
    expect(repoSelect()).toHaveClass("border-(--accent)");
    expect(rowNumbers()).toEqual(["251", "249"]);
    expect(stored()).toEqual({ preset: "all", author: null, repo: "shop-web" });
  });

  it("switcher has no repo select in a project with one repo", async () => {
    await openShop({ repos: linked("shop-web") });
    expect(rows()).toHaveLength(4);
    expect(repoSelect()).toBeNull();
  });

  it("switcher search narrows and marks the rows", async () => {
    await openShop();
    expect(clear()).toBeNull();
    type("24");
    expect(rowNumbers()).toEqual(["87", "244", "249"]);
    expect(rows().map(marks)).toEqual([["24"], ["24"], ["24"]]);
    expect(chip(/^Mine/)).toHaveTextContent("Mine0");
    expect(chip(/^All/)).toHaveTextContent("All3");
    // The row Enter opens is accented.
    expect(rows().map((r) => r.classList.contains("shadow-[inset_3px_0_0_var(--accent)]"))).toEqual([true, false, false]);
    type("244");
    expect(rowNumbers()).toEqual(["244", "87"]);
    type("#244");
    expect(rowNumbers()).toEqual(["244"]);

    // The branch shows only when the title has no match.
    type("shop-318");
    expect(rowNumbers()).toEqual(["251", "244"]);
    expect(rows().map(marks)).toEqual([["SHOP-318"], ["SHOP-318"]]);
    expect(rows()[0]).toHaveTextContent("feature/SHOP-318-cart-merge");
    expect(rows()[1]).not.toHaveTextContent("feature/SHOP-318-guest-cart");

    fireEvent.click(clear() as HTMLElement);
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    expect(rows()).toHaveLength(4);
  });

  it("arrow down in the switcher's field reaches the first row", async () => {
    // The open PR, not the first row, is the list's tab stop.
    await openShop({ search: "?view=review&pr=shop-api%23244" });
    expect(rows().map((r) => r.tabIndex)).toEqual([-1, -1, 0, -1]);
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(rows()[0]).toHaveFocus();
  });

  it("Enter in the switcher opens the first result and closes it", async () => {
    await openShop();
    for (const value of ["", "   ", "9999"]) {
      type(value);
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(popover(), value).toBeInTheDocument();
      expect(openedPr(), value).toBeNull();
    }
    type("244");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(popover()).toBeNull();
    expect(openedPr()).toBe("shop-api#244");
    expect(trigger()).toHaveFocus();
  });

  it("Enter opens nothing while an error stands in for the rows", async () => {
    let fail = false;
    await openShop({
      list: () =>
        fail ? jsonResponse({ error: "boom" }, { status: 500 }) : jsonResponse({ prs: SHOP, unavailable: [{ repo: "shop-infra", reason: "failed" }] }),
    });
    type("244");
    expect(rows()).toHaveLength(2);
    // The list keeps its cached PRs behind the error.
    fail = true;
    fireEvent.click(screen.getByTestId("pr-switcher-retry-shop-infra"));
    await within(popover() as HTMLElement).findByRole("alert");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(popover()).toBeInTheDocument();
    expect(openedPr()).toBeNull();
  });

  it("first Esc clears the switcher search, second closes it", async () => {
    await openShop();
    type("244");
    // Esc that only cancels an IME composition is neither.
    fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
    expect(field()).toHaveValue("244");
    // Safari's shape of the same press.
    fireEvent.keyDown(field(), { key: "Escape", keyCode: 229 });
    expect(field()).toHaveValue("244");
    pressEscape();
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    expect(rows()).toHaveLength(4);
    pressEscape();
    expect(popover()).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("Esc from a row clears the switcher search before it closes", async () => {
    await openShop();
    type("244");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(rows()[0]).toHaveFocus();
    pressEscape();
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    pressEscape();
    expect(popover()).toBeNull();
  });

  it("Esc in the review closes the switcher and leaves focus alone", async () => {
    await openShop({ search: "?view=review&pr=shop-api%23244" });
    type("244");
    const entry = await waitFor(descEntry);
    act(() => entry.focus());
    fireEvent.keyDown(entry, { key: "Escape" });
    expect(popover()).toBeNull();
    expect(entry).toHaveFocus();

    // The review's own handler may move focus before the press gets to the switcher.
    fireEvent.click(trigger());
    type("244");
    act(() => entry.focus());
    const moveFocus = () => field().focus();
    entry.addEventListener("keydown", moveFocus);
    fireEvent.keyDown(entry, { key: "Escape" });
    entry.removeEventListener("keydown", moveFocus);
    expect(popover()).toBeNull();
  });

  it("Esc with nothing focused clears the switcher search before it closes", async () => {
    await openShop();
    type("244");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(popover()).toBeNull();
    expect(trigger()).toHaveFocus();
  });

  it("the switcher's mounted status region announces the empty state without its action", async () => {
    await openShop({}, { preset: "mine" });
    const status = within(popover() as HTMLElement).getByRole("status");
    expect(status).toBeEmptyDOMElement();
    type("244");
    expect(within(popover() as HTMLElement).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(/^No open pull requests match\. 2 outside this filter\.$/);
    expect(within(status).queryByRole("button")).toBeNull();
    type("251");
    expect(within(popover() as HTMLElement).getByRole("status")).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });

  it("reopening the switcher starts with an empty search", async () => {
    await openShop({}, { repo: "shop-api" });
    const closes: (() => void)[] = [
      () => fireEvent.click(trigger()),
      () => fireEvent.mouseDown(document.body),
      () => fireEvent.click(rows()[0]),
      () => fireEvent.keyDown(field(), { key: "Enter" }),
    ];
    for (const close of closes) {
      type("244");
      close();
      expect(popover()).toBeNull();
      fireEvent.click(trigger());
      expect(field()).toHaveValue("");
      expect(field()).toHaveFocus();
      // The repo is remembered, the text is not.
      expect(repoSelect()).toHaveValue("shop-api");
      expect(rowNumbers()).toEqual(["244"]);
    }
  });

  it("switcher offers the matches outside the filter", async () => {
    await openShop({}, { preset: "mine", author: ME, repo: "shop-web" });
    type("244");
    expect(empty()).toHaveTextContent(/^No open pull requests match\. 2 outside this filter\. Show them$/);
    fireEvent.click(within(empty()).getByRole("button", { name: "Show them" }));
    expect(stored()).toEqual({ preset: "all", author: null, repo: null });
    expect(field()).toHaveValue("244");
    expect(field()).toHaveFocus();
    expect(rowNumbers()).toEqual(["244", "87"]);

    fireEvent.click(chip(/^Mine/));
    type("shop-402");
    expect(empty()).toHaveTextContent(/^No open pull requests match\. 1 outside this filter\. Show it$/);
  });

  it("switcher offers Clear search and Show all", async () => {
    await openShop({ prs: SHOP.filter((p) => p.repo !== "shop-api") }, { repo: "shop-api" });
    expect(empty()).toHaveTextContent(/^No open pull requests match\. Show all$/);
    type("9999");
    expect(empty()).toHaveTextContent(/^No open pull requests match\. Clear search$/);
    fireEvent.click(within(empty()).getByRole("button", { name: "Clear search" }));
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
    fireEvent.click(within(empty()).getByRole("button", { name: "Show all" }));
    expect(stored()).toEqual({ preset: "all", author: null, repo: null });
    expect(popover()).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
  });
});

// A changed Markdown file, and the repo's README (unchanged, reached through the whole-repo tree).
const GUIDE = "docs/guide.md";
const GUIDE_CONTENT = ["# Guide", "", "Read me first.<!-- a hidden note -->", "", "See [setup](setup.md).", "", "![logo](img/logo.png)"].join("\n");
const GUIDE_DIFF = [
  "diff --git a/docs/guide.md b/docs/guide.md",
  "--- a/docs/guide.md",
  "+++ b/docs/guide.md",
  "@@ -1,5 +1,5 @@",
  " # Guide",
  " ",
  "-Read me.",
  "+Read me first.<!-- a hidden note -->",
  " ",
  " See [setup](setup.md).",
].join("\n");
const MD_CHANGED = [...CHANGED, { path: GUIDE, status: "M", add: 1, del: 1 }];
const README_CONTENT = "# Pavilio\n\nThe panel.";
const mdFile = (url: string) => text(url.includes("guide.md") ? GUIDE_CONTENT : url.includes("README.md") ? README_CONTENT : CONTENT);
const mdDiff = (url: string) => text(url.includes("guide.md") ? GUIDE_DIFF : url.includes("gone.ts") ? GONE_DIFF : DIFF);
const GUIDE_URL = `?view=review&pr=pavilio%231&file=${encodeURIComponent(GUIDE)}`;
const renderMd = (setup: Setup = {}) => renderReview({ search: GUIDE_URL, changed: () => jsonResponse(MD_CHANGED), file: mdFile, diffRef: mdDiff, ...setup });
const fileKey = (path: string) => `${prSpeechKey("pavilio", PRS[0])}/f/${path}`;
const toCode = async () => {
  const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
  await waitFor(() => expect(viewer).toHaveTextContent("Read me first."));
  fireEvent.click(within(viewer).getByRole("button", { name: "Code" }));
  return viewer;
};

describe("ReviewView — a Markdown file in Code mode", () => {
  it("is rendered by default, Rendered pressed", async () => {
    renderMd();
    const viewer = await toCode();
    const rendered = within(viewer).getByTestId("review-md-rendered");
    expect(within(rendered).getByRole("heading", { name: "Guide" })).toBeInTheDocument();
    // Raw HTML (comments included) never renders.
    expect(rendered).not.toHaveTextContent("a hidden note");
    expect(within(viewer).getByTestId("review-md-toggle-rendered")).toHaveAttribute("aria-pressed", "true");
    expect(within(viewer).getByTestId("review-md-toggle-source")).toHaveAttribute("aria-pressed", "false");
    expect(viewer.querySelector("table")).toBeNull();
  });

  it("Play reads the file under the PR's key, as it renders", async () => {
    renderMd();
    const viewer = await toCode();
    fireEvent.click(within(viewer).getByTestId("review-md-play"));
    expect(speech.speakDocument).toHaveBeenCalledWith({
      key: fileKey(GUIDE),
      text: ["# Guide", "", "Read me first.", "", "See [setup](setup.md).", "", "![logo](img/logo.png)"].join("\n"),
    });
  });

  it("resolves relative links against the file at the PR head on GitHub", async () => {
    renderMd();
    const viewer = await toCode();
    expect(within(viewer).getByRole("link", { name: "setup" })).toHaveAttribute(
      "href",
      `https://github.com/gmotyl/pavilio/blob/${HEAD}/docs/setup.md`,
    );
    // Images load from the raw file, not GitHub's HTML page for it.
    expect(within(viewer).getByRole("img", { name: "logo" })).toHaveAttribute("src", `https://github.com/gmotyl/pavilio/raw/${HEAD}/docs/img/logo.png`);
  });

  it("GitLab markdown relative links use -/blob and -/raw", async () => {
    const MR = "https://gitlab.example.com/grp/sub/pavilio/-/merge_requests/1";
    renderMd({ prs: [pr({ number: 1, author: ME, forge: "gitlab", url: MR })] });
    const viewer = await toCode();
    expect(within(viewer).getByRole("link", { name: "setup" })).toHaveAttribute(
      "href",
      `https://gitlab.example.com/grp/sub/pavilio/-/blob/${HEAD}/docs/setup.md`,
    );
    expect(within(viewer).getByRole("img", { name: "logo" })).toHaveAttribute(
      "src",
      `https://gitlab.example.com/grp/sub/pavilio/-/raw/${HEAD}/docs/img/logo.png`,
    );
  });

  it("Source carries the count of the comments it shows", async () => {
    renderMd({ comments: () => jsonResponse([comment({ id: 9, path: GUIDE, line: 3 }), comment({ id: 10, replyTo: 9, path: GUIDE, line: 3 })]) });
    const viewer = await toCode();
    const source = await waitFor(() => {
      const el = within(viewer).getByTestId("review-md-toggle-source");
      expect(el).toHaveAccessibleName("Source, 2 comments");
      return el;
    });
    expect(source).toHaveTextContent("Source 💬2");
  });

  it("Source carries no count without comments", async () => {
    renderMd();
    const viewer = await toCode();
    expect(within(viewer).getByTestId("review-md-toggle-source")).toHaveAccessibleName("Source");
  });

  it("a file of frontmatter and comments only has nothing to render", async () => {
    renderMd({ search: "?view=review&pr=pavilio%231&file=README.md", file: (url: string) => (url.includes("README.md") ? text("---\na: 1\n---\n<!-- x -->\n") : mdFile(url)) });
    expect(await screen.findByTestId("review-md-rendered")).toHaveTextContent("Nothing to render.");
  });

  it("Source shows the line table with its comment markers", async () => {
    renderMd({ comments: () => jsonResponse([comment({ id: 9, path: GUIDE, line: 3 })]) });
    const viewer = await toCode();
    fireEvent.click(within(viewer).getByTestId("review-md-toggle-source"));
    expect(within(viewer).queryByTestId("review-md-rendered")).toBeNull();
    expect(within(viewer).getByTestId("review-md-toggle-source")).toHaveAttribute("aria-pressed", "true");
    expect(viewer.querySelector('tr[data-line="1"]')).toHaveTextContent("# Guide");
    expect(await within(viewer).findByRole("button", { name: "1 comment on line 3" })).toBeInTheDocument();
  });

  it("Diff mode is unchanged", async () => {
    renderMd();
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    await waitFor(() => expect(viewer).toHaveTextContent("Read me first."));
    expect(within(viewer).getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
    expect(within(viewer).queryByTestId("review-md-rendered")).toBeNull();
    expect(within(viewer).queryByTestId("review-md-toggle-rendered")).toBeNull();
    expect(viewer.querySelector('tr[data-line="3"]')).toBeInTheDocument();
  });

  it("a link to a line opens Source at that line", async () => {
    renderMd({ search: "?view=review&pr=pavilio%231&file=README.md&line=3" });
    await waitFor(() => expect(screen.getByTestId("review-md-toggle-source")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByTestId("review-md-rendered")).toBeNull();
    expect(document.querySelector('tr[data-line="3"]')).toHaveTextContent("The panel.");
  });

  it("an unchanged Markdown file opens rendered", async () => {
    renderMd({ search: "?view=review&pr=pavilio%231&file=README.md" });
    const rendered = await screen.findByTestId("review-md-rendered");
    expect(within(rendered).getByRole("heading", { name: "Pavilio" })).toBeInTheDocument();
  });

  it("a non-Markdown file in Code mode keeps the table and no toggle", async () => {
    renderMd({ search: FILE_A });
    const viewer = await waitFor(() => screen.getByTestId("file-viewer"));
    fireEvent.click(within(viewer).getByRole("button", { name: "Code" }));
    await waitFor(() => expect(viewer.querySelector('tr[data-line="40"]')).toBeInTheDocument());
    expect(within(viewer).queryByTestId("review-md-rendered")).toBeNull();
    expect(within(viewer).queryByTestId("review-md-toggle-source")).toBeNull();
  });

  it("a Markdown file too large to read whole shows the note instead of rendering", async () => {
    renderMd({
      file: (url: string) => (url.includes("guide.md") ? jsonResponse({ error: "file too large", tooLarge: true, size: 9e6 }, { status: 413 }) : mdFile(url)),
    });
    const viewer = await toCode();
    const rendered = within(viewer).getByTestId("review-md-rendered");
    expect(within(rendered).queryByRole("heading")).toBeNull();
    // Said once, above the viewer, not again inside the card.
    expect(screen.getAllByText(/too large to load/)).toHaveLength(1);
  });

  it("leaving the file leaves its speech to the host", async () => {
    renderMd();
    const viewer = await toCode();
    fireEvent.click(within(viewer).getByTestId("review-md-play"));
    expect(speech.speakDocument).toHaveBeenCalledWith(expect.objectContaining({ key: fileKey(GUIDE) }));
    speech.stopDocument.mockClear();
    if (!screen.queryByTestId("ft-file-src/a.ts")) fireEvent.click(screen.getByTestId("ft-dir-src"));
    fireEvent.click(screen.getByTestId("ft-file-src/a.ts"));
    // The Markdown file's toolbar is gone with it; its run is not the toolbar's to stop.
    await waitFor(() => expect(screen.queryByTestId("review-md-play")).toBeNull());
    expect(speech.stopDocument).not.toHaveBeenCalledWith(fileKey(GUIDE));
  });

  it("another file opens Rendered again", async () => {
    renderMd({ search: "?view=review&pr=pavilio%231&file=README.md" });
    await screen.findByTestId("review-md-rendered");
    fireEvent.click(screen.getByTestId("review-md-toggle-source"));
    expect(screen.queryByTestId("review-md-rendered")).toBeNull();
    if (!screen.queryByTestId(`ft-file-${GUIDE}`)) fireEvent.click(screen.getByTestId("ft-dir-docs"));
    fireEvent.click(screen.getByTestId(`ft-file-${GUIDE}`));
    await toCode();
    expect(screen.getByTestId("review-md-toggle-rendered")).toHaveAttribute("aria-pressed", "true");
  });
});
