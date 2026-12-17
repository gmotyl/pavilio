import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderWithQuery } from "../../../test-support/queryWrapper";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch } from "../../../test-utils";
import RefSwitcher from "../RefSwitcher";

const refreshProjects = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../projects/useProjects", async (orig) => ({
  ...(await orig<typeof import("../../projects/useProjects")>()),
  refreshProjects,
}));
import { FEAT, MAIN, SITE } from "./codeHarness";

const pop = () => screen.getByRole("dialog", { name: "Pick a repository or worktree" });

describe("RefSwitcher", () => {
  it("a linked path that is itself a worktree is the null row; the real main checkout picks by path", () => {
    stubFetch({}, []);
    const onPick = vi.fn();
    renderWithQuery(
      <RefSwitcher
        repos={[{ name: "pavilio", path: FEAT, present: true }]}
        worktrees={{
          pavilio: [
            { path: MAIN, head: "a".repeat(40), branch: "main" },
            { path: FEAT, head: "b".repeat(40), branch: "feat/x" },
          ],
        }}
        repo="pavilio"
        wt={null}
        onPick={onPick}
      />,
    );
    expect(screen.getByTestId("repo-switcher")).toHaveTextContent("feat/x");
    fireEvent.click(screen.getByTestId("repo-switcher"));
    expect(within(pop()).getByTestId(`repo-switcher-wt-${FEAT}`)).toHaveAttribute("aria-current", "true");
    expect(within(pop()).getByTestId(`repo-switcher-wt-${MAIN}`)).not.toHaveAttribute("aria-current");
    fireEvent.click(within(pop()).getByTestId(`repo-switcher-wt-${MAIN}`));
    expect(onPick).toHaveBeenLastCalledWith("pavilio", MAIN);
    fireEvent.click(screen.getByTestId("repo-switcher"));
    fireEvent.click(within(pop()).getByTestId(`repo-switcher-wt-${FEAT}`));
    expect(onPick).toHaveBeenLastCalledWith("pavilio", null);
  });

  it("branches listed for one checkout never show for the next", async () => {
    stubFetch({
      [`/api/git/branches?repo=${encodeURIComponent(MAIN)}`]: () => jsonResponse({ branches: ["only-in-main"] }),
      [`/api/git/branches?repo=${encodeURIComponent(SITE)}`]: () => new Promise<Response>(() => {}),
    }, []);
    const props = {
      repos: [
        { name: "pavilio", path: MAIN, present: true },
        { name: "site", path: SITE, present: true },
      ],
      worktrees: {},
      wt: null,
      onPick: vi.fn(),
      onCompare: vi.fn(),
    };
    const { rerender } = renderWithQuery(<RefSwitcher {...props} repo="pavilio" root={MAIN} />);
    fireEvent.click(screen.getByTestId("repo-switcher"));
    fireEvent.click(within(pop()).getByTestId("compare-with-toggle"));
    await within(pop()).findByTestId("compare-with-option-only-in-main");
    fireEvent.click(screen.getByTestId("repo-switcher"));

    rerender(<RefSwitcher {...props} repo="site" root={SITE} />);
    fireEvent.click(screen.getByTestId("repo-switcher"));
    fireEvent.click(within(pop()).getByTestId("compare-with-toggle"));
    expect(within(pop()).queryByTestId("compare-with-option-only-in-main")).toBeNull();
    fireEvent.keyDown(within(pop()).getByRole("searchbox", { name: "Filter branches" }), { key: "Enter" });
    expect(props.onCompare).not.toHaveBeenCalled();
  });

  describe("missing repo clone", () => {
    const GONE = "/srv/git/fabrikam/fabrikam-skills";
    const base = { worktrees: {}, repo: null, wt: null, onPick: vi.fn() };
    const missing = (cloneable = false) => [{ name: "fabrikam-skills", path: GONE, present: false, ...(cloneable ? { cloneable } : {}) }];

    it("offers Clone next to Not on this machine when repos.json names a remote", () => {
      stubFetch({}, []);
      renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={missing(true)} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      const group = within(pop()).getByRole("group", { name: "fabrikam-skills" });
      expect(group).toHaveTextContent("Not on this machine");
      const button = within(group).getByTestId("repo-switcher-clone-fabrikam-skills");
      expect(button).toHaveTextContent("Clone");
      expect(button.getAttribute("title") ?? "").not.toContain("git@");
    });

    it("shows no Clone button without a remote (no URL is guessed)", () => {
      stubFetch({}, []);
      renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={missing()} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      expect(within(pop()).queryByTestId("repo-switcher-clone-fabrikam-skills")).toBeNull();
    });

    it("posts the project, repo name and path, then refreshes the project list", async () => {
      const fetch = stubFetch({ "/api/git/clone": { ok: true, path: GONE }, "/api/projects": [] }, []);
      refreshProjects.mockClear();
      renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={missing(true)} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      fireEvent.click(within(pop()).getByTestId("repo-switcher-clone-fabrikam-skills"));
      await waitFor(() => expect(refreshProjects).toHaveBeenCalledTimes(1));
      const call = fetch.mock.calls.find(([u]) => String(u) === "/api/git/clone");
      expect(call?.[1]?.method).toBe("POST");
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ project: "fabrikam", repo: "fabrikam-skills", path: GONE });
    });

    it("shows the server's error inline when the clone fails", async () => {
      stubFetch(
        { "/api/git/clone": () => jsonResponse({ error: "git clone failed: Permission denied (publickey)" }, { status: 502 }) },
        [],
      );
      renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={missing(true)} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      fireEvent.click(within(pop()).getByTestId("repo-switcher-clone-fabrikam-skills"));
      expect(await within(pop()).findByRole("alert")).toHaveTextContent("Permission denied (publickey)");
      expect(within(pop()).getByTestId("repo-switcher-clone-fabrikam-skills")).toBeEnabled();
    });

    it("a clone error belongs to its path, not a same-named repo at another path", async () => {
      stubFetch({ "/api/git/clone": () => jsonResponse({ error: "boom" }, { status: 502 }) }, []);
      const repos = [
        { name: "fabrikam-skills", path: GONE, present: false, cloneable: true },
        { name: "fabrikam-skills", path: "/elsewhere/fabrikam-skills", present: false, cloneable: true },
      ];
      renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={repos} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      fireEvent.click(within(pop()).getAllByTestId("repo-switcher-clone-fabrikam-skills")[0]);
      expect(await within(pop()).findByRole("alert")).toHaveTextContent("boom");
      expect(within(pop()).getAllByRole("alert")).toHaveLength(1);
    });

    it("a clone error belongs to its project, not a same-named repo of the next one", async () => {
      stubFetch({ "/api/git/clone": () => jsonResponse({ error: "boom" }, { status: 502 }) }, []);
      const repos = missing(true);
      const { rerender } = renderWithQuery(<RefSwitcher {...base} project="fabrikam" repos={repos} />);
      fireEvent.click(screen.getByTestId("repo-switcher"));
      fireEvent.click(within(pop()).getByTestId("repo-switcher-clone-fabrikam-skills"));
      expect(await within(pop()).findByRole("alert")).toHaveTextContent("boom");
      rerender(<RefSwitcher {...base} project="other" repos={repos} />);
      expect(within(pop()).queryByRole("alert")).toBeNull();
      rerender(<RefSwitcher {...base} project="fabrikam" repos={repos} />);
      expect(within(pop()).getByRole("alert")).toHaveTextContent("boom");
    });
  });
});
