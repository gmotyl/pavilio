import { join } from "node:path";

/**
 * The rule the shared test setup applies so every run sees one environment,
 * whatever shell launched it. Panel-owned variables all carry these prefixes, so
 * a prefix rule covers future ones without upkeep.
 */
export const STRIPPED_PREFIXES: readonly string[] = ["PAVILIO_", "PANEL_"];

/** Read by the codex hook and setup scripts; not prefixed, so named. */
export const STRIPPED_NAMES: readonly string[] = ["CODEX_HOME"];

export interface HermeticEnvPlan {
  unset: string[];
  set: Record<string, string>;
}

/**
 * Pure: computes what to delete and what to pin; touches neither `process.env`
 * nor the filesystem. NODE_ENV is pinned, not stripped — vitest fills it only
 * when unset, and unset changes code paths. State dirs are pinned under the
 * sandbox so a test that forgets to set them cannot write the real folders.
 */
export function hermeticEnv(
  env: Readonly<Record<string, string | undefined>>,
  sandboxDir: string,
): HermeticEnvPlan {
  const set: Record<string, string> = {
    NODE_ENV: "test",
    PANEL_AUTH_STATE_DIR: join(sandboxDir, "state"),
    PAVILIO_PASTE_DIR: join(sandboxDir, "pastes"),
  };
  const unset = Object.keys(env).filter(
    (key) =>
      !Object.hasOwn(set, key) &&
      (STRIPPED_NAMES.includes(key) || STRIPPED_PREFIXES.some((p) => key.startsWith(p))),
  );
  return { unset, set };
}
