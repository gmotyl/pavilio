import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir, homedir, userInfo } from "node:os"
import {
  _resetAssignedNamesForTests,
  createSession,
  getSession,
  getSessionOwner,
  getSessionHome,
  listSessions,
  nudgeSession,
  shouldSuppressRecord,
  updateSession,
} from "../terminal-manager"
import {
  serializeReplay,
  flushReplay,
  _resetReplayForTests,
} from "../terminalReplay"
import { namesDir } from "../terminal-identity"
import { buildRunAsSpawnCommand } from "../terminal-run-as"

// Mutable, test-controlled stand-in for `listOsUsers()`'s real /etc/passwd
// read, and for `hasGitBindMount()`'s real filesystem check — `vi.hoisted`
// because `vi.mock` factories are hoisted above normal module-scope
// `let`/`const` declarations, so a factory that closes over a plain outer
// variable would read it before it's initialized. `hasGitBindMount` defaults
// true so every test not specifically about the fallback keeps exercising
// the normal translated-path behavior regardless of what the machine running
// the suite actually has under `/home/pavilio-runas-target`.
//
// The account is fictional on purpose: createSession routes through su only
// when the target differs from `userInfo().username`, so a real login name
// here would turn every run-as test into a direct spawn on that machine.
const mockOsUsers = vi.hoisted(() => ({
  users: [
    { username: "pavilio-runas-target", homeDir: "/home/pavilio-runas-target", shell: "/bin/bash", uid: 64001, gid: 64002 },
  ],
  hasGitBindMount: true,
}))

vi.mock("../os-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../os-users")>()
  return {
    ...actual,
    listOsUsers: () => mockOsUsers.users,
    hasGitBindMount: () => mockOsUsers.hasGitBindMount,
  }
})

// Fake node-pty: capture the onData callbacks registered against the
// most-recently-spawned pty so a test can drive PTY output deterministically
// without spawning a real shell.
let lastPtyDataCallbacks: Array<(data: string) => void> = []
// Recorder for the most recent spawn(file, args, options) call, so a test can
// assert on the env passed to node-pty without changing the fake's shape.
let lastSpawnCall: { file: string; args: string[]; options: Record<string, unknown> } | undefined
// The most-recently-spawned pty's onExit callback, so a test can simulate the
// shell exiting on its own (not via destroySession).
let lastPtyExitCallback: (() => void) | undefined
function emitPtyData(data: string): void {
  for (const cb of lastPtyDataCallbacks) cb(data)
}
// Every test in this file goes through createSession, and createSession
// always writes an identity file (writeName) regardless of which describe
// block is exercising it. Redirecting PANEL_AUTH_STATE_DIR must therefore be
// a file-level concern, not scoped to one describe block — otherwise any
// test outside that block resolves namesDir() to the real
// homedir()/.panel/terminals, and a failed assertion (which skips the
// trailing destroySession) leaks a file into the user's real home directory.
let previousStateDir: string | undefined
let tempDir: string
// Same file-level reasoning for PAVILIO_PANEL_URL, for a different reason:
// createSession now forwards it into the run-as command string, and a panel
// sets it on itself — so a suite run from inside a pavilio terminal inherits
// it and every run-as assertion below would see an extra assignment it did
// not build into its expectation. Cleared per test; the one test that is
// actually about the variable sets it itself.
let previousPanelUrl: string | undefined

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  tempDir = mkdtempSync(join(tmpdir(), "panel-terminal-manager-test-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  previousPanelUrl = process.env.PAVILIO_PANEL_URL
  delete process.env.PAVILIO_PANEL_URL
})

afterEach(() => {
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  if (previousPanelUrl === undefined) delete process.env.PAVILIO_PANEL_URL
  else process.env.PAVILIO_PANEL_URL = previousPanelUrl
  rmSync(tempDir, { recursive: true, force: true })
})

// Stand-in for the PTY dying: closeSession removes nothing itself, so tests
// that only need a session gone fire the exit handler the manager registered.
const ptyExitHandlers = new WeakMap<object, () => void>()
function destroySession(id: string): void {
  const session = getSession(id)
  if (session) ptyExitHandlers.get(session.pty)?.()
}

vi.mock("node-pty", () => ({
  spawn: (file: string, args: string[], options: Record<string, unknown>) => {
    lastSpawnCall = { file, args, options }
    const dataCallbacks: Array<(data: string) => void> = []
    lastPtyDataCallbacks = dataCallbacks
    const fakePty = {
      pid: 1234,
      onData: (cb: (data: string) => void) => {
        dataCallbacks.push(cb)
        return { dispose: () => {} }
      },
      onExit: (cb: () => void) => {
        lastPtyExitCallback = cb
        ptyExitHandlers.set(fakePty, cb)
        return { dispose: () => {} }
      },
      resize: () => {},
      kill: () => {},
      write: () => {},
    }
    return fakePty
  },
}))

describe("shouldSuppressRecord", () => {
  it.each<[string, number | undefined, number, boolean]>([
    ["false when suppressUntil is undefined", undefined, 1000, false],
    ["false when the window has expired", 999, 1000, false],
    ["false at the exact expiry boundary", 1000, 1000, false],
    ["true while the window is still open", 1700, 1000, true],
  ])("returns %s", (_label, suppressUntil, now, expected) => {
    expect(shouldSuppressRecord(suppressUntil, now)).toBe(expected)
  })
})

describe("nudgeSession", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-22T10:00:00Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("sets a 700ms suppression window that gates recordOutput", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "test" })
    const now = Date.now()
    const ok = nudgeSession(meta.id, 80, 24)
    expect(ok).toBe(true)

    // Directly exercise the gate the onData handler relies on.
    expect(shouldSuppressRecord(now + 700, now)).toBe(true)       // still open
    expect(shouldSuppressRecord(now + 700, now + 699)).toBe(true) // still open
    expect(shouldSuppressRecord(now + 700, now + 700)).toBe(false) // at boundary: open window closed

    destroySession(meta.id)
  })

  it("returns false when the session does not exist", () => {
    expect(nudgeSession("nonexistent", 80, 24)).toBe(false)
  })
})

describe("replay buffer wiring", () => {
  afterEach(() => {
    _resetReplayForTests()
    // guard against emitPtyData replaying a stale pty across tests
    lastPtyDataCallbacks = []
  })

  it("feeds PTY output into the session's replay buffer", async () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "test" })
    emitPtyData("REPLAY_ME")
    await flushReplay(meta.id)
    expect(serializeReplay(meta.id)).toContain("REPLAY_ME")
    destroySession(meta.id)
  })

  it("tears down the replay buffer on destroySession", async () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "test" })
    emitPtyData("GONE_SOON")
    await flushReplay(meta.id)
    destroySession(meta.id)
    expect(serializeReplay(meta.id)).toBe("")
  })
})

describe("spawn env", () => {
  it("spawn env carries PAVILIO_TERMINAL_ID matching the session id", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "alpha" })

    expect(lastSpawnCall).toBeDefined()
    const env = lastSpawnCall!.options.env as Record<string, string>
    expect(env.PAVILIO_TERMINAL_ID).toBe(meta.id)

    destroySession(meta.id)
  })

  it("spawn env still inherits process env and TERM", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "alpha" })

    const env = lastSpawnCall!.options.env as Record<string, string>
    expect(env.TERM).toBe("xterm-256color")
    expect(env.PATH).toBe(process.env.PATH)

    destroySession(meta.id)
  })

  it("spawn env carries PAVILIO_PANEL_URL as startPanel resolved it", () => {
    // startPanel writes the port it actually bound to into its own
    // environment, and this spread is the whole of the plumbing that gets it
    // to a normal terminal — and from there to the speech Stop hook, which
    // would otherwise post to a hard-coded 3010 that a stale panel may hold.
    // The file-level afterEach restores whatever the ambient value was.
    process.env.PAVILIO_PANEL_URL = "http://127.0.0.1:3012"
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "alpha" })

    const env = lastSpawnCall!.options.env as Record<string, string>
    expect(env.PAVILIO_PANEL_URL).toBe("http://127.0.0.1:3012")

    destroySession(meta.id)
  })
})

describe("default session names", () => {
  // The numbering itself is `nextSessionName`'s (`terminal-identity.test.ts`:
  // first session is 1, only the given project counts, lookalikes are
  // ignored). What is the manager's own is which `name` input reaches it:
  // absent or empty falls through to the allocator, anything else — "0"
  // included, which a truthiness check would drop — is kept verbatim.
  beforeEach(() => {
    _resetAssignedNamesForTests()
  })

  it.each([
    { name: undefined, expected: "contoso-1" },
    { name: "", expected: "contoso-1" },
    { name: "deploy-watch", expected: "deploy-watch" },
    { name: "0", expected: "0" },
  ])("an explicit name of $name gives the session $expected", ({ name, expected }) => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso", name })
    expect(meta.name).toBe(expected)
    destroySession(meta.id)
  })
})

describe("todo link", () => {
  it("a session created with a todo link lists it", () => {
    const todo = { project: "pavilio", taskId: "6j9g" }
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "pavilio", todo })
    const listed = listSessions().find((s) => s.id === meta.id)
    expect(listed?.todo).toEqual(todo)
    destroySession(meta.id)
  })

  it("stores a copy of the todo link, not the caller's object", () => {
    const todo = { project: "pavilio", taskId: "6j9g" }
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "pavilio", todo })
    todo.taskId = "mutated"
    const listed = listSessions().find((s) => s.id === meta.id)
    expect(listed?.todo).toEqual({ project: "pavilio", taskId: "6j9g" })
    destroySession(meta.id)
  })

  it("a session without a todo link has no todo field", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "pavilio" })
    const listed = listSessions().find((s) => s.id === meta.id)
    expect(listed).toBeDefined()
    expect("todo" in listed!).toBe(false)
    destroySession(meta.id)
  })
})

describe("session name allocator persists across the process", () => {
  // Isolate each test from the assigned-name record left behind by every
  // other test in this file — the record is deliberately never pruned in
  // production, so tests must reset it themselves to get a clean project
  // namespace.
  beforeEach(() => {
    _resetAssignedNamesForTests()
  })

  it("the highest-numbered session's number is not reused after it is destroyed", () => {
    const first = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    const second = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(first.name).toBe("contoso-1")
    expect(second.name).toBe("contoso-2")

    destroySession(second.id)

    const third = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(third.name).toBe("contoso-3")

    destroySession(first.id)
    destroySession(third.id)
  })

  it("an explicitly named session's number is not handed out again", () => {
    const explicit = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      name: "contoso-5",
    })
    destroySession(explicit.id)

    const next = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(next.name).toBe("contoso-6")

    destroySession(next.id)
  })

  it("renaming a session does not free its number", () => {
    const first = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    updateSession(first.id, { name: "deploy-watch" })

    const second = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(second.name).toBe("contoso-2")

    destroySession(first.id)
    destroySession(second.id)
  })
})

describe("identity file lifecycle", () => {
  // File-level beforeEach/afterEach (above) already redirects
  // PANEL_AUTH_STATE_DIR to a fresh temp dir per test — no per-describe
  // redirect needed here.

  function readIdentityFile(id: string): string | undefined {
    const file = join(namesDir(), id)
    if (!existsSync(file)) return undefined
    return readFileSync(file, "utf8")
  }

  it("creating a session writes its identity file", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(readIdentityFile(meta.id)).toBe(`${meta.name}\n`)
    destroySession(meta.id)
  })

  it("renaming a session rewrites its identity file", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    updateSession(meta.id, { name: "deploy-watch" })
    expect(readIdentityFile(meta.id)).toBe("deploy-watch\n")
    destroySession(meta.id)
  })

  it("moving a session changes only its project", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    const before = listSessions().find((s) => s.id === meta.id)!
    expect(updateSession(meta.id, { project: "wingtip" })).toBe(true)
    const after = listSessions().find((s) => s.id === meta.id)!
    expect(after).toEqual({ ...before, project: "wingtip" })
    expect(readIdentityFile(meta.id)).toBe(`${meta.name}\n`)
    destroySession(meta.id)
  })

  it("renaming an unknown session writes no file", () => {
    const ok = updateSession("00000000-0000-4000-8000-000000000000", { name: "ghost" })
    expect(ok).toBe(false)
    expect(readIdentityFile("00000000-0000-4000-8000-000000000000")).toBeUndefined()
  })

  it("destroying a session removes its identity file", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(readIdentityFile(meta.id)).toBeDefined()
    destroySession(meta.id)
    expect(readIdentityFile(meta.id)).toBeUndefined()
  })

  it("a session whose shell exits removes its identity file", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(readIdentityFile(meta.id)).toBeDefined()
    // Simulate the PTY exiting on its own (not via destroySession).
    lastPtyExitCallback?.()
    expect(readIdentityFile(meta.id)).toBeUndefined()
  })
})

describe("createSession with runAsUser", () => {
  const RUN_AS_USER = "pavilio-runas-target"
  const DEFAULT_TARGET_USER = {
    username: RUN_AS_USER,
    homeDir: "/home/pavilio-runas-target",
    shell: "/bin/bash",
    uid: 64001,
    gid: 64002,
  }

  afterEach(() => {
    // Restore the default mocked user list/bind-mount flag so a test that
    // swaps either in doesn't leak into later tests in this file.
    mockOsUsers.users = [DEFAULT_TARGET_USER]
    mockOsUsers.hasGitBindMount = true
  })

  function withWslDistroName(value: string | undefined, run: () => void): void {
    const previous = process.env.WSL_DISTRO_NAME
    if (value === undefined) delete process.env.WSL_DISTRO_NAME
    else process.env.WSL_DISTRO_NAME = value
    try {
      run()
    } finally {
      if (previous === undefined) delete process.env.WSL_DISTRO_NAME
      else process.env.WSL_DISTRO_NAME = previous
    }
  }

  it("createSession without runAsUser spawns directly, unchanged from today", () => {
    const meta = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })

    expect(lastSpawnCall!.file).not.toBe("su")
    expect(lastSpawnCall!.file).not.toBe("wsl.exe")
    expect(lastSpawnCall!.args).toEqual([])
    expect(lastSpawnCall!.options.cwd).toBe(process.cwd())

    destroySession(meta.id)
  })

  // wsl.exe -d <distro> -u <user>, invoked from a process already attached
  // to a real pty, hangs indefinitely and never produces a shell. These
  // accounts are plain Linux logins either way — WSL_DISTRO_NAME being set
  // on the panel process must not change which spawn mechanism is used.
  it.each([
    { distro: undefined, where: "on posix" },
    { distro: "Ubuntu", where: "under WSL_DISTRO_NAME" },
  ])("createSession with a valid runAsUser $where spawns the su form with a translated cwd, never wsl.exe", ({ distro }) => {
    withWslDistroName(distro, () => {
      const cwd = `${homedir()}/git/prv/pavilio`
      const meta = createSession({
        cwd,
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: RUN_AS_USER,
      })

      const translatedCwd = "/home/pavilio-runas-target/git/prv/pavilio"
      const expected = buildRunAsSpawnCommand({
        user: DEFAULT_TARGET_USER,
        cwd: translatedCwd,
        sessionId: meta.id,
      })

      expect(lastSpawnCall!.file).toBe("su")
      expect(lastSpawnCall!.args).toEqual(expected.args)
      expect(lastSpawnCall!.options.cwd).toBe(translatedCwd)

      destroySession(meta.id)
    })
  })

  // The fallback is the manager's own decision (`terminal-run-as` only prints
  // the notice it is handed). translateCwd blindly rewrites the path assuming
  // every account reaches the shared tree via its own ~/git; an account that
  // doesn't would otherwise get a translated cwd that doesn't exist, which
  // fails pty.spawn's own cwd chdir with a silent ENOENT before su/the shell
  // ever run. An account missing its ~/git link says nothing about a cwd that
  // was never going to be rewritten under that link in the first place.
  it.each([
    {
      label: "falls back to the target's home + a visible notice when it has no ~/git link",
      cwd: `${homedir()}/git/prv/pavilio`,
      spawnCwd: "/home/pavilio-runas-target",
      notice:
        "pavilio: pavilio-runas-target has no ~/git link yet, opening $HOME instead of the project directory (expected until that account is set up with the shared tree)",
    },
    {
      label: "does not fall back when translateCwd never fired (no known owner-git prefix)",
      cwd: "/opt/somewhere/else",
      spawnCwd: "/opt/somewhere/else",
      notice: undefined,
    },
  ])("createSession $label", ({ cwd, spawnCwd, notice }) => {
    mockOsUsers.hasGitBindMount = false
    const meta = createSession({
      cwd,
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: RUN_AS_USER,
    })

    const expected = buildRunAsSpawnCommand({
      user: DEFAULT_TARGET_USER,
      cwd: spawnCwd,
      sessionId: meta.id,
      notice,
    })

    expect(lastSpawnCall!.args).toEqual(expected.args)
    expect(lastSpawnCall!.args.join(" ").includes("echo ")).toBe(notice !== undefined)
    expect(lastSpawnCall!.options.cwd).toBe(spawnCwd)

    destroySession(meta.id)
  })

  it("createSession forwards the resolved panel URL into the su -c command, never the token", () => {
    // The spawn env below is spread from process.env, but `su -` throws that
    // away — a run-as terminal only sees what is written inline into the
    // command string. This is the path the speech hook was silently dying on.
    process.env.PAVILIO_PANEL_URL = "http://127.0.0.1:3012"
    const previousToken = process.env.PANEL_TOKEN
    process.env.PANEL_TOKEN = "not-a-real-token"
    try {
      const meta = createSession({
        cwd: `${homedir()}/git/prv/pavilio`,
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: RUN_AS_USER,
      })

      expect(lastSpawnCall!.file).toBe("su")
      // args[4] is the -c command string: `su --pty - <user> -c <command>`.
      expect(lastSpawnCall!.args.slice(0, 4)).toEqual(["--pty", "-", "pavilio-runas-target", "-c"])
      const command = lastSpawnCall!.args[4] as string
      expect(command).toContain("PAVILIO_PANEL_URL='http://127.0.0.1:3012'")
      // A `su -c` command line is world-readable in `ps aux`, so the URL may
      // ride there and the token may not.
      expect(command).not.toContain("PANEL_TOKEN")
      expect(command).not.toContain("not-a-real-token")

      destroySession(meta.id)
    } finally {
      if (previousToken === undefined) delete process.env.PANEL_TOKEN
      else process.env.PANEL_TOKEN = previousToken
    }
  })

  it("createSession with an unknown runAsUser falls back to direct spawn", () => {
    const meta = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: "no-such-user",
    })

    expect(lastSpawnCall!.file).not.toBe("su")
    expect(lastSpawnCall!.file).not.toBe("wsl.exe")
    expect(lastSpawnCall!.args).toEqual([])
    expect(lastSpawnCall!.options.cwd).toBe(process.cwd())

    destroySession(meta.id)
  })

  it("createSession with runAsUser resolving to the panel-owner account spawns directly, not wrapped", () => {
    // The owner is a normal discovered account too — the toolbar dropdown
    // lists every account including whichever one runs the panel, so a
    // match here must not route through the su/wsl.exe wrapper. Detected by
    // identity (`userInfo().username === matchedUser.username`), not by
    // comparing home-dir strings — see the $HOME-drift regression test below
    // for why a path comparison is the wrong proxy for "is the owner".
    const ownerHome = homedir()
    mockOsUsers.users = [
      DEFAULT_TARGET_USER,
      {
        username: userInfo().username,
        homeDir: ownerHome,
        shell: "/bin/zsh",
        uid: userInfo().uid,
        gid: userInfo().gid,
      },
    ]

    const meta = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: userInfo().username,
    })

    expect(lastSpawnCall!.file).not.toBe("su")
    expect(lastSpawnCall!.file).not.toBe("wsl.exe")
    expect(lastSpawnCall!.args).toEqual([])
    expect(lastSpawnCall!.options.cwd).toBe(process.cwd())

    destroySession(meta.id)
  })

  it("createSession recognizes the owner by username even when $HOME has drifted from the passwd homeDir", () => {
    // os.homedir() prefers $HOME over the passwd-recorded home directory, so
    // an overridden $HOME can make homedir() disagree with what /etc/passwd
    // (and thus `matchedUser.homeDir`) says — even though `matchedUser` is
    // genuinely the account running the panel. Owner detection must key off
    // identity (username), not this path string, or a $HOME override alone
    // would wrongly send an owner session through the su/wsl.exe wrapper.
    const realHome = homedir()
    const previousHome = process.env.HOME
    const driftedHome = mkdtempSync(join(tmpdir(), "panel-terminal-manager-home-drift-"))
    process.env.HOME = driftedHome
    try {
      expect(homedir()).not.toBe(realHome) // sanity: the drift actually took effect

      mockOsUsers.users = [
        DEFAULT_TARGET_USER,
        // Same account that's actually running this process, but with the
        // passwd-recorded home (not the drifted $HOME).
        {
          username: userInfo().username,
          homeDir: realHome,
          shell: "/bin/zsh",
          uid: userInfo().uid,
          gid: userInfo().gid,
        },
      ]

      const meta = createSession({
        cwd: process.cwd(),
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: userInfo().username,
      })

      expect(lastSpawnCall!.file).not.toBe("su")
      expect(lastSpawnCall!.file).not.toBe("wsl.exe")
      expect(lastSpawnCall!.args).toEqual([])
      expect(lastSpawnCall!.options.cwd).toBe(process.cwd())

      destroySession(meta.id)
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      rmSync(driftedHome, { recursive: true, force: true })
    }
  })

  it("identity file for a runAsUser session is written under that user's home, not the server's own", () => {
    const previousStateDirInTest = process.env.PANEL_AUTH_STATE_DIR
    delete process.env.PANEL_AUTH_STATE_DIR
    const otherHome = mkdtempSync(join(tmpdir(), "panel-terminal-manager-runas-home-"))
    mockOsUsers.users = [
      { username: RUN_AS_USER, homeDir: otherHome, shell: "/bin/bash", uid: 64001, gid: 64002 },
    ]
    try {
      const meta = createSession({
        cwd: process.cwd(),
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: RUN_AS_USER,
      })

      const identityFile = join(otherHome, ".panel", "terminals", meta.id)
      expect(existsSync(identityFile)).toBe(true)
      expect(readFileSync(identityFile, "utf8")).toBe(`${meta.name}\n`)
      // Not written under the server's own (real) home either.
      expect(existsSync(join(namesDir(), meta.id))).toBe(false)

      destroySession(meta.id)
    } finally {
      rmSync(otherHome, { recursive: true, force: true })
      if (previousStateDirInTest !== undefined) {
        process.env.PANEL_AUTH_STATE_DIR = previousStateDirInTest
      }
    }
  })

  it("identity file for a runAsUser session is removed from that user's home on destroySession", () => {
    const previousStateDirInTest = process.env.PANEL_AUTH_STATE_DIR
    delete process.env.PANEL_AUTH_STATE_DIR
    const otherHome = mkdtempSync(join(tmpdir(), "panel-terminal-manager-runas-home-"))
    mockOsUsers.users = [
      { username: RUN_AS_USER, homeDir: otherHome, shell: "/bin/bash", uid: 64001, gid: 64002 },
    ]
    try {
      const meta = createSession({
        cwd: process.cwd(),
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: RUN_AS_USER,
      })

      const identityFile = join(otherHome, ".panel", "terminals", meta.id)
      expect(existsSync(identityFile)).toBe(true)

      destroySession(meta.id)
      expect(existsSync(identityFile)).toBe(false)
    } finally {
      rmSync(otherHome, { recursive: true, force: true })
      if (previousStateDirInTest !== undefined) {
        process.env.PANEL_AUTH_STATE_DIR = previousStateDirInTest
      }
    }
  })

  it("renaming a runAsUser session rewrites the identity file under that user's home, not the server's own", () => {
    const previousStateDirInTest = process.env.PANEL_AUTH_STATE_DIR
    delete process.env.PANEL_AUTH_STATE_DIR
    const otherHome = mkdtempSync(join(tmpdir(), "panel-terminal-manager-runas-home-"))
    mockOsUsers.users = [
      { username: RUN_AS_USER, homeDir: otherHome, shell: "/bin/bash", uid: 64001, gid: 64002 },
    ]
    try {
      const meta = createSession({
        cwd: process.cwd(),
        cols: 80,
        rows: 24,
        project: "contoso",
        runAsUser: RUN_AS_USER,
      })

      updateSession(meta.id, { name: "deploy-watch" })

      const identityFile = join(otherHome, ".panel", "terminals", meta.id)
      expect(readFileSync(identityFile, "utf8")).toBe("deploy-watch\n")
      // Not rewritten under the server's own (real) home either.
      expect(existsSync(join(namesDir(), meta.id))).toBe(false)

      destroySession(meta.id)
    } finally {
      rmSync(otherHome, { recursive: true, force: true })
      if (previousStateDirInTest !== undefined) {
        process.env.PANEL_AUTH_STATE_DIR = previousStateDirInTest
      }
    }
  })
})

describe("getSessionHome", () => {
  it("getSessionHome returns the home the session's shell has, or undefined", () => {
    // A direct-spawn session inherits the panel's environment, HOME included.
    const direct = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(getSessionHome(direct.id)).toBe(homedir())

    // A runAsUser session is a login shell of the target account, so its home
    // is the one /etc/passwd records for that account — not the panel's.
    const runAs = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: "pavilio-runas-target",
    })
    expect(getSessionHome(runAs.id)).toBe("/home/pavilio-runas-target")

    // An unknown session id has no home to report.
    expect(getSessionHome("00000000-0000-4000-8000-000000000000")).toBeUndefined()
  })
})

describe("getSessionOwner", () => {
  it("getSessionOwner returns effective identities privately or undefined", () => {
    // A direct-spawn session runs as the panel process itself.
    const direct = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    expect(getSessionOwner(direct.id)).toEqual({ uid: userInfo().uid, gid: userInfo().gid })

    // A runAsUser session runs as the target account, so the owner is the
    // numeric identity /etc/passwd recorded for it — not the panel's.
    const runAs = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: "pavilio-runas-target",
    })
    // The account's name comes along: its groups are looked up by it, since
    // another account may share the uid.
    expect(getSessionOwner(runAs.id)).toEqual({
      uid: 64001,
      gid: 64002,
      username: "pavilio-runas-target",
    })

    // An unknown runAsUser falls back to the direct-spawn path, so its owner
    // is the panel process's identity, same as a session with no runAsUser.
    const unknownUser = createSession({
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      project: "contoso",
      runAsUser: "no-such-user",
    })
    expect(getSessionOwner(unknownUser.id)).toEqual({ uid: userInfo().uid, gid: userInfo().gid })

    // An unknown session id has no owner to report.
    expect(getSessionOwner("00000000-0000-4000-8000-000000000000")).toBeUndefined()

    // Ownership is server-private: it must never ride out on session metadata.
    for (const meta of [direct, runAs, unknownUser]) {
      expect(Object.hasOwn(meta, "uid")).toBe(false)
      expect(Object.hasOwn(meta, "gid")).toBe(false)
      expect(Object.hasOwn(meta, "owner")).toBe(false)
      const listed = listSessions().find((s) => s.id === meta.id)!
      expect(Object.hasOwn(listed, "uid")).toBe(false)
      expect(Object.hasOwn(listed, "gid")).toBe(false)
      expect(Object.hasOwn(listed, "owner")).toBe(false)
    }

    destroySession(direct.id)
    destroySession(runAs.id)
    destroySession(unknownUser.id)
  })
})
