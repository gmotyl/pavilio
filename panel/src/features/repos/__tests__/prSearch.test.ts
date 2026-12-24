import { describe, expect, it } from "vitest";
import type { PrFilter } from "../../../preferences/declarations";
import type { PullRequest } from "../usePrs";
import { matchPr, parsePrQuery, searchPrs } from "../prSearch";
import { ME, pr } from "./prFixtures";

const ALL: PrFilter = { preset: "all", author: null, repo: null };
const keys = (prs: PullRequest[]) => prs.map((p) => `${p.repo}#${p.number}`);
const found = (all: PullRequest[], text: string) => keys(searchPrs(all, ALL, text).prs);

/** The matched fragments as the row would mark them. */
const marked = (p: PullRequest, text: string) => {
  const query = parsePrQuery(text);
  const m = query && matchPr(p, query);
  const cut = (s: string, range: readonly [number, number] | null) => (range ? s.slice(...range) : null);
  return m && { number: cut(String(p.number), m.number), title: cut(p.title, m.title), branch: cut(p.head, m.branch) };
};

// Newest update first, as the server sends them.
const infra87 = pr({ repo: "shop-infra", number: 87, title: "Raise error 2440 alert threshold", head: "fix/alerts" });
const web12 = pr({ repo: "shop-web", number: 12, title: "Tidy up", head: "chore/issue-244" });
const web2441 = pr({ repo: "shop-web", number: 2441, title: "Lazy images", head: "feat/lazy" });
const api244 = pr({ repo: "shop-api", number: 244, title: "Retry payments", head: "feat/retry" });
const web244 = pr({ repo: "shop-web", number: 244, title: "Sticky header", head: "feat/header", forge: "gitlab" });
const web251 = pr({ repo: "shop-web", number: 251, title: "Footer links", head: "feat/footer" });

describe("searchPrs", () => {
  it("a plain number matches number, title and branch, exact number first", () => {
    expect(found([infra87, web12, web2441, api244, web251], "244")).toEqual([
      "shop-api#244",
      "shop-infra#87",
      "shop-web#12",
      "shop-web#2441",
    ]);
  });

  it("two repos with the same number both come first, newest update first", () => {
    expect(found([infra87, web244, web2441, api244], "244")).toEqual([
      "shop-web#244",
      "shop-api#244",
      "shop-infra#87",
      "shop-web#2441",
    ]);
  });

  it("a # or ! prefix searches numbers only", () => {
    for (const text of ["#244", "!244", " #244 "]) {
      expect(found([infra87, web12, web2441, api244, web244], text), text).toEqual([
        "shop-api#244",
        "shop-web#244",
        "shop-web#2441",
      ]);
    }
  });

  it("a # prefix does not match the same text in a title", () => {
    const revert = pr({ repo: "shop-web", number: 300, title: "Revert #244", head: "revert-#244" });
    expect(found([revert, api244], "#244")).toEqual(["shop-api#244"]);
  });

  it("a partial number matches by prefix", () => {
    const web249 = pr({ repo: "shop-web", number: 249 });
    const web124 = pr({ repo: "shop-web", number: 124, title: "Menu", head: "feat/menu" });
    expect(found([web249, web251, api244, web124], "#24")).toEqual(["shop-web#249", "shop-api#244"]);
    expect(found([web249, web251, api244, web124], "24")).toEqual(["shop-web#249", "shop-api#244"]);
  });

  it("text matches title or branch, ignoring case and outer spaces", () => {
    const title = pr({ number: 1, title: "SHOP-318 Merge guest cart on sign-in", head: "feat/cart" });
    const branch = pr({ number: 2, title: "Merge guest cart", head: "feature/SHOP-318-cart" });
    const other = pr({ number: 318, title: "Shop 318", head: "feat/other" });
    expect(found([title, other, branch], " shop-318 ")).toEqual(["pavilio#1", "pavilio#2"]);
    // Typed text is literal, never a pattern.
    expect(found([title, other, branch], "shop.318")).toEqual([]);
    expect(found([title, other, branch], "(")).toEqual([]);
  });

  it("blank text leaves the filtered list as it is", () => {
    const mine = pr({ number: 1, author: ME });
    const theirs = pr({ number: 2 });
    for (const text of ["", "   "]) {
      expect(searchPrs([theirs, mine], { ...ALL, preset: "mine" }, text)).toEqual({
        prs: [mine],
        counts: { mine: 1, review: 0, all: 2 },
        outside: 0,
      });
    }
  });

  it("repo, author and text narrow the counts", () => {
    const base = { repo: "shop-web", author: "anna-k", title: "Cart total" };
    const all = [
      pr({ ...base, number: 1, reviewers: [ME] }),
      pr({ ...base, number: 2 }),
      pr({ ...base, number: 3, viewer: "anna-k" }),
      pr({ ...base, number: 4, repo: "shop-api", reviewers: [ME] }),
      pr({ ...base, number: 5, author: "bob", reviewers: [ME] }),
      pr({ ...base, number: 6, title: "Header", reviewers: [ME] }),
    ];
    const filter: PrFilter = { preset: "review", author: "anna-k", repo: "shop-web" };
    const result = searchPrs(all, filter, "cart");
    expect(keys(result.prs)).toEqual(["shop-web#1"]);
    expect(result.counts).toEqual({ mine: 1, review: 1, all: 3 });
  });

  it("outside counts matches the filter hides", () => {
    const mine = pr({ number: 1, author: ME, title: "Cart" });
    const all = [mine, pr({ number: 2, title: "Cart" }), pr({ number: 3, title: "Cart", repo: "shop-api" }), pr({ number: 4 })];
    expect(searchPrs(all, { ...ALL, preset: "mine" }, "cart").outside).toBe(2);
    expect(searchPrs(all, { ...ALL, repo: "shop-api" }, "cart").outside).toBe(2);
    expect(searchPrs(all, ALL, "cart").outside).toBe(0);
    expect(searchPrs(all, { ...ALL, preset: "mine" }, "nowhere").outside).toBe(0);
  });

  it("no known viewer makes the preset act as All, for the outside count too", () => {
    const all = [
      pr({ number: 1, viewer: "", title: "Cart" }),
      pr({ number: 2, viewer: "", title: "Cart", repo: "shop-api" }),
    ];
    const result = searchPrs(all, { preset: "mine", author: null, repo: "shop-api" }, "cart");
    expect(keys(result.prs)).toEqual(["shop-api#2"]);
    expect(result.outside).toBe(1);
  });

  it("one repo's unknown viewer does not turn the preset into All while another's is known", () => {
    const all = [
      pr({ number: 1, viewer: "", title: "Cart", repo: "shop-web" }),
      pr({ number: 2, viewer: "", title: "Cart", repo: "shop-web" }),
      pr({ number: 3, author: ME, title: "Cart", repo: "shop-api" }),
      pr({ number: 4, title: "Header", repo: "shop-api" }),
    ];
    const result = searchPrs(all, { preset: "mine", author: null, repo: "shop-web" }, "cart");
    expect(result.prs).toEqual([]);
    expect(result.outside).toBe(3);
  });
});

describe("matchPr", () => {
  it("locates the matching fragment in number, title and branch", () => {
    const p = pr({ number: 2440, title: "SHOP-318 Fix 244", head: "feature/shop-318" });
    expect(marked(p, "shop-318")).toEqual({ number: null, title: "SHOP-318", branch: "shop-318" });
    expect(marked(p, "244")).toEqual({ number: "244", title: "244", branch: null });
    expect(marked(p, "!244")).toEqual({ number: "244", title: null, branch: null });
    expect(marked(p, "nowhere")).toBeNull();
    expect(marked(p, "  ")).toBeNull();
  });

  it("keeps the fragment in place after a character that grows in lower case", () => {
    expect(marked(pr({ number: 1, title: "İstanbul cart", head: "x" }), "CART")?.title).toBe("cart");
  });
});
