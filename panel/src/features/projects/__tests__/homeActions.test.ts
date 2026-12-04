import { describe, expect, it } from "vitest";
import type { HomeAction, TerminalLauncher } from "../../../preferences/declarations";
import { actionBlocker, actionRunLine, modelCli } from "../homeActions";

const LAUNCHERS: TerminalLauncher[] = [
  { name: "claude", command: "claude", runLoop: 'claude "/goal {prompt}"' },
  { name: "opencode", command: "opencode", promptFlag: "--prompt" },
  { name: "codex", command: "codex" },
  { name: "kilo", command: "kilo" },
];

const action = (
  runner: string,
  text: string,
  project = "workspace",
  model?: string,
): HomeAction => ({
  label: "x",
  runner,
  text,
  project,
  ...(model === undefined ? {} : { model }),
});

describe("actionRunLine", () => {
  it("agent action line has no run loop", () => {
    expect(actionRunLine(action("claude", "pavilio-note-batch"), LAUNCHERS)).toBe(
      "claude 'pavilio-note-batch'",
    );
  });

  it("prompt flag is used for opencode", () => {
    expect(actionRunLine(action("opencode", "hello"), LAUNCHERS)).toBe("opencode --prompt 'hello'");
  });

  it("shell action line is the text verbatim", () => {
    expect(actionRunLine(action("shell", "pnpm pull"), LAUNCHERS)).toBe("pnpm pull");
  });

  it("is null for an unknown runner", () => {
    expect(actionRunLine(action("nope", "x"), LAUNCHERS)).toBeNull();
  });

  it("adds --model after the claude command", () => {
    expect(
      actionRunLine(action("claude", "pavilio-note-batch", "workspace", "sonnet"), LAUNCHERS),
    ).toBe("claude --model sonnet 'pavilio-note-batch'");
  });

  it("puts --model before the opencode prompt flag", () => {
    expect(
      actionRunLine(
        action("opencode", "hello", "workspace", "anthropic/claude-sonnet-5-5"),
        LAUNCHERS,
      ),
    ).toBe("opencode --model anthropic/claude-sonnet-5-5 --prompt 'hello'");
  });

  it("adds --model for codex", () => {
    expect(actionRunLine(action("codex", "hi", "workspace", "gpt-6.1-sol"), LAUNCHERS)).toMatch(
      /^codex --model gpt-6\.1-sol /,
    );
  });

  it("leaves the line unchanged without a model", () => {
    for (const runner of ["claude", "opencode", "codex", "kilo", "shell"]) {
      const withModel = { ...action(runner, "go"), model: undefined };
      expect(actionRunLine(withModel, LAUNCHERS)).toBe(actionRunLine(action(runner, "go"), LAUNCHERS));
    }
    expect(actionRunLine(action("codex", "go"), LAUNCHERS)).toBe("codex 'go'");
  });

  it("ignores the model for an unsupported launcher and for shell", () => {
    expect(actionRunLine(action("kilo", "go", "workspace", "sonnet"), LAUNCHERS)).toBe("kilo 'go'");
    expect(actionRunLine(action("shell", "pnpm pull", "workspace", "sonnet"), LAUNCHERS)).toBe(
      "pnpm pull",
    );
  });

  it("single-quotes a model with unsafe characters", () => {
    expect(actionRunLine(action("claude", "go", "workspace", "my model"), LAUNCHERS)).toBe(
      "claude --model 'my model' 'go'",
    );
    expect(actionRunLine(action("claude", "go", "workspace", "it's"), LAUNCHERS)).toBe(
      "claude --model 'it'\\''s' 'go'",
    );
  });
});

describe("modelCli", () => {
  it("modelCli resolves a path-prefixed command with arguments", () => {
    expect(modelCli("/usr/local/bin/claude --foo")?.name).toBe("claude");
    expect(modelCli("  opencode")?.name).toBe("opencode");
    expect(modelCli("kilo")).toBeNull();
    expect(modelCli("")).toBeNull();
  });

  it("modelCli resolves a quoted executable path with spaces", () => {
    expect(modelCli('"/opt/AI Tools/claude" --foo')?.name).toBe("claude");
    expect(modelCli("'/opt/AI Tools/claude'")?.name).toBe("claude");
    expect(modelCli("/opt/AI\\ Tools/codex --foo")?.name).toBe("codex");
    expect(modelCli('"/opt/a \\"b\\"/opencode"')?.name).toBe("opencode");
    expect(modelCli("\t/usr/bin/claude")?.name).toBe("claude");
    expect(modelCli('"/opt/AI Tools/kilo"')).toBeNull();
  });

  it("keeps a quoted launcher command verbatim when adding the model", () => {
    const launchers: TerminalLauncher[] = [{ name: "claude", command: '"/opt/AI Tools/claude"' }];
    expect(actionRunLine(action("claude", "go", "workspace", "sonnet"), launchers)).toBe(
      `"/opt/AI Tools/claude" --model sonnet 'go'`,
    );
  });
});

describe("actionBlocker", () => {
  it("blocker reports project missing and runner missing", () => {
    const projects = new Set(["workspace"]);
    expect(actionBlocker(action("claude", "x", "gone"), LAUNCHERS, projects)).toBe(
      "project missing",
    );
    expect(actionBlocker(action("nope", "x"), LAUNCHERS, projects)).toBe("runner missing");
    expect(actionBlocker(action("shell", "x"), LAUNCHERS, projects)).toBeNull();
    expect(actionBlocker(action("claude", "x"), LAUNCHERS, projects)).toBeNull();
  });
});
