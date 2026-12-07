/**
 * Scope key for the cross-project terminals page. Shared verbatim with
 * `useTerminalMaximized("__all__")` and the shipped `panel-terminal-order-__all__`
 * key, so it cannot be renamed without orphaning stored state. Invariant: no
 * project may be named `__all__` — it would share order/layout storage with
 * this page. Also the scope of that page's remembered focus.
 */
export const ALL_SCOPE = "__all__";
