import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch } from "../../../test-utils";
import { preferences, type PrFilter, type TerminalLauncher } from "../../../preferences/declarations";
import { readPreference, writePreference } from "../../../preferences/store";
import { BLOCKED_TEXT, NO_LAUNCHER_TEXT } from "../../projects/useProjectLauncher";
import { explainRunLine } from "../../projects/runPrompt";
import { startTaskRun } from "../../projects/startTaskRun";
import { refreshFileIndex } from "../../explorer/useFileIndex";
import { __resetExplainingForTests, EXPLAIN_TIMEOUT_MS } from "../explainingStore";
import ReposTab from "../ReposTab";
import type { PrsResponse } from "../usePrs";
import { linked, ME, PRS, pr, SHOP, SHOP_REPOS } from "./prFixtures";
import { queryWrapper } from "../../../test-support/queryWrapper";

/** The cache the latest render reads from, so a test can refresh the file index in it. */
let renderedClient: QueryClient | undefined;

/** The PRs view reads the file index from the query cache: each render gets a fresh one. */
const render = (ui: ReactElement) => {
  const { client, wrapper } = queryWrapper();
  renderedClient = client;
  return renderUi(ui, { wrapper });
};

// Opening a PR mounts the Review view; its description needs the speech host (PrDescription.test).
vi.mock("../PrDescription", () => ({ default: () => null }));

vi.mock("../../realtime/useWebSocket", () => ({
  useWebSocket: () => ({ lastMessage: null }),
}));
vi.mock("../../projects/startTaskRun", () => ({
  startTaskRun: vi.fn(async () => "new-1"),
}));
// The drawer shows the new terminal, so a launch leaves the URL where it was.
vi.mock("../../terminal/useTerminalDrawer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalDrawer")>()),
  useTerminalDrawerVisible: () => true,
}));
vi.mock("../../terminal/useTerminalSessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../terminal/useTerminalSessions")>()),
  dispatchTerminalFocus: vi.fn(),
}));

const CLAUDE: TerminalLauncher = { name: "claude", command: "claude", runLoop: "/goal {prompt}" };
// Not a shipped name, so its stored whole line is read as one: never ready.
const WHOLE_LINE: TerminalLauncher = { name: "mine", command: "claude", runLoop: 'claude "/goal {prompt}"' };
// A blank run loop is not offered for runs at all.
const NO_RUN_LOOP: TerminalLauncher = { name: "shell", command: "bash", runLoop: "" };

const REPOS = [{ name: "pavilio", path: "/root/git/prv/pavilio", present: true }];

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

function renderPrs(
  body: PrsResponse = { prs: PRS, unavailable: [] },
  project = "pavilio",
  search = "?view=prs",
  // Read on every index fetch, so a test can add a story and call `refreshFileIndex`.
  files: (string | { relativePath: string; archived?: boolean; modified?: number })[] = [],
  repos = REPOS,
) {
  stubFetch({
    "/api/prs": body,
    "/api/files/index": () =>
      jsonResponse(files.map((f) => ({ modified: 1, ...(typeof f === "string" ? { relativePath: f } : f) }))),
  });
  return render(
    <MemoryRouter initialEntries={[`/project/${project}/repos${search}`]}>
      <Routes>
        <Route path="/project/:name/qa" element={<Where />} />
        <Route
          path="/project/:name/:section"
          element={
            <>
              <ReposTab project={project} repos={repos} />
              <Search />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const filterRow = () => screen.getByRole("group", { name: "Filter pull requests" });
const chip = (name: RegExp) => within(filterRow()).getByRole("button", { name });
const rows = () => within(screen.getByRole("listbox", { name: "Open pull requests" })).getAllByRole("option");
const rowNumbers = () => rows().map((r) => r.getAttribute("data-number"));

beforeEach(() => {
  writePreference(preferences.reposPrFilter, { preset: "all", author: null, repo: null }, "pavilio");
  writePreference(preferences.terminalLaunchers, [CLAUDE]);
  writePreference(preferences.storyLanguage, "en");
  for (const p of ["pavilio", "demo-app"]) {
    writePreference(preferences.projectLanguage, null, p);
    writePreference(preferences.projectRunAgents, {}, p);
  }
  vi.mocked(startTaskRun).mockClear();
  __resetExplainingForTests();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const prsCalls = () => (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([u]) => String(u).startsWith("/api/prs?"));

describe("PrsView", () => {
  it("filter row shows preset chips with counts, author select and the remembered note", async () => {
    renderPrs();
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(chip(/^Mine/)).toHaveTextContent("Mine2");
    expect(chip(/^Review requested/)).toHaveTextContent("Review requested3");
    expect(chip(/^All/)).toHaveTextContent("All6");
    expect(chip(/^All/)).toHaveAttribute("aria-pressed", "true");
    expect(chip(/^Mine/)).toHaveAttribute("aria-pressed", "false");

    const author = within(filterRow()).getByRole("combobox", { name: "Author" });
    expect(author).toHaveValue("");
    expect(within(author).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Any author",
      "anna",
      "bob",
      `you (${ME})`,
    ]);
    expect(within(filterRow()).getByText("Remembered for pavilio")).toBeInTheDocument();
  });

  it("author select labels each forge's viewer as you (login)", async () => {
    renderPrs({
      prs: [
        pr({ number: 1, author: "greg", viewer: "greg" }),
        pr({ number: 2, author: "gl-greg", viewer: "gl-greg", forge: "gitlab" }),
        pr({ number: 3, author: "anna", viewer: "greg" }),
      ],
      unavailable: [],
    });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const author = within(filterRow()).getByRole("combobox", { name: "Author" });
    expect(within(author).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Any author",
      "anna",
      "you (gl-greg)",
      "you (greg)",
    ]);
  });

  it("an empty project that already loaded keeps saying so during a revalidate", async () => {
    renderPrs({ prs: [], unavailable: [] });
    expect(await screen.findByText("No open pull requests.")).toBeInTheDocument();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    let release!: (r: Response) => void;
    stubFetch({
      "/api/prs": () => new Promise<Response>((r) => { release = r; }),
      "/api/files/index": () => jsonResponse([]),
    });
    fireEvent.click(screen.getByTestId("repos-view-code"));
    fireEvent.click(screen.getByTestId("repos-view-prs"));
    await waitFor(() => expect(release).toBeDefined());
    expect(screen.queryByText("Loading pull requests…")).toBeNull();
    expect(screen.getByText("No open pull requests.")).toBeInTheDocument();
    release(jsonResponse({ prs: [], unavailable: [] }));
  });

  it("row shows icon, title, repo, number, author, updated, badge and checks", async () => {
    const recent = new Date(Date.now() - 12 * 60_000).toISOString();
    renderPrs({
      prs: [
        pr({ number: 7, title: "feat: mine", author: ME, isDraft: true, checks: "running", updatedAt: recent }),
        pr({ number: 8, title: "fix: theirs", reviewers: [ME], checks: "pass" }),
        pr({ number: 9, reviewDecision: "approved", checks: "fail" }),
        pr({ number: 10, reviewDecision: "changes" }),
        pr({ number: 11, reviewDecision: "required" }),
      ],
      unavailable: [],
    });
    await waitFor(() => expect(rows()).toHaveLength(5));
    const [draft, asked, approved, changes, required] = rows();

    expect(draft.querySelector(".pr-ic")).toHaveClass("pr-ic-draft");
    expect(asked.querySelector(".pr-ic")).not.toHaveClass("pr-ic-draft");
    expect(within(draft).getByText("feat: mine")).toHaveClass("pr-tt");
    expect(within(draft).getByText("pavilio")).toHaveClass("pr-repo");
    expect(within(draft).getByText("#7")).toBeInTheDocument();
    expect(within(draft).getByTitle(ME)).toHaveClass("pr-av");
    expect(within(draft).getByText("you")).toBeInTheDocument();
    expect(within(draft).getByText("updated 12 min ago")).toBeInTheDocument();
    expect(within(draft).getByText("Draft")).toHaveClass("pr-badge");
    expect(within(draft).getByLabelText("Checks running")).toHaveTextContent("●");

    expect(within(asked).getByText("anna")).toBeInTheDocument();
    expect(within(asked).getByText("Your review requested")).toBeInTheDocument();
    expect(within(asked).getByLabelText("Checks passed")).toHaveTextContent("✓");
    expect(within(approved).getByText("Approved")).toBeInTheDocument();
    expect(within(approved).getByLabelText("Checks failing")).toHaveTextContent("✕");
    expect(within(changes).getByText("Changes requested")).toBeInTheDocument();
    expect(within(changes).queryByLabelText(/^Checks/)).toBeNull();
    expect(within(required).getByText("Review required")).toBeInTheDocument();
  });

  it("changing the filter persists it for the project", async () => {
    renderPrs();
    await waitFor(() => expect(rows()).toHaveLength(6));

    fireEvent.click(chip(/^Review requested/));
    expect(readPreference(preferences.reposPrFilter, "pavilio")).toEqual({ preset: "review", author: null, repo: null });
    expect(rowNumbers()).toEqual(["3", "4", "5"]);

    fireEvent.change(within(filterRow()).getByRole("combobox", { name: "Author" }), { target: { value: "anna" } });
    expect(readPreference(preferences.reposPrFilter, "pavilio")).toEqual({ preset: "review", author: "anna", repo: null });
    expect(rowNumbers()).toEqual(["3", "4"]);
    expect(readPreference(preferences.reposPrFilter, "other")).toEqual({ preset: "review", author: null, repo: null });
  });

  it("opening a row switches to Review with the PR in the URL", async () => {
    const first = renderPrs();
    await waitFor(() => expect(rows()).toHaveLength(6));
    fireEvent.click(rows()[2]);
    const search = new URLSearchParams(screen.getByTestId("search").textContent ?? "");
    expect(search.get("view")).toBe("review");
    expect(search.get("pr")).toBe("pavilio#3");
    first.unmount();

    renderPrs();
    await waitFor(() => expect(rows()).toHaveLength(6));
    fireEvent.keyDown(rows()[4], { key: "Enter" });
    expect(new URLSearchParams(screen.getByTestId("search").textContent ?? "").get("pr")).toBe("pavilio#5");
  });

  it("list uses a roving tabindex with arrow, Home and End navigation", async () => {
    renderPrs();
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(rows().map((r) => r.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);

    rows()[0].focus();
    fireEvent.keyDown(rows()[0], { key: "ArrowDown" });
    expect(rows()[1]).toHaveFocus();
    expect(rows().map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1, -1, -1]);
    fireEvent.keyDown(rows()[1], { key: "End" });
    expect(rows()[5]).toHaveFocus();
    fireEvent.keyDown(rows()[5], { key: "ArrowDown" });
    expect(rows()[5]).toHaveFocus();
    fireEvent.keyDown(rows()[5], { key: "ArrowUp" });
    expect(rows()[4]).toHaveFocus();
    fireEvent.keyDown(rows()[4], { key: "Home" });
    expect(rows()[0]).toHaveFocus();
    const firstNumber = rows()[0].getAttribute("data-number");
    fireEvent.keyDown(rows()[0], { key: "Enter" });
    expect(new URLSearchParams(screen.getByTestId("search").textContent ?? "").get("pr")).toBe(`pavilio#${firstNumber}`);
  });

  it("no open pull requests at all says so without Show all", async () => {
    writePreference(preferences.reposPrFilter, { preset: "mine", author: null, repo: null }, "pavilio");
    renderPrs({ prs: [], unavailable: [] });
    expect(await screen.findByText("No open pull requests.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
  });

  it("empty match offers Show all", async () => {
    writePreference(preferences.reposPrFilter, { preset: "mine", author: "bob", repo: null }, "pavilio");
    renderPrs();
    const empty = await screen.findByText("No open pull requests match.");
    fireEvent.click(within(empty.parentElement as HTMLElement).getByRole("button", { name: "Show all" }));
    expect(readPreference(preferences.reposPrFilter, "pavilio")).toEqual({ preset: "all", author: null, repo: null });
    expect(rows()).toHaveLength(6);
  });

  it("unavailable repos render their resting lines", async () => {
    renderPrs({
        prs: [pr({ number: 1 })],
        unavailable: [
          { repo: "notes", reason: "unknown-forge", host: "git.example.org" },
          { repo: "tools", reason: "gh-missing" },
          { repo: "site", reason: "gh-unauthenticated" },
          { repo: "api", reason: "failed" },
        ],
    });
    const fetch = globalThis.fetch as unknown as { mock: { calls: unknown[] } };
    await waitFor(() => expect(rows()).toHaveLength(1));
    const lines = within(screen.getByRole("list", { name: "Unavailable repositories" })).getAllByRole("listitem");
    expect(lines.map((l) => l.textContent)).toEqual([
      "notesUnknown forge for git.example.org — run glab auth login --hostname git.example.org or set forge in repos.json",
      "toolsgh is not installed",
      "siteRun gh auth login",
      "apiCouldn't load pull requestsRetry",
    ]);
    const before = fetch.mock.calls.length;
    fireEvent.click(within(lines[3]).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetch.mock.calls.length).toBe(before + 1));
  });

  describe("GitHub and GitLab", () => {
    const GITLAB_URL = "https://gitlab.example.com/web/shop-web/-/merge_requests/244";
    const mixed = (): PrsResponse => ({
      // The server sorts by last update, newest first, across forges.
      prs: [
        pr({ number: 244, repo: "shop-web", forge: "gitlab", url: GITLAB_URL, updatedAt: "2026-11-22T12:00:00Z" }),
        pr({ number: 244, updatedAt: "2026-11-22T11:00:00Z" }),
        pr({ number: 1881, repo: "monorepo", forge: "gitlab", url: "https://gitlab.com/g/monorepo/-/merge_requests/1881", updatedAt: "2026-11-22T09:00:00Z" }),
      ],
      unavailable: [],
    });
    const restingLine = async (entry: PrsResponse["unavailable"][number]) => {
      renderPrs({ prs: [pr({ number: 1 })], unavailable: [entry] });
      await waitFor(() => expect(rows()).toHaveLength(1));
      const [line] = within(screen.getByRole("list", { name: "Unavailable repositories" })).getAllByRole("listitem");
      return line;
    };

    it("lists GitHub and GitLab rows together newest first", async () => {
      renderPrs(mixed());
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(rows().map((r) => r.getAttribute("data-testid"))).toEqual([
        "pr-row-shop-web#244",
        "pr-row-pavilio#244",
        "pr-row-monorepo#1881",
      ]);
    });

    it("GitHub row shows #n and GitLab row shows !n", async () => {
      renderPrs(mixed());
      await waitFor(() => expect(rows()).toHaveLength(3));
      const [gl, gh, gl2] = rows();
      expect(within(gl).getByText("!244")).toBeInTheDocument();
      expect(within(gl).queryByText("#244")).toBeNull();
      expect(within(gh).getByText("#244")).toBeInTheDocument();
      expect(within(gh).queryByText("!244")).toBeNull();
      expect(within(gl2).getByText("!1881")).toBeInTheDocument();
    });

    it("GitLab row offers Review and Explain", async () => {
      renderPrs({ ...mixed(), prs: [mixed().prs[0]] });
      await waitFor(() => expect(rows()).toHaveLength(1));
      await waitFor(() => expect(screen.queryAllByTitle("Loading stories…")).toHaveLength(0));
      const [gl] = rows();
      expect(await within(gl).findByRole("button", { name: "Explain" })).toBeEnabled();
      // Review: opening the row switches to the Review view with the MR in the URL.
      fireEvent.click(gl);
      const search = new URLSearchParams(screen.getByTestId("search").textContent ?? "");
      expect(search.get("view")).toBe("review");
      expect(search.get("pr")).toBe("shop-web#244");
    });

    it("unknown forge resting line names the host and both fixes", async () => {
      const line = await restingLine({ repo: "legacy-cms", reason: "unknown-forge", host: "git.example.org" });
      expect(line).toHaveTextContent(
        "legacy-cmsUnknown forge for git.example.org — run glab auth login --hostname git.example.org or set forge in repos.json",
      );
      expect([...line.querySelectorAll("code")].map((c) => c.textContent)).toEqual([
        "git.example.org",
        "glab auth login --hostname git.example.org",
        "forge",
      ]);
      expect(line).not.toHaveTextContent("No GitHub remote");
    });

    it("a host-less unknown forge resting line asks to fix the origin remote", async () => {
      // No usable origin: the resolver gives up before the forge override, so the fix is the remote.
      const line = await restingLine({ repo: "scratch", reason: "unknown-forge" });
      expect(line).toHaveTextContent("scratchNo usable origin remote — add or fix it");
      expect(line.querySelector("code")).toHaveTextContent(/^origin$/);
      expect(line).not.toHaveTextContent("repos.json");
    });

    it("glab unauthenticated resting line names the host", async () => {
      const line = await restingLine({ repo: "monorepo", reason: "glab-unauthenticated", host: "gitlab.example.com" });
      expect(line).toHaveTextContent("monorepoRun glab auth login --hostname gitlab.example.com");
      expect(line.querySelector("code")).toHaveTextContent("glab auth login --hostname gitlab.example.com");
    });

    it("glab missing resting line", async () => {
      const line = await restingLine({ repo: "tools", reason: "glab-missing" });
      expect(line).toHaveTextContent("toolsglab is not installed");
      expect(line.querySelector("code")).toHaveTextContent(/^glab$/);
    });

    it("identity note names the forge with an unknown viewer", async () => {
      const body = mixed();
      body.prs = body.prs.map((p) => (p.forge === "gitlab" ? { ...p, viewer: "" } : p));
      renderPrs(body);
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(screen.getByTestId("prs-identity-unknown")).toHaveTextContent(
        "Couldn't tell who you are on GitLab, so Mine and Review requested are unavailable.",
      );
    });

    it("identity note gets one line per unknown forge", async () => {
      renderPrs({ prs: PRS.map((p, i) => ({ ...p, forge: i % 2 ? "gitlab" : "github", viewer: "" })), unavailable: [] });
      await waitFor(() => expect(rows()).toHaveLength(6));
      const lines = within(screen.getByTestId("prs-identity-unknown")).getAllByRole("status");
      expect(lines.map((l) => l.textContent)).toEqual([
        "Couldn't tell who you are on GitHub, so Mine and Review requested are unavailable.",
        "Couldn't tell who you are on GitLab, so Mine and Review requested are unavailable.",
      ]);
    });

    it("no identity note when every PR has a viewer", async () => {
      renderPrs(mixed());
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(screen.queryByTestId("prs-identity-unknown")).toBeNull();
    });
  });

  it("opening a PR drops the file and line left from another view", async () => {
    renderPrs(undefined, "pavilio", `?view=prs&pr=pavilio%231&file=${encodeURIComponent("src/x.ts")}&line=42`);
    await waitFor(() => expect(rows()).toHaveLength(6));
    fireEvent.click(rows()[2]);
    const search = new URLSearchParams(screen.getByTestId("search").textContent ?? "");
    expect(search.get("pr")).toBe("pavilio#3");
    expect(search.has("file")).toBe(false);
    expect(search.has("line")).toBe(false);
  });

  it("entering the PRs view refetches a list that is no longer fresh", async () => {
    renderPrs(undefined, "pavilio", "?view=review");
    await waitFor(() => expect(prsCalls()).toHaveLength(1));
    const later = Date.now() + 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    fireEvent.click(screen.getByTestId("repos-view-prs"));
    await waitFor(() => expect(prsCalls()).toHaveLength(2));
    // Fresh again: a quick hop back and forth doesn't refetch.
    fireEvent.click(screen.getByTestId("repos-view-code"));
    fireEvent.click(screen.getByTestId("repos-view-prs"));
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(prsCalls()).toHaveLength(2);
  });

  it("an unknown login disables the personal presets instead of counting zero", async () => {
    writePreference(preferences.reposPrFilter, { preset: "review", author: null, repo: null }, "pavilio");
    renderPrs({ prs: PRS.map((p) => ({ ...p, viewer: "" })), unavailable: [] });
    await waitFor(() => expect(rows()).toHaveLength(6));
    expect(screen.getByTestId("prs-identity-unknown")).toHaveTextContent("Couldn't tell who you are");
    expect(chip(/^Review requested/)).toBeDisabled();
    expect(chip(/^Review requested/)).toHaveTextContent("Review requested?");
    expect(chip(/^Mine/)).toBeDisabled();
    expect(chip(/^All/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("No open pull requests match.")).toBeNull();
  });

  describe("search and repo select", () => {
    const setStored = (filter: Partial<PrFilter>) =>
      writePreference(preferences.reposPrFilter, { preset: "all", author: null, repo: null, ...filter }, "pavilio");
    const stored = () => readPreference(preferences.reposPrFilter, "pavilio");
    const renderShop = async (over: Partial<PrsResponse> = {}, repos = SHOP_REPOS) => {
      const view = renderPrs({ prs: SHOP, unavailable: [], ...over }, "pavilio", "?view=prs", [], repos);
      await waitFor(() => expect(screen.queryByText("Loading pull requests…")).toBeNull());
      return view;
    };
    const field = () => within(filterRow()).getByRole("textbox", { name: "Search pull requests" });
    const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
    const clear = () => within(filterRow()).queryByRole("button", { name: "Clear search" });
    const repoSelect = () => within(filterRow()).queryByRole("combobox", { name: "Repository" }) as HTMLSelectElement;
    const marks = (el: HTMLElement) => [...el.querySelectorAll("mark")].map((m) => m.textContent);
    const url = () => new URLSearchParams(screen.getByTestId("search").textContent ?? "");
    const empty = () => screen.getByTestId("prs-empty");

    it("search field comes first, then presets, repo and author", async () => {
      await renderShop();
      const controls = [...filterRow().querySelectorAll("input, button, select")];
      expect(controls.map((c) => c.getAttribute("aria-label") ?? c.textContent)).toEqual([
        "Search pull requests",
        "Mine1",
        "Review requested1",
        "All4",
        "Repository",
        "Author",
      ]);
      // On a line of its own above the rest.
      expect(field().parentElement).toHaveClass("basis-full");
      expect(field()).toHaveAttribute("placeholder", "Number, title or branch");
      expect(field().parentElement?.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    });

    it("clear button shows only with text and keeps focus", async () => {
      await renderShop();
      expect(clear()).toBeNull();
      type("244");
      const button = clear() as HTMLElement;
      button.focus();
      fireEvent.click(button);
      expect(field()).toHaveValue("");
      expect(field()).toHaveFocus();
      expect(clear()).toBeNull();
      expect(rows()).toHaveLength(4);
    });

    it("repo select lists present linked repos and narrows the list", async () => {
      await renderShop();
      expect([...repoSelect().options].map((o) => o.textContent)).toEqual(["Any repo", "shop-web", "shop-api", "shop-infra"]);
      expect(repoSelect()).toHaveValue("");
      fireEvent.change(repoSelect(), { target: { value: "shop-web" } });
      expect(rowNumbers()).toEqual(["251", "249"]);
      expect(chip(/^All/)).toHaveTextContent("All2");
      expect(stored()).toEqual({ preset: "all", author: null, repo: "shop-web" });
      fireEvent.change(repoSelect(), { target: { value: "" } });
      expect(rows()).toHaveLength(4);
      expect(stored()).toEqual({ preset: "all", author: null, repo: null });
    });

    it("repo select marks a chosen repo", async () => {
      await renderShop();
      expect(repoSelect()).toHaveClass("border-(--border-subtle)");
      fireEvent.change(repoSelect(), { target: { value: "shop-api" } });
      expect(repoSelect()).toHaveClass("border-(--accent)");
      expect(repoSelect()).not.toHaveClass("border-(--border-subtle)");
    });

    it("repo select is hidden with one repo", async () => {
      // The second linked repo is not on this machine.
      await renderShop({}, [...linked("shop-web"), { name: "shop-old", path: "/srv/shop-old", present: false }]);
      expect(rows()).toHaveLength(4);
      expect(repoSelect()).toBeNull();
    });

    it("a remembered repo that is gone stays selected", async () => {
      setStored({ repo: "shop-old" });
      await renderShop({}, linked("shop-web"));
      expect(repoSelect()).toHaveValue("shop-old");
      expect(repoSelect()).toHaveClass("border-(--accent)");
      expect(screen.queryByRole("listbox", { name: "Open pull requests" })).toBeNull();
      fireEvent.change(repoSelect(), { target: { value: "" } });
      expect(rows()).toHaveLength(4);
    });

    it("typing a number puts the exact PR first", async () => {
      await renderShop();
      type("24");
      expect(rowNumbers()).toEqual(["87", "244", "249"]);
      expect(chip(/^Mine/)).toHaveTextContent("Mine0");
      expect(chip(/^All/)).toHaveTextContent("All3");
      type("244");
      expect(rowNumbers()).toEqual(["244", "87"]);
      type("#24");
      expect(rowNumbers()).toEqual(["244", "249"]);
      type("#244");
      expect(rowNumbers()).toEqual(["244"]);
      // The PRs pill counts my review requests whatever the search says.
      type("gallery");
      expect(screen.getByTestId("prs-pill-count")).toHaveTextContent(/^1$/);
    });

    it("the row Enter opens is accented while searching", async () => {
      await renderShop();
      const accent = "shadow-[inset_3px_0_0_var(--accent)]";
      for (const r of rows()) expect(r).not.toHaveClass(accent);
      type("24");
      expect(rows().map((r) => r.classList.contains(accent))).toEqual([true, false, false]);
    });

    it("a matching fragment is marked", async () => {
      await renderShop();
      type("24");
      const [infra, api, web] = rows();
      expect(marks(infra)).toEqual(["24"]);
      expect(within(infra).getByText("24").closest(".pr-tt")).toHaveTextContent("Raise error 2440 alert threshold");
      // The forge's # or ! is no part of the match.
      expect(marks(api)).toEqual(["24"]);
      expect(within(api).getByText("24").parentElement).toHaveTextContent(/^#244$/);
      expect(within(web).getByText("24").parentElement).toHaveTextContent(/^!249$/);
      type(" shop-318 ");
      expect(rowNumbers()).toEqual(["251", "244"]);
      expect(marks(rows()[1])).toEqual(["SHOP-318"]);
      type("");
      expect(document.querySelector("mark")).toBeNull();
    });

    it("Enter opens the first result", async () => {
      await renderShop();
      type("244");
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(url().get("view")).toBe("review");
      expect(url().get("pr")).toBe("shop-api#244");
    });

    it("Enter with blank text or no match opens nothing", async () => {
      await renderShop();
      for (const text of ["", "   ", "9999"]) {
        type(text);
        fireEvent.keyDown(field(), { key: "Enter" });
        expect(url().get("view"), text).toBe("prs");
        expect(url().has("pr"), text).toBe(false);
      }
      // Enter that only commits an IME composition is not a request to open.
      type("244");
      fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
      expect(url().has("pr")).toBe(false);
    });

    it("Safari's Enter that commits an IME candidate opens nothing", async () => {
      await renderShop();
      type("244");
      // Safari ends the composition first: only the keyCode tells.
      fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
      expect(url().has("pr")).toBe(false);
    });

    it("a mounted status region announces the empty state without its action", async () => {
      setStored({ preset: "mine" });
      await renderShop();
      const region = () => within(screen.getByTestId("prs-view")).getByRole("status");
      const status = region();
      expect(status).toBeEmptyDOMElement();
      type("244");
      // The same element: a region inserted together with its text is not announced.
      expect(region()).toBe(status);
      expect(status).toHaveTextContent(/^No open pull requests match\. 2 outside this filter\.$/);
      expect(empty()).toContainElement(status);
      expect(within(status).queryByRole("button")).toBeNull();
      type("251");
      expect(region()).toBe(status);
      expect(status).toBeEmptyDOMElement();
    });

    it("Esc clears and arrow down reaches the list", async () => {
      const outer = vi.fn();
      document.addEventListener("keydown", outer);
      try {
        await renderShop();
        field().focus();
        type("24");
        fireEvent.keyDown(field(), { key: "Escape" });
        expect(field()).toHaveValue("");
        expect(field()).toHaveFocus();
        // The press that clears is spent; with nothing to clear it belongs to whatever is around the bar.
        expect(outer).not.toHaveBeenCalled();
        fireEvent.keyDown(field(), { key: "Escape" });
        expect(outer).toHaveBeenCalledTimes(1);
      } finally {
        document.removeEventListener("keydown", outer);
      }
      // The first row, even when another one was the list's tab stop.
      act(() => rows()[2].focus());
      act(() => field().focus());
      expect(rows()[2]).toHaveAttribute("tabindex", "0");
      fireEvent.keyDown(field(), { key: "ArrowDown" });
      expect(rows()[0]).toHaveFocus();
    });

    it("matches outside the filter are counted and shown on request", async () => {
      setStored({ preset: "mine", author: ME, repo: "shop-web" });
      await renderShop();
      type("244");
      expect(empty()).toHaveTextContent("No open pull requests match. 2 outside this filter. Show them");
      fireEvent.click(within(empty()).getByRole("button", { name: "Show them" }));
      expect(stored()).toEqual({ preset: "all", author: null, repo: null });
      expect(field()).toHaveValue("244");
      expect(field()).toHaveFocus();
      expect(rowNumbers()).toEqual(["244", "87"]);
    });

    it("one match outside the filter reads Show it", async () => {
      setStored({ preset: "mine" });
      await renderShop();
      type("shop-402");
      expect(empty()).toHaveTextContent("No open pull requests match. 1 outside this filter. Show it");
      fireEvent.click(within(empty()).getByRole("button", { name: "Show it" }));
      expect(rowNumbers()).toEqual(["249"]);
    });

    it("no match anywhere offers Clear search", async () => {
      setStored({ repo: "shop-web" });
      await renderShop();
      type("9999");
      expect(empty()).toHaveTextContent(/^No open pull requests match\. Clear search$/);
      fireEvent.click(within(empty()).getByRole("button", { name: "Clear search" }));
      expect(field()).toHaveValue("");
      expect(field()).toHaveFocus();
      // Only the text goes: the filter is as it was.
      expect(stored()).toEqual({ preset: "all", author: null, repo: "shop-web" });
      expect(rowNumbers()).toEqual(["251", "249"]);
    });

    it("Show all resets the repo too", async () => {
      // All and any author: the repo alone hides everything.
      setStored({ repo: "shop-api" });
      await renderShop({ prs: SHOP.filter((p) => p.repo !== "shop-api") });
      expect(empty()).toHaveTextContent(/^No open pull requests match\. Show all$/);
      fireEvent.click(within(empty()).getByRole("button", { name: "Show all" }));
      expect(stored()).toEqual({ preset: "all", author: null, repo: null });
      expect(rows()).toHaveLength(3);
    });

    it("unavailable repos stay listed during a search", async () => {
      setStored({ repo: "shop-web" });
      await renderShop({ unavailable: [{ repo: "shop-infra", reason: "gh-missing" }] });
      for (const text of ["251", "9999"]) {
        type(text);
        const list = screen.getByRole("list", { name: "Unavailable repositories" });
        expect(list, text).toHaveTextContent("shop-infragh is not installed");
      }
    });

    it("search text is dropped on project switch and on return from Review", async () => {
      setStored({ repo: "shop-api" });
      const tab = (project: string) => (
        <MemoryRouter initialEntries={["/project/pavilio/repos?view=prs"]}>
          <ReposTab project={project} repos={SHOP_REPOS} />
        </MemoryRouter>
      );
      stubFetch({ "/api/prs": { prs: SHOP, unavailable: [] }, "/api/files/index": () => jsonResponse([]) });
      const view = render(tab("pavilio"));
      await waitFor(() => expect(rowNumbers()).toEqual(["244"]));
      type("244");
      // The tab stays mounted across a project switch.
      view.rerender(tab("demo-app"));
      expect(field()).toHaveValue("");
      view.rerender(tab("pavilio"));
      expect(field()).toHaveValue("");
      await waitFor(() => expect(rowNumbers()).toEqual(["244"]));

      type("244");
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(screen.queryByRole("textbox", { name: "Search pull requests" })).toBeNull();
      fireEvent.click(screen.getByTestId("repos-view-prs"));
      expect(field()).toHaveValue("");
      expect(repoSelect()).toHaveValue("shop-api");
    });

    it("search field carries the narrow-pane size classes", async () => {
      await renderShop();
      // The bar is its own size container, so it follows its pane or popover, not the window.
      expect(filterRow()).toHaveClass("@container");
      expect(field()).toHaveClass("h-[34px]", "text-[13.5px]", "@max-[480px]:h-10", "@max-[480px]:text-[16px]");
      // iOS zooms in on a smaller field on focus, however wide its bar: a tablet, a phone on its side.
      expect(field()).toHaveClass("pointer-coarse:text-[16px]");
    });
  });

  describe("story controls", () => {
    const STORY = "pavilio/qa/stories/pavilio-pr-7.md";
    const one = (over: Parameters<typeof pr>[0] = { number: 7 }) => ({ prs: [pr(over)], unavailable: [] });
    const row = async () => {
      await waitFor(() => expect(rows()).toHaveLength(1));
      // Explain / ↻ stay inert until the file index has loaded once.
      await waitFor(() => expect(screen.queryAllByTitle("Loading stories…")).toHaveLength(0));
      return rows()[0];
    };
    const where = () => screen.getByTestId("search").textContent;

    it("row shows Explain when no story exists", async () => {
      renderPrs(one());
      const r = await row();
      expect(await within(r).findByRole("button", { name: "Explain" })).toBeEnabled();
      expect(within(r).queryByRole("button", { name: "Story" })).toBeNull();
      expect(within(r).queryByRole("button", { name: /Rebuild/ })).toBeNull();
    });

    it("GitLab row names its rebuild with the MR's !n", async () => {
      renderPrs(one({ number: 7, forge: "gitlab", url: "https://gitlab.example.com/grp/pavilio/-/merge_requests/7" }), "pavilio", "?view=prs", [STORY]);
      const r = await row();
      expect(await within(r).findByRole("button", { name: "Rebuild story for !7" })).toBeEnabled();
      expect(within(r).queryByRole("button", { name: "Rebuild story for #7" })).toBeNull();
    });

    it("row shows Story and rebuild when the story exists", async () => {
      renderPrs(one(), "pavilio", "?view=prs", [STORY, "pavilio/qa/stories/pavilio-pr-8.md"]);
      const r = await row();
      const story = await within(r).findByRole("button", { name: "Story" });
      expect(story).toHaveClass("pr-act-story");
      const rebuild = within(r).getByRole("button", { name: "Rebuild story for #7" });
      expect(within(r).queryByRole("button", { name: "Explain" })).toBeNull();

      fireEvent.click(rebuild);
      await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(startTaskRun).mock.calls[0][0]).toEqual({
        project: "pavilio",
        runLine: explainRunLine(CLAUDE, "pavilio", "pavilio", 7, "en"),
      });
      expect(where()).toBe("?view=prs");
    });

    it("Explain launches the pr-explain line in the project's CLI without opening the review", async () => {
      renderPrs(one());
      const explain = await within(await row()).findByRole("button", { name: "Explain" });

      fireEvent.keyDown(explain, { key: "Enter" });
      expect(where()).toBe("?view=prs");

      fireEvent.click(explain);
      await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
      expect(vi.mocked(startTaskRun).mock.calls[0][0]).toEqual({
        project: "pavilio",
        runLine:
          "claude 'Read and follow the instructions in skills/pavilio-pr-explain/SKILL.md exactly, for project pavilio and PR pavilio#7.'",
      });
      expect(where()).toBe("?view=prs");
      expect(screen.queryByTestId("prs-launch-error")).toBeNull();
    });

    it("offers no launchable Explain until the file index has loaded", async () => {
      let resolveIndex!: (r: Response) => void;
      const index = new Promise<Response>((r) => (resolveIndex = r));
      stubFetch({ "/api/prs": one(), "/api/files/index": () => index });
      render(
        <MemoryRouter initialEntries={["/project/pavilio/repos?view=prs"]}>
          <Routes>
            <Route path="/project/:name/:section" element={<ReposTab project="pavilio" repos={REPOS} />} />
          </Routes>
        </MemoryRouter>,
      );
      await waitFor(() => expect(rows()).toHaveLength(1));
      const r = rows()[0];
      // The story exists but the index has not said so yet: nothing launchable, no Explain run.
      const pending = within(r).getByRole("button", { name: "Explain" });
      expect(pending).toBeDisabled();
      expect(pending).toHaveAttribute("title", "Loading stories…");
      fireEvent.click(pending);
      expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();

      await act(async () => resolveIndex(jsonResponse([{ relativePath: STORY, modified: 1 }])));
      expect(await within(r).findByRole("button", { name: "Story" })).toBeEnabled();
      expect(within(r).getByRole("button", { name: "Rebuild story for #7" })).toBeEnabled();
      expect(within(r).queryByRole("button", { name: "Explain" })).toBeNull();
    });

    it("a failed file index keeps Explain disabled, says it is retrying, and recovers", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let indexUp = false;
      stubFetch({
        "/api/prs": { prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] },
        "/api/files/index": () =>
          indexUp ? jsonResponse([{ relativePath: STORY, modified: 1 }]) : new Response("boom", { status: 500 }),
      });
      render(
        <MemoryRouter initialEntries={["/project/pavilio/repos?view=prs"]}>
          <Routes>
            <Route path="/project/:name/:section" element={<ReposTab project="pavilio" repos={REPOS} />} />
          </Routes>
        </MemoryRouter>,
      );
      await waitFor(() => expect(rows()).toHaveLength(2));
      const failed = () => screen.queryAllByTitle("Couldn't load stories — retrying…");
      await waitFor(() => expect(failed()).toHaveLength(2));
      for (const b of failed()) expect(b).toBeDisabled();
      expect(screen.queryAllByTitle("Loading stories…")).toHaveLength(0);
      fireEvent.click(failed()[0]);
      expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();

      indexUp = true;
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)));
      expect(await within(rows()[0]).findByRole("button", { name: "Story" })).toBeEnabled();
      expect(within(rows()[0]).getByRole("button", { name: "Rebuild story for #7" })).toBeEnabled();
      expect(within(rows()[0]).queryByRole("button", { name: "Explain" })).toBeNull();
      expect(within(rows()[1]).getByRole("button", { name: "Explain" })).toBeEnabled();
      expect(failed()).toHaveLength(0);
    });

    it("Story opens the file in the QA tab", async () => {
      renderPrs(one(), "pavilio", "?view=prs", [STORY]);
      fireEvent.click(await within(await row()).findByRole("button", { name: "Story" }));
      const to = new URL(screen.getByTestId("where").textContent ?? "", "http://x");
      expect(to.pathname).toBe("/project/pavilio/qa");
      expect(to.searchParams.get("file")).toBe(STORY);
      expect(to.searchParams.has("pr")).toBe(false);
      expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
    });

    it("unsafe repo name gets no story controls", async () => {
      renderPrs(one({ number: 7, repo: "bad repo" }), "pavilio", "?view=prs", ["pavilio/qa/stories/bad repo-pr-7.md"]);
      const r = await row();
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith("/api/files/index", expect.anything()));
      expect(within(r).queryByRole("button", { name: "Explain" })).toBeNull();
      expect(within(r).queryByRole("button", { name: "Story" })).toBeNull();
      expect(within(r).queryByRole("button", { name: /Rebuild/ })).toBeNull();
      expect(within(r).queryByRole("button", { name: /^Story language:/ })).toBeNull();
    });

    it("Explain is disabled when the launcher is not ready", async () => {
      writePreference(preferences.terminalLaunchers, [WHOLE_LINE]);
      renderPrs(
        { prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] },
        "pavilio",
        "?view=prs",
        [STORY],
      );
      await waitFor(() => expect(rows()).toHaveLength(2));
      const rebuild = await within(rows()[0]).findByRole("button", { name: "Rebuild story for #7" });
      const explain = within(rows()[1]).getByRole("button", { name: "Explain" });
      for (const b of [rebuild, explain]) {
        expect(b).toBeDisabled();
        expect(b).toHaveAttribute("title", BLOCKED_TEXT);
      }
      // Story only opens a file, so it needs no launcher.
      expect(within(rows()[0]).getByRole("button", { name: "Story" })).toBeEnabled();
      fireEvent.click(explain);
      expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
    });

    it("Explain names the missing launcher when none has a run loop", async () => {
      writePreference(preferences.terminalLaunchers, [NO_RUN_LOOP]);
      renderPrs(one());
      const explain = await within(await row()).findByRole("button", { name: "Explain" });
      expect(explain).toBeDisabled();
      expect(explain).toHaveAttribute("title", NO_LAUNCHER_TEXT);
    });

    it("an archived story file does not count as the row's story", async () => {
      renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [
        { relativePath: STORY, archived: true },
        "pavilio/qa/stories/pavilio-pr-8.md",
      ]);
      await waitFor(() => expect(rows()).toHaveLength(2));
      // Row 8's live story showing proves the index has loaded, not just been asked for.
      await within(rows()[1]).findByRole("button", { name: "Story" });
      expect(within(rows()[0]).getByRole("button", { name: "Explain" })).toBeEnabled();
      expect(within(rows()[0]).queryByRole("button", { name: "Story" })).toBeNull();
    });

    it("row actions follow the roving tabindex", async () => {
      renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
      await waitFor(() => expect(rows()).toHaveLength(2));
      await within(rows()[0]).findByRole("button", { name: "Story" });
      const tabIndexes = () => rows().map((r) => within(r).getAllByRole("button").map((b) => b.tabIndex));
      // Row 7: Story, rebuild and its language half; row 8: Explain and its language half.
      expect(tabIndexes()).toEqual([[0, 0, 0], [-1, -1]]);

      rows()[0].focus();
      fireEvent.keyDown(rows()[0], { key: "ArrowDown" });
      expect(rows()[1]).toHaveFocus();
      expect(tabIndexes()).toEqual([[-1, -1, -1], [0, 0]]);
    });

    it("arrow keys from a row's action button move to the next row", async () => {
      renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 }), pr({ number: 9 })], unavailable: [] });
      await waitFor(() => expect(rows()).toHaveLength(3));
      const explain = await within(rows()[1]).findByRole("button", { name: "Explain" });
      act(() => explain.focus());
      // Focus inside a row makes that row the list's tab stop.
      expect(rows().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);

      fireEvent.keyDown(explain, { key: "ArrowDown" });
      expect(rows()[2]).toHaveFocus();
      act(() => within(rows()[2]).getByRole("button", { name: "Explain" }).focus());
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
      expect(rows()[1]).toHaveFocus();
      expect(where()).toBe("?view=prs");
    });

    it("a pending launch disables every launch button until it settles", async () => {
      let finish = (_id: string) => {};
      vi.mocked(startTaskRun).mockImplementationOnce(() => new Promise<string>((done) => (finish = done)));
      renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
      await waitFor(() => expect(rows()).toHaveLength(2));
      const rebuild = await within(rows()[0]).findByRole("button", { name: "Rebuild story for #7" });
      const explain = within(rows()[1]).getByRole("button", { name: "Explain" });

      fireEvent.click(explain);
      fireEvent.click(explain);
      fireEvent.click(rebuild);
      expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1);
      // Inert but still focusable, so a keyboard launch keeps its focus.
      for (const b of [explain, rebuild]) {
        expect(b).toHaveAttribute("aria-disabled", "true");
        expect(b).not.toHaveAttribute("disabled");
      }
      // Opening a story launches nothing, so it stays usable.
      expect(within(rows()[0]).getByRole("button", { name: "Story" })).toBeEnabled();

      await act(async () => finish("new-1"));
      // The launched row now waits for its story; the other row is free again.
      expect(within(rows()[1]).getByRole("button", { name: "Explaining…" })).toHaveAttribute("aria-disabled", "true");
      const free = within(rows()[0]).getByRole("button", { name: "Rebuild story for #7" });
      expect(free).toBeEnabled();
      expect(free).not.toHaveAttribute("aria-disabled");
    });

    it("keyboard launch keeps focus on the row's main half", async () => {
      let finish = (_id: string) => {};
      vi.mocked(startTaskRun).mockImplementationOnce(() => new Promise<string>((done) => (finish = done)));
      renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] });
      await waitFor(() => expect(rows()).toHaveLength(2));
      const explain = await within(rows()[0]).findByRole("button", { name: "Explain" });
      act(() => explain.focus());
      // Enter on a focused button is a click.
      fireEvent.click(explain);
      // Pending: the same button keeps focus and is only aria-disabled.
      expect(explain).toHaveFocus();
      expect(explain).not.toHaveAttribute("disabled");

      await act(async () => finish("new-1"));
      const main = within(rows()[0]).getByRole("button", { name: "Explaining…" });
      expect(main).toHaveFocus();
      expect(main).not.toHaveAttribute("disabled");
      expect(main).toHaveAttribute("aria-disabled", "true");
      expect(main.tabIndex).toBe(0);
      // A second press does nothing.
      fireEvent.click(main);
      expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1);
      // The list's arrow navigation still works from it.
      fireEvent.keyDown(main, { key: "ArrowDown" });
      expect(rows()[1]).toHaveFocus();
    });

    it("a failed launch shows an error under the list", async () => {
      vi.mocked(startTaskRun).mockRejectedValueOnce(new Error("Could not create a terminal for the run"));
      renderPrs(one());
      fireEvent.click(await within(await row()).findByRole("button", { name: "Explain" }));
      const error = await screen.findByTestId("prs-launch-error");
      expect(error).toHaveAttribute("role", "alert");
      expect(error).toHaveTextContent("Could not create a terminal for the run");
      const list = screen.getByRole("listbox", { name: "Open pull requests" });
      expect(list.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(where()).toBe("?view=prs");
    });

    describe("story language and the explaining spinner", () => {
      const langHalf = (r: HTMLElement) => within(r).getByRole("button", { name: /^Story language:/ });
      const indexCalls = () =>
        (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([u]) => String(u) === "/api/files/index")
          .length;
      /** Re-reads the file index and waits until the fetch has been answered. */
      const refreshIndex = async () => {
        const before = indexCalls();
        await act(async () => refreshFileIndex(renderedClient));
        await waitFor(() => expect(indexCalls()).toBe(before + 1));
        await act(async () => {});
      };
      const TIMEOUT_NOTE = "No story after 15 min — check the run in iterm.";

      it("no story: Explain joined to the language half", async () => {
        renderPrs(one());
        const r = await row();
        const explain = await within(r).findByRole("button", { name: "Explain" });
        const half = langHalf(r);
        expect(explain.closest(".pr-split")).toContainElement(half);
        expect(explain.querySelector("svg")).not.toBeNull();
        expect(half).toHaveTextContent("EN ▾");
        expect(half).toHaveAttribute("aria-haspopup", "menu");
        expect(half).toHaveAccessibleName("Story language: English");
        expect(half).toBeEnabled();
      });

      it("language pick is stored for the project only", async () => {
        writePreference(preferences.reposPrFilter, { preset: "all", author: null, repo: null }, "demo-app");
        renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "demo-app");
        await waitFor(() => expect(rows()).toHaveLength(2));
        await within(rows()[1]).findByRole("button", { name: "Explain" });

        fireEvent.click(langHalf(rows()[1]));
        fireEvent.click(screen.getByRole("menuitemradio", { name: "Polski — PL" }));
        expect(readPreference(preferences.projectLanguage, "demo-app")).toBe("pl");
        expect(readPreference(preferences.storyLanguage)).toBe("en");
        const halves = screen.getAllByRole("button", { name: "Story language: Polish" });
        expect(halves).toHaveLength(2);
        for (const h of halves) expect(h).toHaveTextContent("PL ▾");
        expect(screen.queryByRole("button", { name: "Story language: English" })).toBeNull();
        // Picking only sets the language; it starts nothing.
        expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
        cleanup();

        // Another project still reads the workspace default.
        renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
        await waitFor(() => expect(rows()).toHaveLength(2));
        for (const r of rows()) expect(langHalf(r)).toHaveTextContent("EN ▾");
      });

      it("language menu footer says this project", async () => {
        renderPrs(one());
        const r = await row();
        await within(r).findByRole("button", { name: "Explain" });
        fireEvent.click(langHalf(r));
        const menu = screen.getByRole("menu", { name: "Story language" });
        expect(menu).toHaveTextContent("Applies to this project");
        expect(menu).not.toHaveTextContent("Applies to every project");
      });

      it("Explain uses the project language", async () => {
        writePreference(preferences.projectLanguage, "pl", "pavilio");
        renderPrs(one());
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
        await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
        expect(vi.mocked(startTaskRun).mock.calls[0][0].runLine).toContain(" Write the story in Polish.");
      });

      it("Polish launch sends the Polish line", async () => {
        writePreference(preferences.storyLanguage, "pl");
        renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
        await waitFor(() => expect(rows()).toHaveLength(2));
        fireEvent.click(await within(rows()[1]).findByRole("button", { name: "Explain" }));
        await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
        expect(vi.mocked(startTaskRun).mock.calls[0][0].runLine).toBe(explainRunLine(CLAUDE, "pavilio", "pavilio", 8, "pl"));
        expect(vi.mocked(startTaskRun).mock.calls[0][0].runLine).toContain("Write the story in Polish.");

        fireEvent.click(within(rows()[0]).getByRole("button", { name: "Rebuild story for #7" }));
        await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(2));
        expect(vi.mocked(startTaskRun).mock.calls[1][0].runLine).toBe(explainRunLine(CLAUDE, "pavilio", "pavilio", 7, "pl"));
      });

      it("spinner shows after a launch and disables both halves", async () => {
        writePreference(preferences.storyLanguage, "pl");
        renderPrs(one());
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
        const main = await within(r).findByRole("button", { name: "Explaining…" });
        expect(main).toHaveAttribute("aria-disabled", "true");
        expect(main.querySelector(".pr-spin")).not.toBeNull();
        expect(main).toHaveAttribute("title", "Writing the story (PL) — started 0 min ago");
        expect(langHalf(r)).toBeDisabled();
        expect(langHalf(r)).toHaveAccessibleName("Story language: Polish");
        expect(within(r).queryByRole("button", { name: "Explain" })).toBeNull();
      });

      it("story appearing ends the explain spinner", async () => {
        const files: { relativePath: string; modified: number }[] = [];
        renderPrs(one(), "pavilio", "?view=prs", files);
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
        await within(r).findByRole("button", { name: "Explaining…" });

        files.push({ relativePath: STORY, modified: Date.now() });
        await refreshIndex();
        const story = await within(r).findByRole("button", { name: "Story" });
        expect(story).toHaveClass("pr-act-story");
        const rebuild = within(r).getByRole("button", { name: "Rebuild story for #7" });
        expect(rebuild).toBeEnabled();
        expect(rebuild.closest(".pr-split")).toContainElement(langHalf(r));
        expect(langHalf(r)).toBeEnabled();
        expect(within(r).queryByRole("button", { name: "Explaining…" })).toBeNull();
      });

      it("newer modified time ends the rebuild spinner", async () => {
        const files = [{ relativePath: STORY, modified: 1 }];
        renderPrs(one(), "pavilio", "?view=prs", files);
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Rebuild story for #7" }));
        await within(r).findByRole("button", { name: "Explaining…" });
        // The old file is still there: Story stays, the spinner sits in the ↻ half.
        expect(within(r).getByRole("button", { name: "Story" })).toBeEnabled();
        expect(within(r).queryByRole("button", { name: "Rebuild story for #7" })).toBeNull();

        // An index re-read with the same old file does not end it.
        await refreshIndex();
        expect(within(r).getByRole("button", { name: "Explaining…" })).toHaveAttribute("aria-disabled", "true");

        files[0] = { relativePath: STORY, modified: Date.now() + 1_000 };
        await refreshIndex();
        expect(await within(r).findByRole("button", { name: "Rebuild story for #7" })).toBeEnabled();
        expect(within(r).queryByRole("button", { name: "Explaining…" })).toBeNull();
      });

      it("15 minutes without a story shows the timeout note", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        renderPrs(one());
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
        const main = await within(r).findByRole("button", { name: "Explaining…" });

        act(() => vi.advanceTimersByTime(3 * 60_000));
        expect(main).toHaveAttribute("title", "Writing the story (EN) — started 3 min ago");
        expect(within(r).queryByText(TIMEOUT_NOTE)).toBeNull();

        // No file change at all: the clock alone ends the wait.
        act(() => vi.advanceTimersByTime(EXPLAIN_TIMEOUT_MS - 3 * 60_000));
        const explain = within(r).getByRole("button", { name: "Explain" });
        expect(explain).toBeEnabled();
        expect(langHalf(r)).toBeEnabled();
        const note = within(r).getByRole("status");
        expect(note).toHaveTextContent(TIMEOUT_NOTE);
        expect(note).toHaveClass("pr-hint");
        expect(note).toHaveAttribute("title", TIMEOUT_NOTE);

        // The next launch on the row replaces the note.
        fireEvent.click(explain);
        await within(r).findByRole("button", { name: "Explaining…" });
        expect(within(r).queryByText(TIMEOUT_NOTE)).toBeNull();
      });

      it("failed launch shows no spinner", async () => {
        vi.mocked(startTaskRun).mockRejectedValueOnce(new Error("Could not create a terminal for the run"));
        renderPrs(one());
        const r = await row();
        fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
        expect(await screen.findByTestId("prs-launch-error")).toHaveTextContent("Could not create a terminal for the run");
        expect(within(r).queryByRole("button", { name: "Explaining…" })).toBeNull();
        expect(within(r).getByRole("button", { name: "Explain" })).toBeEnabled();
        expect(langHalf(r)).toBeEnabled();
      });

      it("not-ready launcher still opens the language menu", async () => {
        writePreference(preferences.terminalLaunchers, [WHOLE_LINE]);
        renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
        await waitFor(() => expect(rows()).toHaveLength(2));
        const rebuild = await within(rows()[0]).findByRole("button", { name: "Rebuild story for #7" });
        const explain = within(rows()[1]).getByRole("button", { name: "Explain" });
        for (const b of [rebuild, explain]) {
          expect(b).toBeDisabled();
          expect(b).toHaveAttribute("title", BLOCKED_TEXT);
        }
        for (const r of rows()) expect(langHalf(r)).toBeEnabled();

        fireEvent.click(langHalf(rows()[0]));
        expect(screen.getByRole("menu", { name: "Story language" })).toBeInTheDocument();
        fireEvent.click(screen.getByRole("menuitemradio", { name: "Polski — PL" }));
        expect(readPreference(preferences.projectLanguage, "pavilio")).toBe("pl");
        expect(vi.mocked(startTaskRun)).not.toHaveBeenCalled();
      });

      describe("Explain's agent", () => {
        const OPENCODE: TerminalLauncher = {
          name: "opencode",
          command: "opencode",
          runLoop: "/goal {prompt}",
          promptFlag: "--prompt",
        };
        const explainWith = (agent: { cli: string; model?: string }) =>
          writePreference(preferences.projectRunAgents, { "pr.explain": agent }, "pavilio");
        const editAgent = (r: HTMLElement) => {
          fireEvent.click(langHalf(r));
          fireEvent.click(screen.getByRole("menuitem", { name: "Edit Explain's agent" }));
          return screen.getByRole("dialog", { name: "Explain agent" });
        };
        beforeEach(() => writePreference(preferences.terminalLaunchers, [CLAUDE, OPENCODE]));

        it("the row gets no new control", async () => {
          explainWith({ cli: "opencode" });
          renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
          await waitFor(() => expect(rows()).toHaveLength(2));
          await within(rows()[0]).findByRole("button", { name: "Story" });
          const names = (r: HTMLElement) =>
            within(r).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
          expect(names(rows()[0])).toEqual(["Story", "Rebuild story for #7", "Story language: English"]);
          expect(names(rows()[1])).toEqual(["Explain", "Story language: English"]);
        });

        it("Explain starts its override", async () => {
          explainWith({ cli: "opencode", model: "openai/gpt-6.1-sol" });
          renderPrs(one());
          fireEvent.click(await within(await row()).findByRole("button", { name: "Explain" }));
          await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
          const { runLine } = vi.mocked(startTaskRun).mock.calls[0][0];
          expect(runLine.startsWith("opencode --model openai/gpt-6.1-sol --prompt 'Read and follow")).toBe(true);
          expect(runLine).not.toContain("/goal");
        });

        it("rebuild uses Explain's agent", async () => {
          explainWith({ cli: "opencode", model: "openai/gpt-6.1-sol" });
          renderPrs(one(), "pavilio", "?view=prs", [STORY]);
          fireEvent.click(await within(await row()).findByRole("button", { name: "Rebuild story for #7" }));
          await waitFor(() => expect(vi.mocked(startTaskRun)).toHaveBeenCalledTimes(1));
          expect(vi.mocked(startTaskRun).mock.calls[0][0].runLine).toMatch(
            /^opencode --model openai\/gpt-6\.1-sol --prompt '/,
          );
        });

        it("a blocked agent keeps the menu open to edit", async () => {
          explainWith({ cli: "codex" });
          renderPrs({ prs: [pr({ number: 7 }), pr({ number: 8 })], unavailable: [] }, "pavilio", "?view=prs", [STORY]);
          await waitFor(() => expect(rows()).toHaveLength(2));
          const rebuild = await within(rows()[0]).findByRole("button", { name: "Rebuild story for #7" });
          const explain = within(rows()[1]).getByRole("button", { name: "Explain" });
          for (const b of [rebuild, explain]) {
            expect(b).toBeDisabled();
            expect(b).toHaveAttribute("title", "codex is not in the launcher list");
          }

          const dialog = editAgent(rows()[1]);
          expect(where()).toBe("?view=prs");
          fireEvent.click(within(dialog).getByRole("button", { name: "Default" }));
          fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
          expect(readPreference(preferences.projectRunAgents, "pavilio")).toEqual({});
          expect(explain).toBeEnabled();
          expect(langHalf(rows()[1])).toHaveFocus();
        });

        it("a failed list refresh keeps the open window and its draft", async () => {
          renderPrs(one());
          const dialog = editAgent(await row());
          fireEvent.click(within(dialog).getByRole("button", { name: "opencode" }));
          stubFetch({
            "/api/prs": () => new Response("{}", { status: 500 }),
            "/api/files/index": () => jsonResponse([]),
          });
          await act(async () => void renderedClient?.invalidateQueries());
          await screen.findByTestId("prs-retry");
          expect(screen.getByRole("dialog", { name: "Explain agent" })).toBe(dialog);
          expect(within(dialog).getByRole("button", { name: "opencode" })).toHaveAttribute("aria-pressed", "true");
        });

        it("focus returns to the language half after the list failed and recovered", async () => {
          const body = one();
          renderPrs(body);
          const r = await row();
          const dialog = editAgent(r);
          stubFetch({ "/api/prs": () => new Response("{}", { status: 500 }), "/api/files/index": () => jsonResponse([]) });
          await act(async () => void renderedClient?.invalidateQueries());
          await screen.findByTestId("prs-retry");
          stubFetch({ "/api/prs": body, "/api/files/index": () => jsonResponse([]) });
          await act(async () => void renderedClient?.invalidateQueries());
          await waitFor(() => expect(screen.queryByTestId("prs-retry")).toBeNull());
          await screen.findByTestId("pr-row-pavilio#7");
          // The list was rendered anew.
          expect(r.isConnected).toBe(false);
          fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
          expect(langHalf(rows()[0])).toHaveFocus();
        });

        it("a project switch closes the window without saving", async () => {
          const { rerender } = renderPrs(one());
          const dialog = editAgent(await row());
          fireEvent.click(within(dialog).getByRole("button", { name: "opencode" }));
          rerender(
            <MemoryRouter initialEntries={["/project/pavilio/repos?view=prs"]}>
              <Routes>
                <Route
                  path="/project/:name/:section"
                  element={
                    <>
                      <ReposTab project="demo-app" repos={REPOS} />
                      <Search />
                    </>
                  }
                />
              </Routes>
            </MemoryRouter>,
          );
          expect(screen.queryByRole("dialog")).toBeNull();
          for (const p of ["pavilio", "demo-app"]) {
            expect(readPreference(preferences.projectRunAgents, p)).toEqual({});
          }
        });

        it("focus returns to the row when its story started meanwhile", async () => {
          let finish = (_id: string) => {};
          vi.mocked(startTaskRun).mockImplementationOnce(() => new Promise<string>((done) => (finish = done)));
          renderPrs(one());
          const r = await row();
          fireEvent.click(await within(r).findByRole("button", { name: "Explain" }));
          const dialog = editAgent(r);
          await act(async () => finish("new-1"));
          expect(langHalf(r)).toBeDisabled();
          fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
          expect(r).toHaveFocus();
        });
      });

      it("spinner survives leaving and re-entering the PRs view", async () => {
        const first = renderPrs(one());
        fireEvent.click(await within(await row()).findByRole("button", { name: "Explain" }));
        await within(rows()[0]).findByRole("button", { name: "Explaining…" });
        // Leaving for the QA tab unmounts the whole Code tab.
        first.unmount();

        renderPrs(one());
        const r = await row();
        await waitFor(() => expect(indexCalls()).toBeGreaterThan(0));
        expect(await within(r).findByRole("button", { name: "Explaining…" })).toHaveAttribute("aria-disabled", "true");
        expect(within(r).queryByRole("button", { name: "Explain" })).toBeNull();
      });

      const css = readFileSync(resolve("src/features/repos/Prs.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      /** The declarations of the first `selector {…}` rule inside `block` (or the whole sheet). */
      const rule = (selector: string, block = css) => {
        const at = block.indexOf(`${selector} {`);
        expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
        return block.slice(at, block.indexOf("}", at));
      };
      /** The body of the at-rule whose prelude starts with `prelude`. */
      const atBlock = (prelude: string) => {
        const at = css.indexOf(prelude);
        expect(at, prelude).toBeGreaterThanOrEqual(0);
        let depth = 0;
        for (let i = css.indexOf("{", at); i < css.length; i++) {
          if (css[i] === "{") depth++;
          else if (css[i] === "}" && --depth === 0) return css.slice(at, i + 1);
        }
        throw new Error(`unclosed ${prelude}`);
      };

      it("actions wrap at 390px", async () => {
        renderPrs(one());
        await row();
        // The breakpoint follows the pane, not the window: the view is the size container.
        expect(screen.getByTestId("prs-view")).toHaveClass("prs-view");
        expect(rule(".prs-view")).toMatch(/container-type:\s*inline-size/);
        expect(rule(".pr-actions")).toMatch(/flex-wrap:\s*wrap/);
        const narrow = atBlock("@container (max-width: 560px)");
        // Under the title, across the title and right columns, and free to wrap.
        expect(rule(".prs-view .pr-right", narrow)).toMatch(/grid-column:\s*2\s*\/\s*4/);
        expect(rule(".prs-view .pr-right", narrow)).toMatch(/flex-wrap:\s*wrap/);
        expect(rule(".prs-view .pr-right", narrow)).toMatch(/justify-self:\s*start/);
      });

      it("timeout note is red, under the meta line, with room reserved", async () => {
        const hint = rule(".pr-hint");
        expect(hint).toMatch(/color:\s*var\(--red\)/);
        // Pinned to the row's bottom edge, below the meta line, from the meta column
        // (row padding + icon column + gap) to the row's right padding.
        expect(hint).toMatch(/position:\s*absolute/);
        expect(hint).toMatch(/bottom:\s*\d+px/);
        expect(hint).toMatch(/left:\s*calc\(16px \+ 18px \+ 10px\)/);
        expect(hint).toMatch(/right:\s*16px/);
        // Never more than two lines, so the reserve below always holds it.
        expect(hint).toMatch(/line-height:\s*16px/);
        expect(hint).toMatch(/-webkit-line-clamp:\s*2/);
        expect(hint).toMatch(/overflow:\s*hidden/);
        // The row grows by two note lines, so a wrapped note never covers the meta line.
        expect(rule(".prs-view .pr-row:has(.pr-hint)")).toMatch(/padding-bottom:\s*calc\([^;]*2 \* 16px[^;]*\)/);
      });

      it("busy story buttons get no hover", () => {
        // A busy Explain / ↻ / spinner is aria-disabled, not disabled: hover must skip it too.
        expect(css).toContain(".pr-act:hover:not(:disabled):not([aria-disabled=\"true\"]) {");
        expect(css).toContain(".pr-act-icon:hover:not(:disabled):not([aria-disabled=\"true\"]) {");
        expect(css).not.toMatch(/\.pr-act(-icon)?:hover:not\(:disabled\)\s*\{/);
      });

      it("reduced motion stops the spinner rotation", async () => {
        expect(rule(".pr-spin")).toMatch(/animation:\s*pr-spin\b[^;]*infinite/);
        const reduced = atBlock("@media (prefers-reduced-motion: reduce)");
        expect(rule(".pr-spin", reduced)).toMatch(/animation:\s*none/);
      });
    });
  });
});
