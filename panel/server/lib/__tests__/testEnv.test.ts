import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { hermeticEnv } from "../testEnv";

const SANDBOX = "/tmp/pavilio-test-sandbox";
const PINNED = {
  NODE_ENV: "test",
  PANEL_AUTH_STATE_DIR: join(SANDBOX, "state"),
  PAVILIO_PASTE_DIR: join(SANDBOX, "pastes"),
};

describe("hermeticEnv", () => {
  it("hermeticEnv — strips panel-owned variables and pins the rest", () => {
    const rows: Array<{
      name: string;
      env: Record<string, string | undefined>;
      unset: string[];
    }> = [
      {
        name: "panel-terminal env",
        env: {
          HOME: "/Users/u",
          PATH: "/usr/bin",
          PAVILIO_CANONICAL_ROOT: "/elsewhere",
          PAVILIO_PANEL_URL: "http://127.0.0.1:3000",
          PAVILIO_TERMINAL_ID: "t1",
          PAVILIO_PASTE_DIR: "/real/pastes",
          PANEL_PORT: "3000",
          PANEL_TOKEN: "secret",
          PANEL_AUTH_STATE_DIR: "/Users/u/.panel",
          CODEX_HOME: "/Users/u/.codex",
        },
        unset: [
          "CODEX_HOME",
          "PANEL_PORT",
          "PANEL_TOKEN",
          "PAVILIO_CANONICAL_ROOT",
          "PAVILIO_PANEL_URL",
          "PAVILIO_TERMINAL_ID",
        ],
      },
      {
        name: "agent-shell env with NODE_ENV=development",
        env: {
          NODE_ENV: "development",
          PATH: "/usr/bin",
          PAVILIO_CANONICAL_ROOT: "/elsewhere",
        },
        unset: ["PAVILIO_CANONICAL_ROOT"],
      },
      {
        name: "speech engines set up in the shell",
        env: { OPENAI_TTS_BASE_URL: "http://127.0.0.1:8890", AZURE_SPEECH_KEY: "secret", PATH: "/usr/bin" },
        unset: ["AZURE_SPEECH_KEY", "OPENAI_TTS_BASE_URL"],
      },
      { name: "clean env", env: {}, unset: [] },
      {
        name: "unrelated CLAUDE_/HOME/TZ/GIT_ keys",
        env: {
          CLAUDE_CODE_ENTRYPOINT: "cli",
          CLAUDE_PROJECT_DIR: "/p",
          HOME: "/Users/u",
          PATH: "/usr/bin",
          TZ: "Europe/Warsaw",
          GIT_AUTHOR_NAME: "x",
          GIT_DIR: "/repo/.git",
        },
        unset: [],
      },
      {
        name: "future PANEL_NEW_THING",
        env: { PANEL_NEW_THING: "1" },
        unset: ["PANEL_NEW_THING"],
      },
    ];

    for (const row of rows) {
      const plan = hermeticEnv(row.env, SANDBOX);
      expect([...plan.unset].sort(), row.name).toEqual([...row.unset].sort());
      expect(plan.set, row.name).toEqual(PINNED);
    }
  });

  it("hermeticEnv — drops the git-core dir a hook prepends to PATH", () => {
    // Git runs hooks with GIT_EXEC_PATH set and its directory first on PATH, so
    // `git` resolves to libexec/git-core/git. That binary only finds its helpers
    // (git-upload-pack, git-receive-pack) through GIT_EXEC_PATH; a suite that
    // symlinks it into a sandbox bin and spawns it with a literal env gets
    // "git-upload-pack: command not found" on every local fetch and push.
    const core = "/Library/Developer/CommandLineTools/usr/libexec/git-core";
    const plan = hermeticEnv(
      { GIT_EXEC_PATH: core, PATH: `${core}:/opt/homebrew/bin:/usr/bin:${core}` },
      SANDBOX,
    );
    expect(plan.unset).toEqual(["GIT_EXEC_PATH"]);
    expect(plan.set).toEqual({ ...PINNED, PATH: "/opt/homebrew/bin:/usr/bin" });
  });

  it("hermeticEnv — keeps PATH as is without GIT_EXEC_PATH", () => {
    const core = "/usr/libexec/git-core";
    const plan = hermeticEnv({ PATH: `${core}:/usr/bin` }, SANDBOX);
    expect(plan.unset).toEqual([]);
    expect(plan.set).toEqual(PINNED);
  });

  it("hermeticEnv — leaves its input untouched", () => {
    const env = {
      NODE_ENV: "development",
      PAVILIO_PANEL_URL: "http://x",
      PANEL_AUTH_STATE_DIR: "/real",
      CODEX_HOME: "/c",
      HOME: "/h",
    };
    const before = { ...env };
    const processBefore = { ...process.env };
    const frozen = Object.freeze(env);
    hermeticEnv(frozen, SANDBOX);
    expect(env).toEqual(before);
    expect({ ...process.env }).toEqual(processBefore);
  });
});
