import { join } from "node:path";
import type { KeyVar } from "./speech/secrets.js";

/**
 * The rule the shared test setup applies so every run sees one environment,
 * whatever shell launched it. Panel-owned variables all carry these prefixes, so
 * a prefix rule covers future ones without upkeep.
 */
export const STRIPPED_PREFIXES: readonly string[] = ["PAVILIO_", "PANEL_"];

/**
 * The speech engines' keys and server addresses. With one inherited, a suite that starts the panel
 * would call that server. A record, so the type check asks for every new variable.
 */
const SPEECH_VARS: Record<KeyVar, true> = {
  ELEVENLABS_API_KEY: true,
  CARTESIA_API_KEY: true,
  SPEECHIFY_API_KEY: true,
  AZURE_SPEECH_KEY: true,
  AZURE_SPEECH_REGION: true,
  OPENAI_TTS_BASE_URL: true,
  KOKORO_TTS_BASE_URL: true,
  POCKET_TTS_BASE_URL: true,
  POCKET_PL_TTS_BASE_URL: true,
  POCKET_VOICE_FILES_URL: true,
  POCKET_TTS_CLONING: true,
};

/** Not prefixed, so named. CODEX_HOME is read by the codex hook and setup scripts. */
export const STRIPPED_NAMES: readonly string[] = ["CODEX_HOME", ...Object.keys(SPEECH_VARS)];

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
  // Git runs hooks with GIT_EXEC_PATH set and that directory prepended to PATH,
  // so `git` resolves to libexec/git-core/git. Spawned with a literal env (as the
  // process-driving suites do) or symlinked elsewhere, that binary loses track of
  // its helpers and every local fetch/push fails with "git-upload-pack: command
  // not found". Drop both so `git` resolves as it does from a plain shell.
  const execPath = env.GIT_EXEC_PATH;
  if (execPath && env.PATH !== undefined) {
    set.PATH = env.PATH.split(":")
      .filter((entry) => entry !== execPath)
      .join(":");
  }
  const unset = Object.keys(env).filter(
    (key) =>
      !Object.hasOwn(set, key) &&
      (key === "GIT_EXEC_PATH" ||
        STRIPPED_NAMES.includes(key) ||
        STRIPPED_PREFIXES.some((p) => key.startsWith(p))),
  );
  return { unset, set };
}
