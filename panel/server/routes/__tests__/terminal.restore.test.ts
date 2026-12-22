import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import request from "supertest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { configMock, makeApp } from "../../test-kit"

vi.mock("../../config", () => configMock(() => join(tmpdir(), "projects")))

// Fictional account, so a restored run-as session goes through the wrapped spawn path.
const RUN_AS_USER = "pavilio-runas-target"
vi.mock("../../lib/os-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/os-users")>()
  return {
    ...actual,
    listOsUsers: () => [
      { username: RUN_AS_USER, homeDir: "/home/pavilio-runas-target", shell: "/bin/bash", uid: 64001, gid: 64002 },
    ],
    hasGitBindMount: () => true,
  }
})

const realtime = vi.hoisted(() => ({ broadcast: vi.fn() }))
vi.mock("../../watcher", () => ({ broadcast: realtime.broadcast }))

const fake = vi.hoisted(() => ({ nextPid: 810_000, exits: new Map<number, () => void>() }))
vi.mock("node-pty", () => ({
  spawn: () => {
    const pid = fake.nextPid++
    return {
      pid,
      onData: () => ({ dispose: () => {} }),
      onExit: (cb: () => void) => {
        fake.exits.set(pid, () => {
          fake.exits.delete(pid)
          cb()
        })
        return { dispose: () => {} }
      },
      resize: () => {},
      kill: () => {},
      write: () => {},
    }
  },
}))

import terminalRouter from "../terminal"
import {
  _resetAssignedNamesForTests,
  createSession,
  getSession,
  listSessions,
} from "../../lib/terminal-manager"
import { _resetReplayForTests } from "../../lib/terminalReplay"
import { __resetSnapshotForTests, snapshotPath } from "../../lib/session-snapshot"
import { RESTORE_IDS_MAX } from "../../../shared/api/terminal"

const ID_A = "3f2b8c1e-4d5a-4b6c-8e9f-0a1b2c3d4e5f"
const ID_B = "7a1c2d3e-4f50-4612-8a3b-9c0d1e2f3a4b"

const app = () => makeApp(terminalRouter, "/api/terminal")

function exitSession(id: string): void {
  const session = getSession(id)
  if (session) fake.exits.get(session.pty.pid)?.()
}

const saved = [
  {
    id: ID_A,
    name: "contoso-1",
    project: "contoso",
    cwd: process.cwd(),
    createdAt: "2026-12-20T10:00:00.000Z",
    title: "building",
    todo: { project: "contoso", taskId: "t-1" },
    agent: { kind: "claude", conversationId: "conv-1", cwd: "/srv/pavilio-test-repo-that-does-not-exist" },
  },
  {
    id: ID_B,
    name: "fabrikam-2",
    project: "fabrikam",
    cwd: process.cwd(),
    createdAt: "2026-12-20T11:00:00.000Z",
  },
]

let previousStateDir: string | undefined
let tempDir: string

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  tempDir = mkdtempSync(join(tmpdir(), "panel-terminal-restore-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  _resetAssignedNamesForTests()
  __resetSnapshotForTests()
  writeFileSync(snapshotPath(), JSON.stringify({ version: 1, savedAt: "x", sessions: saved }))
  realtime.broadcast.mockClear()
})

afterEach(() => {
  for (const s of listSessions()) exitSession(s.id)
  __resetSnapshotForTests()
  _resetReplayForTests()
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  rmSync(tempDir, { recursive: true, force: true })
})

describe("restore routes", () => {
  it("restorable is empty while sessions are live", async () => {
    const before = await request(app()).get("/api/terminal/restorable")
    expect(before.status).toBe(200)
    expect(before.body).toEqual({ sessions: saved })

    const live = createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
    const during = await request(app()).get("/api/terminal/restorable")
    expect(during.body).toEqual({ sessions: [] })

    exitSession(live.id)
    rmSync(snapshotPath())
    const none = await request(app()).get("/api/terminal/restorable")
    expect(none.body).toEqual({ sessions: [] })
  })

  it("restore recreates sessions with their snapshot ids", async () => {
    const res = await request(app())
      .post("/api/terminal/restore")
      .send({ ids: [ID_A, ID_B] })
    expect(res.status).toBe(201)
    expect(res.body.skipped).toEqual([])
    expect(res.body.sessions.map((s: { id: string }) => s.id)).toEqual([ID_A, ID_B])
    // ID_A's agent cwd does not exist: restored, not resumed.
    expect(res.body.notes).toEqual([
      { id: ID_A, reason: `agent working directory not found: ${saved[0]!.agent!.cwd}` },
    ])

    const a = listSessions().find((s) => s.id === ID_A)!
    expect(a).toMatchObject({
      name: "contoso-1",
      project: "contoso",
      cwd: process.cwd(),
      todo: { project: "contoso", taskId: "t-1" },
    })
    expect(listSessions().find((s) => s.id === ID_B)).toMatchObject({
      name: "fabrikam-2",
      project: "fabrikam",
    })
    expect(realtime.broadcast).toHaveBeenCalledWith({ type: "terminal-sessions" })

    // A second restore of the same ids skips them as live.
    const again = await request(app()).post("/api/terminal/restore").send({ ids: [ID_A] })
    expect(again.status).toBe(201)
    expect(again.body.sessions).toEqual([])
    expect(again.body.skipped).toEqual([{ id: ID_A, reason: expect.stringMatching(/already live/) }])
  })

  it("restore with null and malformed snapshot entries does not 500", async () => {
    writeFileSync(
      snapshotPath(),
      JSON.stringify({ version: 1, savedAt: "x", sessions: [null, { id: 7 }, "junk", saved[1]] }),
    )
    const restorable = await request(app()).get("/api/terminal/restorable")
    expect(restorable.status).toBe(200)
    expect(restorable.body).toEqual({ sessions: [saved[1]] })

    const res = await request(app())
      .post("/api/terminal/restore")
      .send({ ids: [ID_A, ID_B] })
    expect(res.status).toBe(201)
    expect(res.body.sessions.map((s: { id: string }) => s.id)).toEqual([ID_B])
    expect(res.body.skipped).toEqual([{ id: ID_A, reason: expect.stringMatching(/not in the snapshot/) }])
  })

  it("restore carries runAsUser onto the restored session", async () => {
    writeFileSync(
      snapshotPath(),
      JSON.stringify({ version: 1, savedAt: "x", sessions: [{ ...saved[1], runAsUser: RUN_AS_USER }] }),
    )
    const res = await request(app()).post("/api/terminal/restore").send({ ids: [ID_B] })
    expect(res.status).toBe(201)
    expect(res.body.skipped).toEqual([])
    expect(res.body.sessions[0]).toMatchObject({ id: ID_B, runAsUser: RUN_AS_USER })
    expect(listSessions().find((s) => s.id === ID_B)).toMatchObject({ runAsUser: RUN_AS_USER })
  })

  it("restore accepts any realistic id count but keeps a cap", async () => {
    // The dialog preselects every saved session; 101 of them must not all fail.
    const many = Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)
    const ok = await request(app()).post("/api/terminal/restore").send({ ids: many })
    expect(ok.status).toBe(201)
    expect(ok.body.skipped).toHaveLength(101)

    const tooMany = Array.from({ length: RESTORE_IDS_MAX + 1 }, (_, i) => `id-${i}`)
    const res = await request(app()).post("/api/terminal/restore").send({ ids: tooMany })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/too many ids/)
    expect(RESTORE_IDS_MAX).toBeGreaterThanOrEqual(1000)
  })

  it("restore rejects a malformed body", async () => {
    for (const body of [{}, { ids: "x" }, { ids: [1] }]) {
      const res = await request(app()).post("/api/terminal/restore").send(body)
      expect(res.status).toBe(400)
      expect(typeof res.body.error).toBe("string")
    }
    expect(listSessions()).toEqual([])
  })
})
