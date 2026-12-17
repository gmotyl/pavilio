import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { codeQueries, type DefinitionLocation } from "../../lib/query/keys";

export type { DefinitionLocation };

interface Entry {
  file: string;
  line: number;
}

interface Options {
  /** Repo or worktree directory the definition lookup runs in. */
  root: string;
  /** File open in the viewer. */
  file: string | null;
  open: (file: string, line: number) => void;
}

const NOTICE_MS = 2000;
const STACK_MAX = 50;

const same = (a: Entry | undefined, b: Entry) => !!a && a.file === b.file && a.line === b.line;

/**
 * Go-to-definition with an in-memory Back stack. Mount per root: a new repo or
 * worktree starts with an empty stack.
 */
export function useDefinitionNav({ root, file, open }: Options) {
  const [stack, setStack] = useState<Entry[]>([]);
  const [choices, setChoices] = useState<{ from: Entry; locations: DefinitionLocation[] } | null>(null);
  // Bumped per failure so a repeat restarts the timer; 0 = hidden.
  const [notice, setNotice] = useState(0);
  // Bumped on every lookup, file change, Back and unmount, so a late answer is dropped.
  const token = useRef(0);
  const client = useQueryClient();
  // The lookup in flight: a lookup has no observer, so retiring it aborts its request by hand.
  const inflight = useRef<QueryKey | null>(null);
  const cancel = useCallback(() => {
    token.current++;
    if (inflight.current) void client.cancelQueries({ queryKey: inflight.current, exact: true });
    inflight.current = null;
  }, [client]);

  useEffect(() => {
    cancel();
    setChoices(null);
  }, [file, cancel]);

  useEffect(() => cancel, [cancel]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(0), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  const jump = useCallback(
    (from: Entry, to: DefinitionLocation) => {
      setChoices(null);
      setNotice(0);
      // Landing where we stand, or re-pushing the top, would make Back a no-op.
      if (!same(from, { file: to.path, line: to.line })) setStack((s) => (same(s.at(-1), from) ? s : [...s, from].slice(-STACK_MAX)));
      open(to.path, to.line);
    },
    [open],
  );

  const onIdentifierClick = useCallback(
    (pos: { line: number; col: number }) => {
      if (!file) return;
      cancel();
      const mine = token.current;
      const lookup = codeQueries.definition(root, file, pos.line, pos.col);
      inflight.current = lookup.queryKey;
      const from = { file, line: pos.line };
      setChoices(null);
      // A lookup answered within the last 30 s is reused; a failed one is asked again.
      client
        .fetchQuery(lookup)
        .catch(() => [] as DefinitionLocation[])
        .then((locations) => {
          if (token.current !== mine) return;
          inflight.current = null;
          if (locations.length === 0) setNotice((n) => n + 1);
          else if (locations.length === 1) jump(from, locations[0]);
          else setChoices({ from, locations });
        });
    },
    [root, file, jump, cancel, client],
  );

  const back = useCallback(() => {
    const prev = stack.at(-1);
    if (!prev) return;
    cancel();
    setStack(stack.slice(0, -1));
    open(prev.file, prev.line);
  }, [stack, open, cancel]);

  const dismiss = useCallback(() => setChoices(null), []);

  return {
    onIdentifierClick,
    canBack: stack.length > 0,
    back,
    choices: choices?.locations ?? null,
    choose: (to: DefinitionLocation) => choices && jump(choices.from, to),
    dismiss,
    notice: notice > 0,
  };
}
