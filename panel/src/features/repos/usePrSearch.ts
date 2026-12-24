import { useMemo, useRef, useState } from "react";
import type { PrFilter } from "../../preferences/declarations";
import { focusFirstRow } from "./PrRow";
import { parsePrQuery, searchPrs } from "./prSearch";
import type { PrsState, PullRequest } from "./usePrs";

/** One surface's search: its own text, the PRs it finds under `filter`, and the field's keys. */
export function usePrSearch(project: string, prs: PrsState, filter: PrFilter, onOpen: (pr: PullRequest) => void) {
  const [text, setText] = useState("");
  // The tab stays mounted across a project switch. Reset during render, so the old text never narrows the new list.
  const [textProject, setTextProject] = useState(project);
  if (textProject !== project) {
    setTextProject(project);
    setText("");
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const found = useMemo(() => searchPrs(prs.all, filter, text), [prs.all, filter, text]);
  const query = useMemo(() => parsePrQuery(text), [text]);
  return {
    found,
    query,
    listRef,
    /** `PrFilter`'s `search`. */
    field: {
      text,
      setText,
      inputRef,
      onEnter: () => {
        // An error replaces the rows but keeps the cached PRs: open only what is on screen.
        if (!prs.error && found.prs.length > 0) onOpen(found.prs[0]);
      },
      onArrowDown: () => focusFirstRow(listRef.current),
    },
  };
}
