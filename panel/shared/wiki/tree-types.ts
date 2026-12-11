/**
 * One wiki page as the panel's wiki tab sees it. Every path in this payload (`path`, `backlinks`,
 * `sources`) is PROJECT-relative, "/"-separated and keeps `.md` — e.g. `wiki/concepts/x.md` — so
 * the client can prefix `<project>/` for `?file=` / the files API.
 */
export type WikiPageInfo = {
  path: string;
  title: string;
  description: string | null;
  type: string | null;
  sourceCount: number; // === sources.length
  updated: string | null; // YYYY-MM-DD
  created: string | null; // YYYY-MM-DD
  backlinks: string[]; // wiki pages linking here, generated index pages excluded
  sources: string[]; // source-like pages naming this page's slug, plus its own `sources:` list
};

export type WikiPageGroup = { count: number; pages: WikiPageInfo[] };

export type WikiTree = {
  project: string;
  overview: WikiPageInfo | null;
  entities: { count: number; kinds: (WikiPageGroup & { kind: string })[] };
  concepts: WikiPageGroup;
  repos: { count: number; repos: (WikiPageGroup & { name: string })[] };
  interaction: {
    count: number;
    openQuestions: WikiPageInfo | null;
    openQuestionsCount: number | null; // top-level bullets in open-questions.md; null without it
    notes: WikiPageInfo[];
    questions: WikiPageInfo[];
  };
  sources: { count: number; kinds: (WikiPageGroup & { kind: string })[] };
  other: WikiPageInfo[]; // listed pages that fit no section
};
