import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server, type ServerResponse } from "node:http";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "..", "speak-response-codex.mjs");
const FIXTURE = join(HERE, "fixtures", "codex-rollout.jsonl");

const TERMINAL_ID = "cell-7";
// An obvious dummy. A real token never belongs in a test, a fixture or a log.
const TEST_TOKEN = "test-token";

const SESSION_ID = "01a08c22-1e40-7d11-9c0a-6f7b2e5a4d31";

/**
 * The interpreter a login shell finds on this machine — the one codex hands
 * its hooks. Kept as a literal path rather than resolved through `sh -lc`,
 * because what matters is that it is an interpreter *older than ours*, not
 * which PATH happens to lead to it today.
 */
const LEGACY_NODE = "/usr/local/bin/node";
const LEGACY_NODE_VERSION = (() => {
  const probe = spawnSync(LEGACY_NODE, ["--version"], { encoding: "utf8" });
  return probe.status === 0 ? probe.stdout.trim() : null;
})();
const LEGACY_NODE_MAJOR =
  LEGACY_NODE_VERSION === null ? null : Number(LEGACY_NODE_VERSION.replace(/^v/, "").split(".")[0]);

/**
 * The fixture's two assistant messages, both after the same user turn.
 * `COMMENTARY` is what the turn says on its way through the work —
 * `phase: "commentary"` — and `ANSWER` is what it ends with, which is also the
 * `last_agent_message` its `task_complete` record carries. Taking the newest
 * message by position picks the commentary on any turn whose answer has not
 * been flushed yet, which is the bug PR #97 fixed for Claude Code.
 */
const COMMENTARY = "Finalizing the registry and note changes, then committing.";
const ANSWER = "Notes and registry updated, and the batch is committed as 4f2a91c.";

/**
 * What codex hands the hook directly, as the `Stop` payload's
 * `last_assistant_message`. Deliberately *different* from `ANSWER`, the answer
 * sitting in the rollout: the two only ever agree a good ten seconds after the
 * hook has exited, so every test below that expects one of them is asserting
 * which source was consulted.
 */
const PAYLOAD_ANSWER = "Batch processed; the commit is 9e1c04d.";

/** A real user turn, as codex records it: a `message` item with `input_text`. */
function userTurn(text: string) {
  return {
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
  };
}

function assistantMessage(text: string, phase: "commentary" | "final_answer") {
  return {
    type: "response_item",
    payload: {
      type: "message",
      id: `msg-${phase}`,
      role: "assistant",
      phase,
      content: [{ type: "output_text", text }],
    },
  };
}

/** codex's own record of "the turn ended, and this is what it ended with". */
function taskComplete(text: string) {
  return {
    type: "event_msg",
    payload: {
      type: "task_complete",
      turn_id: "turn-1",
      last_agent_message: text,
      started_at: 1789185601,
      completed_at: 1789185611,
      duration_ms: 10_000,
      time_to_first_token_ms: 2400,
    },
  };
}

function writeRollout(name: string, entries: unknown[]): string {
  const file = join(scratch, name);
  writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  return file;
}

interface CapturedRequest {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  body: string;
}

let server: Server | undefined;
let panelUrl = "";
let captured: CapturedRequest[] = [];
/**
 * Agent-binding PUTs, kept apart from `captured` so every assertion on
 * `captured` keeps meaning "the utterance posts".
 */
let binds: CapturedRequest[] = [];
let scratch: string;

/** The bind route's path shape: `PUT /api/terminal/sessions/:id/agent`. */
const BIND_PATH = /^\/api\/terminal\/sessions\/[^/]+\/agent$/;

/**
 * Stand-in panel. `respond` decides the answer; `hang` accepts the body and
 * then never answers at all, which is what the timeout case needs. Bind PUTs
 * land in `binds`, answered by `bind` — or never, with `bindHang`.
 */
async function listenAsPanel(
  respond: (res: ServerResponse) => void = (res) => res.writeHead(204).end(),
  {
    hang = false,
    bind = (res) => res.writeHead(204).end(),
    bindHang = false,
  }: { hang?: boolean; bind?: (res: ServerResponse) => void; bindHang?: boolean } = {},
): Promise<void> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const request = {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      if (BIND_PATH.test(req.url ?? "")) {
        binds.push(request);
        if (bindHang) return;
        bind(res);
        return;
      }
      captured.push(request);
      if (hang) return;
      respond(res);
    });
  });
  await new Promise<void>((resolve) => {
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  panelUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

/** A port nothing is listening on: bind one, note it, then give it back. */
async function unusedPanelUrl(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

interface HookRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Spawn the hook and wait for it to exit. Asynchronous on purpose: `spawnSync`
 * would block this process's event loop, so the stand-in panel above could
 * never accept the connection and every request would time out.
 */
/**
 * Which interpreter runs the hook, and with which flags.
 *
 * Not a knob for its own sake: codex re-resolves `node` through a **login
 * shell** before spawning its hooks, so the interpreter the hook gets is
 * whatever that shell's PATH finds — on this machine `/usr/local/bin/node`
 * v16.13.2, not the fnm v20/v22 the panel and this suite run under. The two
 * guard tests at the bottom of this file exist to run the hook the way codex
 * actually runs it, so a dependency on a modern global (`fetch`,
 * `AbortSignal.timeout`) cannot creep back in unnoticed.
 */
interface Interpreter {
  execPath?: string;
  execArgv?: string[];
}

function run(
  payload: unknown,
  env: Record<string, string | undefined> = {},
  { execPath = process.execPath, execArgv = [] }: Interpreter = {},
): Promise<HookRun> {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    PAVILIO_TERMINAL_ID: TERMINAL_ID,
    PAVILIO_PANEL_URL: panelUrl,
    // The suite owns the token: never inherit one from the developer's shell.
    PANEL_TOKEN: undefined,
    // ...and never let the developer's own rollouts answer the fallback walk.
    CODEX_HOME: join(scratch, "codex-home"),
    ...env,
  };
  for (const key of Object.keys(childEnv)) {
    if (childEnv[key] === undefined) delete childEnv[key];
  }

  const child = spawn(execPath, [...execArgv, HOOK], {
    env: childEnv as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload));

  return new Promise<HookRun>((resolve) => {
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function stopPayload(transcriptPath: string) {
  return {
    hook_event_name: "Stop",
    session_id: SESSION_ID,
    turn_id: "turn-1",
    transcript_path: transcriptPath,
    cwd: "/root/git/prv/pavilio",
    model: "gpt-5-codex",
  };
}

/**
 * The same payload as codex 0.154.0 actually sends it — with the finished
 * answer included. `message` is `unknown` on purpose: the fallback has to hold
 * for a build that sends the field as something other than a filled-in string.
 */
function stopPayloadWith(transcriptPath: string, message: unknown) {
  return { ...stopPayload(transcriptPath), last_assistant_message: message };
}

beforeEach(() => {
  captured = [];
  binds = [];
  panelUrl = "";
  scratch = mkdtempSync(join(tmpdir(), "pavilio-speak-response-codex-"));
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  rmSync(scratch, { recursive: true, force: true });
});

describe("speak-response-codex", () => {
  it("posts the task_complete answer for a finished turn", async () => {
    await listenAsPanel();

    const result = await run(stopPayload(FIXTURE));

    expect(result.status).toBe(0);
    expect(captured).toHaveLength(1);
    expect(captured[0].method).toBe("POST");
    expect(captured[0].url).toBe("/api/speech/utterance");
    expect(JSON.parse(captured[0].body)).toEqual({
      sessionId: TERMINAL_ID,
      text: ANSWER,
    });
  });

  it("posts the answer, not the commentary that preceded it in the same turn", async () => {
    // One turn, two assistant messages, both after the same user turn. The
    // commentary is the *newest* message record here — codex writes the final
    // answer's record and its `task_complete` together, so a turn caught before
    // that flush ends at the announcement. `task_complete` is the only record
    // that says which of the two ended the turn.
    await listenAsPanel();
    const rollout = writeRollout("commentary-then-answer.jsonl", [
      userTurn("process the note batch and commit it"),
      assistantMessage(COMMENTARY, "commentary"),
      taskComplete(ANSWER),
      assistantMessage(COMMENTARY, "commentary"),
    ]);

    const result = await run(stopPayload(rollout));

    expect(result.status).toBe(0);
    expect(captured).toHaveLength(1);
    const { text } = JSON.parse(captured[0].body) as { text: string };
    expect(text).toBe(ANSWER);
    expect(text).not.toBe(COMMENTARY);

    // And the same on the fixture, which carries the realistic ordering.
    captured = [];
    const onFixture = await run(stopPayload(FIXTURE));
    expect(onFixture.status).toBe(0);
    expect(captured).toHaveLength(1);
    expect((JSON.parse(captured[0].body) as { text: string }).text).toBe(ANSWER);
  });

  it("posts the payload's answer, not the older one still sitting in the rollout", async () => {
    // The regression test for the bug this hook shipped with. codex appends the
    // turn's `task_complete` to the rollout roughly ten seconds AFTER the Stop
    // hook has run and exited, so the newest one in the file at hook time is the
    // PREVIOUS turn's — a valid, well-formed, wrong record. The fixture stands in
    // for exactly that: its `task_complete` is ANSWER, and the turn that just
    // ended said PAYLOAD_ANSWER. The payload wins.
    await listenAsPanel();

    const result = await run(stopPayloadWith(FIXTURE, PAYLOAD_ANSWER));

    expect(result.status).toBe(0);
    expect(captured).toHaveLength(1);
    const { text } = JSON.parse(captured[0].body) as { text: string };
    expect(text).toBe(PAYLOAD_ANSWER);
    expect(text).not.toBe(ANSWER);
  });

  it("posts the payload's answer without needing the rollout at all", async () => {
    // The point of preferring the payload is that the file leaves the hot path
    // entirely: there is nothing to wait for and nothing to be stale. A rollout
    // that does not exist yet, and one holding only the previous turn's answer
    // under an unfinished turn, both speak — where the scan would have gone
    // silent on each.
    await listenAsPanel();

    const missing = join(scratch, "not-written-yet.jsonl");
    const unfinished = writeRollout("unfinished-with-payload.jsonl", [
      userTurn("say one sentence"),
      taskComplete("This is the previous turn's answer."),
      userTurn("process the note batch and commit it"),
      assistantMessage(COMMENTARY, "commentary"),
    ]);

    for (const path of [missing, unfinished]) {
      const result = await run(stopPayloadWith(path, PAYLOAD_ANSWER));
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    }

    expect(captured).toHaveLength(2);
    for (const request of captured) {
      expect(JSON.parse(request.body)).toEqual({ sessionId: TERMINAL_ID, text: PAYLOAD_ANSWER });
    }
  });

  it("falls back to the rollout when the payload's answer is empty or not a string", async () => {
    // Preferring the payload must not mean trusting it blindly: an older codex
    // sends no such field at all, and a future one could send it empty or as
    // something that is not a string. None of those is an utterance — speaking
    // an empty one would replace the panel's last good line with silence — so
    // each falls through to the scan the hook already had.
    await listenAsPanel();

    for (const message of ["", "   ", null, 42, { text: ANSWER }, [ANSWER]]) {
      const result = await run(stopPayloadWith(FIXTURE, message));
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    }

    expect(captured).toHaveLength(6);
    for (const request of captured) {
      expect(JSON.parse(request.body)).toEqual({ sessionId: TERMINAL_ID, text: ANSWER });
    }
  });

  it("posts nothing when the turn has no task_complete yet", async () => {
    // The state the rollout is in when `Stop` fires on a slow flush: the user
    // turn and the announcement are there, the answer is not. Speaking the
    // previous turn's answer here is indistinguishable, to the listener, from
    // speaking the right one — so the only honest answer is silence.
    await listenAsPanel();
    const rollout = writeRollout("unfinished.jsonl", [
      userTurn("say one sentence"),
      taskComplete("This is the previous turn's answer."),
      userTurn("process the note batch and commit it"),
      assistantMessage(COMMENTARY, "commentary"),
    ]);

    const silent = await run(stopPayload(rollout));

    expect(silent.status).toBe(0);
    expect(silent.stdout).toBe("");
    expect(silent.stderr).toBe("");
    expect(captured).toHaveLength(0);

    // ...and it is a wait, not a single read: a `task_complete` appended while
    // the hook is still running is picked up and spoken.
    const appended = writeRollout("appended.jsonl", [
      userTurn("process the note batch and commit it"),
      assistantMessage(COMMENTARY, "commentary"),
    ]);
    const append = setTimeout(() => {
      appendFileSync(appended, `${JSON.stringify(taskComplete(ANSWER))}\n`);
    }, 100);
    const spoken = await run(stopPayload(appended));
    clearTimeout(append);

    expect(spoken.status).toBe(0);
    expect(captured).toHaveLength(1);
    expect(JSON.parse(captured[0].body)).toEqual({ sessionId: TERMINAL_ID, text: ANSWER });
  });

  it("posts nothing and exits 0 without PAVILIO_TERMINAL_ID", async () => {
    await listenAsPanel();

    const result = await run(stopPayload(FIXTURE), { PAVILIO_TERMINAL_ID: undefined });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(captured).toHaveLength(0);
    expect(binds).toHaveLength(0);
  });

  it("finds the rollout by session id when the payload carries no transcript_path", async () => {
    // context-mode's own codex hook asserts the payload has no path at all and
    // walks the sessions tree instead. That is stale for 0.153.0, but the walk
    // is kept as the fallback for the build where it is true.
    await listenAsPanel();
    const home = join(scratch, "codex-home");
    const day = join(home, "sessions", "2026", "09", "11");
    mkdirSync(day, { recursive: true });
    writeFileSync(
      join(day, `rollout-2026-09-11T08-00-00-${SESSION_ID}.jsonl`),
      `${[userTurn("process the note batch and commit it"), taskComplete(ANSWER)]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    // A neighbour from another session, to prove the match is on the id and not
    // on "the only rollout lying around".
    writeFileSync(
      join(day, "rollout-2026-09-11T09-00-00-01a08c22-dead-beef-9c0a-000000000000.jsonl"),
      `${[userTurn("something else"), taskComplete("Another session's answer.")]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );

    const { transcript_path: _dropped, ...withoutPath } = stopPayload(FIXTURE);
    const result = await run(withoutPath);

    expect(result.status).toBe(0);
    expect(captured).toHaveLength(1);
    expect(JSON.parse(captured[0].body)).toEqual({ sessionId: TERMINAL_ID, text: ANSWER });
  });

  it("exits 0 when the rollout is missing or malformed", async () => {
    await listenAsPanel();

    const missing = join(scratch, "not-here.jsonl");
    const malformed = join(scratch, "malformed.jsonl");
    writeFileSync(malformed, '{not json at all\n\n{"type":"event_msg"\n');
    const empty = join(scratch, "empty.jsonl");
    writeFileSync(empty, "");
    const noAnswer = writeRollout("no-answer.jsonl", [
      userTurn("process the note batch and commit it"),
      taskComplete(""),
    ]);

    for (const payload of [
      stopPayload(missing),
      stopPayload(malformed),
      stopPayload(empty),
      stopPayload(noAnswer),
      stopPayload(scratch), // a directory, not a file
      {}, // no rollout named, and no session id to find one by
      "", // empty stdin
      "{ not json", // unparseable stdin
    ]) {
      const result = await run(payload);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    }
    expect(captured).toHaveLength(0);
  });

  it("exits 0 when the panel is unreachable", async () => {
    panelUrl = await unusedPanelUrl();

    const refused = await run(stopPayload(FIXTURE), { PANEL_TOKEN: TEST_TOKEN });

    expect(refused.status).toBe(0);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toBe("");

    // Slow past the timeout: the panel reads the body and then goes quiet
    // forever. The request is abandoned, not awaited.
    await listenAsPanel(() => {}, { hang: true });
    const startedAt = Date.now();
    const hung = await run(stopPayload(FIXTURE));
    const elapsed = Date.now() - startedAt;

    expect(hung.status).toBe(0);
    expect(hung.stdout).toBe("");
    expect(hung.stderr).toBe("");
    expect(captured).toHaveLength(1);
    expect(elapsed).toBeLessThan(5_000);

    // ...and a panel that simply rejects the body is just as silent.
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    captured = [];
    await listenAsPanel((res) => res.writeHead(413).end());
    const rejected = await run(stopPayload(FIXTURE));

    expect(rejected.status).toBe(0);
    expect(rejected.stdout).toBe("");
    expect(rejected.stderr).toBe("");
  });

  it("sends the bearer token only when PANEL_TOKEN is set", async () => {
    await listenAsPanel();

    const tokened = await run(stopPayload(FIXTURE), { PANEL_TOKEN: TEST_TOKEN });
    const untokened = await run(stopPayload(FIXTURE));

    expect(tokened.status).toBe(0);
    expect(untokened.status).toBe(0);
    expect(captured).toHaveLength(2);
    // Bearer from the PTY environment — `hasValidToken` accepts exactly this.
    expect(captured[0].authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(captured[1].authorization).toBeUndefined();
  });

  it("warns once on 401 without printing the token", async () => {
    await listenAsPanel((res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
    });

    const result = await run(stopPayload(FIXTURE), { PANEL_TOKEN: TEST_TOKEN });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    const lines = result.stderr.split("\n").filter((line) => line.trim() !== "");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("401");
    expect(lines[0]).toContain("PANEL_TOKEN");
    // A diagnostic that leaks the credential it is complaining about is worse
    // than no diagnostic at all.
    expect(result.stderr).not.toContain(TEST_TOKEN);
  });
  /**
   * Removes the global `fetch` before the hook loads. A preload rather than
   * `--no-experimental-fetch`: Node 26 dropped that flag (fetch graduated).
   */
  const NO_FETCH = ["--import", "data:text/javascript,delete globalThis.fetch"];

  /**
   * Does NO_FETCH still leave this Node without `fetch`? Probed rather than
   * assumed, because a removal that silently fails turns the guard below into
   * a test that passes no matter what the hook does.
   */
  async function fetchCanBeDisabled(): Promise<boolean> {
    const probe = spawnSync(
      process.execPath,
      [...NO_FETCH, "-e", "process.exit(typeof fetch === 'undefined' ? 0 : 3)"],
      { stdio: "ignore" },
    );
    return probe.status === 0;
  }

  it("posts on an interpreter that has no global fetch", async () => {
    // The regression this file exists to prevent: the emitter posted through
    // `fetch`, codex handed it a Node with no `fetch`, the catch-all swallowed
    // the ReferenceError and the hook exited 0 with nothing said and nothing
    // logged. Any future reach for `fetch` reproduces it here instead of in
    // the user's terminal.
    //
    // Asserted, not skipped: if a future Node stops honouring NO_FETCH this
    // test fails loudly and a human moves the guard to the old-interpreter
    // test below, rather than the guard quietly becoming a no-op.
    expect(await fetchCanBeDisabled()).toBe(true);
    await listenAsPanel();

    const result = await run(stopPayload(FIXTURE), {}, { execArgv: NO_FETCH });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(captured).toHaveLength(1);
    expect(captured[0].method).toBe("POST");
    expect(captured[0].url).toBe("/api/speech/utterance");
    expect(JSON.parse(captured[0].body)).toEqual({ sessionId: TERMINAL_ID, text: ANSWER });
  });

  it.skipIf(LEGACY_NODE_MAJOR === null || LEGACY_NODE_MAJOR > 16)(
    `posts under the pre-fetch interpreter a login shell resolves (${LEGACY_NODE}${
      LEGACY_NODE_VERSION === null ? "" : ` ${LEGACY_NODE_VERSION}`
    })`,
    async () => {
      // The real thing, not a flag approximating it: this interpreter is what
      // `sh -lc 'which node'` answers for the accounts codex runs under here,
      // and it has neither `fetch` nor `AbortSignal.timeout` — the flag above
      // only takes the first of those away. Skipped where it is not installed,
      // since a machine without it cannot reproduce the failure mode anyway.
      await listenAsPanel();

      const result = await run(
        stopPayload(FIXTURE),
        { PANEL_TOKEN: TEST_TOKEN },
        { execPath: LEGACY_NODE },
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      expect(captured).toHaveLength(1);
      expect(captured[0].method).toBe("POST");
      expect(captured[0].url).toBe("/api/speech/utterance");
      expect(captured[0].authorization).toBe(`Bearer ${TEST_TOKEN}`);
      expect(JSON.parse(captured[0].body)).toEqual({ sessionId: TERMINAL_ID, text: ANSWER });
      // The bind goes over the same `node:http` transport, so it survives too.
      expect(binds).toHaveLength(1);
    },
  );
  it("codex hook binds session_id and cwd from the payload", async () => {
    await listenAsPanel();

    const result = await run(stopPayload(FIXTURE), { PANEL_TOKEN: TEST_TOKEN });

    expect(result.status).toBe(0);
    expect(binds).toHaveLength(1);
    expect(binds[0].method).toBe("PUT");
    expect(binds[0].url).toBe(`/api/terminal/sessions/${TERMINAL_ID}/agent`);
    expect(binds[0].authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(JSON.parse(binds[0].body)).toEqual({
      kind: "codex",
      conversationId: SESSION_ID,
      cwd: "/root/git/prv/pavilio",
    });
    expect(captured).toHaveLength(1);
  });

  it("codex hook binds from rollout suffix when session_id is missing", async () => {
    await listenAsPanel();
    const rollout = writeRollout(`rollout-2026-09-11T08-00-00-${SESSION_ID}.jsonl`, [
      userTurn("process the note batch and commit it"),
      taskComplete(ANSWER),
    ]);
    const {
      session_id: _noId,
      cwd: _noCwd,
      ...withoutIdOrCwd
    } = stopPayload(rollout);

    const result = await run(withoutIdOrCwd);

    expect(result.status).toBe(0);
    expect(binds).toHaveLength(1);
    expect(JSON.parse(binds[0].body)).toEqual({
      kind: "codex",
      conversationId: SESSION_ID,
      // The hook inherits this suite's working directory.
      cwd: process.cwd(),
    });
    expect(captured).toHaveLength(1);
  });

  it("bind is sent on a turn without speakable text", async () => {
    await listenAsPanel();
    const noAnswer = writeRollout("no-answer.jsonl", [
      userTurn("process the note batch and commit it"),
      taskComplete(""),
    ]);

    const result = await run(stopPayload(noAnswer));

    expect(result.status).toBe(0);
    expect(captured).toHaveLength(0);
    expect(binds).toHaveLength(1);
    expect(JSON.parse(binds[0].body)).toMatchObject({ kind: "codex", conversationId: SESSION_ID });
  });

  it("a failing bind does not block the utterance post", async () => {
    for (const failing of [
      { bind: (res: ServerResponse) => res.writeHead(500).end() },
      { bindHang: true },
    ]) {
      captured = [];
      binds = [];
      await listenAsPanel(undefined, failing);

      const startedAt = Date.now();
      const result = await run(stopPayloadWith(FIXTURE, PAYLOAD_ANSWER));
      const elapsed = Date.now() - startedAt;

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(binds).toHaveLength(1);
      expect(captured).toHaveLength(1);
      expect(JSON.parse(captured[0].body)).toEqual({
        sessionId: TERMINAL_ID,
        text: PAYLOAD_ANSWER,
      });
      expect(elapsed).toBeLessThan(3_000);

      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });
});
