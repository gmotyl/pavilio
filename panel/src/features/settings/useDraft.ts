import { useState } from "react";

/**
 * Text drafted locally, committed on blur / Enter, so a half-typed host or
 * number is never saved. Follows the stored value while not focused.
 */
export function useDraft(stored: string, commit: (draft: string) => string) {
  const [draft, setDraft] = useState(stored);
  const [base, setBase] = useState(stored);
  const [focused, setFocused] = useState(false);
  if (stored !== base && !focused) {
    setBase(stored);
    setDraft(stored);
  }
  return {
    value: draft,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDraft(e.target.value),
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      if (draft === base) return;
      const shown = commit(draft);
      setBase(shown);
      setDraft(shown);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") e.currentTarget.blur();
    },
  };
}
