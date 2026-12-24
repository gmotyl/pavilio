import type { PullRequest } from "../../../../server/lib/prs/provider";

export const ME = "greg";

export function pr(over: Partial<PullRequest> & { number: number }): PullRequest {
  return {
    repo: "pavilio",
    repoPath: "/root/git/prv/pavilio",
    title: `PR ${over.number}`,
    author: "anna",
    isDraft: false,
    reviewers: [],
    reviewDecision: null,
    checks: "none",
    head: `feat/${over.number}`,
    headSha: `sha${over.number}`,
    base: "main",
    viewer: ME,
    updatedAt: "2026-11-22T10:00:00Z",
    url: `https://github.com/gmotyl/pavilio/pull/${over.number}`,
    forge: "github",
    ...over,
  };
}

// greg authors 1 and 2; anna asks greg to review 3 and 4; bob asks greg to review 5; 6 is nobody's business.
export const PRS: PullRequest[] = [
  pr({ number: 1, author: ME }),
  pr({ number: 2, author: ME, reviewers: ["anna"] }),
  pr({ number: 3, author: "anna", reviewers: [ME] }),
  pr({ number: 4, author: "anna", reviewers: [ME, "bob"] }),
  pr({ number: 5, author: "bob", reviewers: [ME] }),
  pr({ number: 6, author: "bob" }),
];

export const linked = (...names: string[]) => names.map((name) => ({ name, path: `/srv/${name}`, present: true }));

/** Three repos on this machine and one that is not. */
export const SHOP_REPOS = [...linked("shop-web", "shop-api", "shop-infra"), { name: "shop-old", path: "/srv/shop-old", present: false }];

/** For the search: newest update first, as the server sends them. */
export const SHOP: PullRequest[] = [
  pr({ repo: "shop-web", number: 251, title: "Cart keeps items after login", head: "feature/SHOP-318-cart-merge", author: ME }),
  pr({ repo: "shop-infra", number: 87, title: "Raise error 2440 alert threshold", head: "chore/alerts", author: "tom-w" }),
  pr({ repo: "shop-api", number: 244, title: "SHOP-318 Merge guest cart on sign-in", head: "feature/SHOP-318-guest-cart", author: "anna-k", reviewers: [ME] }),
  pr({ repo: "shop-web", number: 249, title: "Faster product gallery on phones", head: "feature/SHOP-402-gallery", author: "tom-w", forge: "gitlab" }),
];
