import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubFetch } from "../../test-utils";
import { preferences } from "../declarations";
import { __resetPreferenceStoreForTests, readPreference, writePreference } from "../store";

type PrefGlobals = { __PAVILIO_PREFS__?: Record<string, unknown> };
const globals = globalThis as unknown as PrefGlobals;

beforeEach(() => {
  globals.__PAVILIO_PREFS__ = { version: 1 };
  stubFetch({}, { ok: true });
});

afterEach(() => {
  delete globals.__PAVILIO_PREFS__;
  __resetPreferenceStoreForTests();
});

describe("repos preferences", () => {
  it("repos preferences are scoped per project", () => {
    const { reposView, reposPrFilter } = preferences;
    expect(reposView.scope).toBe("project");
    expect(reposPrFilter.scope).toBe("project");
    expect(preferences.fileViewerDiffLayout.scope).toBe("global");

    writePreference(reposPrFilter, { preset: "mine", author: "gmotyl", repo: null }, "pavilio");
    writePreference(reposView, "prs", "pavilio");

    expect(readPreference(reposPrFilter, "pavilio")).toEqual({ preset: "mine", author: "gmotyl", repo: null });
    expect(readPreference(reposPrFilter, "tailspin")).toEqual({ preset: "review", author: null, repo: null });
    expect(readPreference(reposView, "pavilio")).toBe("prs");
    expect(readPreference(reposView, "tailspin")).toBe("code");
  });

  it("malformed repos preferences fall back to defaults", () => {
    const { reposView, reposPrFilter, fileViewerDiffLayout } = preferences;
    const junkFilters: unknown[] = [
      "not json",
      42,
      null,
      [],
      { preset: "everyone", author: null },
      { preset: "mine", author: 7 },
      { preset: "mine" },
    ];
    for (const junk of junkFilters) {
      globals.__PAVILIO_PREFS__ = {
        version: 1,
        "repos.view@pavilio": "sideways",
        "repos.prFilter@pavilio": junk,
        "fileViewer.diffLayout": "stacked",
      };
      __resetPreferenceStoreForTests();
      expect(readPreference(reposPrFilter, "pavilio"), JSON.stringify(junk)).toEqual({
        preset: "review",
        author: null,
        repo: null,
      });
    }
    expect(readPreference(reposView, "pavilio")).toBe("code");
    expect(readPreference(fileViewerDiffLayout)).toBe("split");
  });

  const storePrFilter = (value: unknown) => {
    globals.__PAVILIO_PREFS__ = { version: 1, "repos.prFilter@pavilio": value };
    __resetPreferenceStoreForTests();
  };

  it("a PR filter stored without a repo keeps its preset and author", () => {
    storePrFilter({ preset: "mine", author: "anna-k" });
    expect(readPreference(preferences.reposPrFilter, "pavilio")).toEqual({ preset: "mine", author: "anna-k", repo: null });
  });

  it("a PR filter with a junk repo reads as the default", () => {
    for (const repo of [7, true, ["shop-web"], { name: "shop-web" }]) {
      storePrFilter({ preset: "mine", author: "anna-k", repo });
      expect(readPreference(preferences.reposPrFilter, "pavilio"), JSON.stringify(repo)).toEqual({
        preset: "review",
        author: null,
        repo: null,
      });
    }
  });

  it("the PR filter's repo round-trips per project", () => {
    const { reposPrFilter } = preferences;
    const filter = { preset: "all", author: null, repo: "shop-web" } as const;
    writePreference(reposPrFilter, filter, "pavilio");
    expect(readPreference(reposPrFilter, "pavilio")).toEqual(filter);
    expect(readPreference(reposPrFilter, "tailspin")).toEqual({ preset: "review", author: null, repo: null });
  });

  it("storyLanguage falls back to en for unknown values", () => {
    const { storyLanguage } = preferences;
    expect(storyLanguage.scope).toBe("global");
    expect(readPreference(storyLanguage)).toBe("en");

    writePreference(storyLanguage, "pl");
    expect(readPreference(storyLanguage)).toBe("pl");

    for (const junk of ["de", "PL", "", 42, null, ["pl"], { lang: "pl" }]) {
      globals.__PAVILIO_PREFS__ = { version: 1, "repos.storyLanguage": junk };
      __resetPreferenceStoreForTests();
      expect(readPreference(storyLanguage), JSON.stringify(junk)).toBe("en");
    }
  });
});
