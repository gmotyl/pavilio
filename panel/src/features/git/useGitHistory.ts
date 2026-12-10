import { useEffect, useState } from "react";
import { statusMessage } from "../../lib/api/client";
import { gitApi } from "../../lib/api/git";

export interface Commit {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  date: string;
}

export interface CommitFile {
  status: string;
  path: string;
}

export type GitLog =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; commits: Commit[] };

/** The latest commits of a repo (workspace repo when undefined); a new `attempt` refetches. */
export function useGitLog(repo?: string, limit = 30, attempt = 0): GitLog {
  const [log, setLog] = useState<GitLog>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    setLog({ status: "loading" });
    gitApi
      .log(limit, repo)
      .then(
        (commits) => !cancelled && setLog({ status: "ready", commits }),
        (e: unknown) => !cancelled && setLog({ status: "error", error: statusMessage(e) }),
      );
    return () => {
      cancelled = true;
    };
  }, [repo, limit, attempt]);
  return log;
}

const NONE: CommitFile[] = [];

/** Files one commit touched; empty (and loading) until the answer for this sha arrives. A new `attempt` refetches. */
export function useCommitFiles(repo: string | undefined, sha: string | null, attempt = 0) {
  const [got, setGot] = useState<{ key: string; files: CommitFile[]; error?: string } | null>(null);
  const key = sha ? `${repo ?? ""}\0${sha}` : null;
  useEffect(() => {
    if (!sha || !key) return;
    let cancelled = false;
    gitApi
      .commitFiles(sha, repo)
      .then(
        (files) => !cancelled && setGot({ key, files }),
        (e: unknown) => !cancelled && setGot({ key, files: NONE, error: statusMessage(e) }),
      );
    return () => {
      cancelled = true;
    };
  }, [key, attempt]);
  const ready = !!key && got?.key === key;
  return { files: ready ? got.files : NONE, error: ready ? got.error : undefined, loading: !!key && !ready };
}
