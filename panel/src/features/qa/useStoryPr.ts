import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import type { Unavailable } from "../../../server/lib/prs/provider";
import { ApiError } from "../../lib/api/client";
import { prsQueries, type OnePr } from "../../lib/query/keys";
import { explainable } from "../projects/runPrompt";

/** What a story's frontmatter says about its PR; the QA tab's story PR header is drawn from it. */
export interface StoryPr {
  project: string;
  repo: string;
  number: number;
  title: string | null;
  /** The head commit the story explains (frontmatter `head:`). */
  head: string | null;
  lang: "en" | "pl" | null;
}

/** `<p>/qa/stories/<file>.md`: the QA tab's `?file=` form of a story. */
const STORY_PATH = /^([^/]+)\/qa\/stories\/.+\.md$/;
/** The leading frontmatter block, as `lib/frontmatter` fences it. */
const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;
const PR_REF = /^([^#\s]+)#(\d+)$/;

/** Top-level `key: value` scalars; quotes stripped. Stories only write flat keys. */
function frontmatterScalars(content: string): Map<string, string> {
  const out = new Map<string, string>();
  const block = FRONTMATTER.exec(content)?.[1] ?? "";
  for (const line of block.split(/\r?\n/)) {
    const m = /^([A-Za-z_][\w-]*):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (m) out.set(m[1], m[2].replace(/^(["'])(.*)\1$/, "$2"));
  }
  return out;
}

/**
 * The story PR a QA file names, or null: the file must sit under
 * `<p>/qa/stories/` and its frontmatter carry `pr: <repo>#<n>` that an Explain
 * run could name (the same slug check). Runs, reviews and `ref:` stories get null.
 */
export function storyPrOf(filePath: string, content: string): StoryPr | null {
  const project = STORY_PATH.exec(filePath)?.[1];
  if (!project) return null;
  const fm = frontmatterScalars(content);
  const ref = PR_REF.exec(fm.get("pr") ?? "");
  if (!ref) return null;
  const number = Number(ref[2]);
  if (!explainable(project, ref[1], number)) return null;
  const lang = fm.get("lang")?.toLowerCase();
  return {
    project,
    repo: ref[1],
    number,
    title: fm.get("title") || null,
    head: fm.get("head") || null,
    lang: lang === "en" || lang === "pl" ? lang : null,
  };
}

export type StoryPrData = OnePr;

/**
 * Why the header has no live PR: the provider's reasons, the repo is not linked
 * (404 `Repo not found`), or the project itself is gone (404 `Project not found`).
 */
export type StoryPrProblem = Unavailable | "unlinked" | "project-missing";

export interface StoryPrStatus {
  pr: StoryPrData | null;
  problem: StoryPrProblem | null;
  /** The origin host a forge reason names (`glab-unauthenticated`, `unknown-forge`); null when the 502 carried none. */
  host: string | null;
  /** A request is in flight (first load or ↻). */
  loading: boolean;
  /** Refetch past the server's cache (`fresh=1`). */
  refresh: () => void;
}

/** Every provider reason, keyed so a new `Unavailable` member fails to compile until it is listed here. */
const IS_UNAVAILABLE: Record<Unavailable, true> = {
  "gh-missing": true,
  "gh-unauthenticated": true,
  "glab-missing": true,
  "glab-unauthenticated": true,
  "unknown-forge": true,
  failed: true,
};

function isUnavailable(reason: unknown): reason is Unavailable {
  return typeof reason === "string" && Object.hasOwn(IS_UNAVAILABLE, reason);
}

type Failure = { problem: StoryPrProblem; host: string | null };

/** What a failed `/api/prs/one` read says: its 404 reason, or the forge reason a 502 names. */
function failureOf(error: unknown): Failure {
  if (!(error instanceof ApiError)) return { problem: "failed", host: null };
  const body = (error.body !== null && typeof error.body === "object" ? error.body : {}) as {
    unavailable?: unknown;
    error?: unknown;
    host?: unknown;
  };
  if (error.status === 404) {
    // `/api/prs/one` 404s for two reasons; its `error` tells them apart.
    if (body.error === "Repo not found") return { problem: "unlinked", host: null };
    if (body.error === "Project not found") return { problem: "project-missing", host: null };
    return { problem: "failed", host: null };
  }
  const host = typeof body.host === "string" && body.host ? body.host : null;
  return isUnavailable(body.unavailable) ? { problem: body.unavailable, host } : { problem: "failed", host: null };
}

/**
 * The PR a story names, live from `/api/prs/one` through the query cache (fresh for 15 s, so a
 * remounted header asks nothing); `refresh` refetches past the server's cache. A switch to
 * another story, or an unmount, aborts the read it leaves behind through the query signal.
 */
export function useStoryPr(project: string, repo: string, number: number): StoryPrStatus {
  const client = useQueryClient();
  // Set by ↻ and taken by the next fetch of this hook's query: that one read sends `fresh=1`,
  // and its answer lands under the same key. A later refetch (a revisit, a push) is plain again.
  const freshNext = useRef(false);
  const takeFresh = useCallback(() => {
    const fresh = freshNext.current;
    freshNext.current = false;
    return fresh;
  }, []);
  const { data, error, status, isFetching, refetch } = useQuery(
    prsQueries.one(project, repo, number, { takeFresh }),
  );

  const refresh = useCallback(() => {
    void (async () => {
      // A read already in flight would absorb the refetch and leave the flag for a later one:
      // stop it first, so ↻ always starts the fresh read.
      await client.cancelQueries({ queryKey: prsQueries.one(project, repo, number).queryKey, exact: true });
      freshNext.current = true;
      await refetch();
    })();
  }, [client, project, repo, number, refetch]);

  // A failed refetch keeps the last PR as `data`; the header shows the failure, as it did before.
  const failure = status === "error" ? failureOf(error) : null;
  return {
    pr: status === "success" ? data : null,
    problem: failure?.problem ?? null,
    host: failure?.host ?? null,
    loading: isFetching,
    refresh,
  };
}
