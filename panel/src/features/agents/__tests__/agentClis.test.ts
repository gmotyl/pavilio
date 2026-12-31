import { describe, expect, it } from "vitest";
import type { TerminalLauncher } from "../../../preferences/declarations";
import { agentCli, agentSummary, withAgentArgs, type RunAgent } from "../agentClis";

/** The command `withAgentArgs` gives a launcher that runs `command`. */
const commandFor = (command: string, agent: Omit<RunAgent, "cli">): string =>
  withAgentArgs({ name: "x", command }, { cli: "x", ...agent }).command;

describe("agentCli", () => {
  it("resolves a path-prefixed command with arguments", () => {
    expect(agentCli("/usr/local/bin/claude --foo")?.name).toBe("claude");
    expect(agentCli("  opencode")?.name).toBe("opencode");
    expect(agentCli("kilo")).toBeNull();
    expect(agentCli("")).toBeNull();
  });

  it("resolves a quoted executable path with spaces", () => {
    expect(agentCli('"/opt/AI Tools/claude" --foo')?.name).toBe("claude");
    expect(agentCli("'/opt/AI Tools/claude'")?.name).toBe("claude");
    expect(agentCli("/opt/AI\\ Tools/codex --foo")?.name).toBe("codex");
    expect(agentCli('"/opt/a \\"b\\"/opencode"')?.name).toBe("opencode");
    expect(agentCli("\t/usr/bin/claude")?.name).toBe("claude");
    expect(agentCli('"/opt/AI Tools/kilo"')).toBeNull();
  });

  it("lists each CLI's effort levels", () => {
    expect(agentCli("claude")?.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(agentCli("codex")?.efforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(agentCli("opencode")?.efforts).toEqual([]);
  });
});

describe("withAgentArgs", () => {
  it("claude takes model and effort", () => {
    expect(commandFor("claude", { model: "opus", effort: "high" })).toBe(
      "claude --model opus --effort high",
    );
    expect(commandFor("claude", { effort: "max" })).toBe("claude --effort max");
  });

  it("codex takes effort as a config override", () => {
    expect(commandFor("codex --no-daemon", { model: "gpt-6.1-sol", effort: "high" })).toBe(
      "codex --no-daemon --model gpt-6.1-sol -c model_reasoning_effort=high",
    );
  });

  it("opencode never gets an effort", () => {
    expect(commandFor("opencode", { model: "openai/gpt-6.1-sol", effort: "high" })).toBe(
      "opencode --model openai/gpt-6.1-sol",
    );
  });

  it("an unknown effort level is not passed", () => {
    expect(commandFor("codex", { model: "gpt-6.1-sol", effort: "max" })).toBe(
      "codex --model gpt-6.1-sol",
    );
    expect(commandFor("claude", { effort: "high; ls" })).toBe("claude");
  });

  it("a custom launcher is unchanged", () => {
    expect(commandFor("kilo --fast", { model: "opus", effort: "high" })).toBe("kilo --fast");
  });

  it("an unsafe model is one quoted word", () => {
    expect(commandFor("claude", { model: "my model", effort: "low" })).toBe(
      "claude --model 'my model' --effort low",
    );
    expect(commandFor("claude", { model: "it's" })).toBe("claude --model 'it'\\''s'");
  });

  it("blank fields pass nothing", () => {
    expect(commandFor("claude", {})).toBe("claude");
    expect(commandFor("claude", { model: " ", effort: "" })).toBe("claude");
  });

  it("keeps the launcher's other fields and does not touch the argument", () => {
    const launcher: TerminalLauncher = {
      name: "opencode",
      command: "opencode",
      promptFlag: "--prompt",
      runLoop: "{prompt}",
    };
    expect(withAgentArgs(launcher, { cli: "opencode", model: "m" })).toEqual({
      ...launcher,
      command: "opencode --model m",
    });
    expect(launcher.command).toBe("opencode");
  });
});

describe("agentSummary", () => {
  it("a summary leaves out blank fields", () => {
    expect(agentSummary({ cli: "claude", model: "opus", effort: "high" })).toBe("claude, opus, high");
    expect(agentSummary({ cli: "codex", effort: "low" })).toBe("codex, low");
    expect(agentSummary({ cli: "opencode", model: "", effort: " " })).toBe("opencode");
  });
});
