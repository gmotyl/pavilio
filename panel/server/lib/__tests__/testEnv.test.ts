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
