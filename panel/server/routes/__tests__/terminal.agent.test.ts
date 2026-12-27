import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import request from "supertest"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { configMock, makeApp } from "../../test-kit"

vi.mock("../../config", () => configMock(() => "/tmp/unused"))

const realtime = vi.hoisted(() => ({ broadcast: vi.fn() }))
vi.mock("../../watcher", () => ({ broadcast: realtime.broadcast }))

// Fake node-pty: a test drives each PTY's output and exit by hand.
const fake = vi.hoisted(() => ({
  nextPid: 800_000,
  data: new Map<number, Array<(d: string) => void>>(),
  exits: new Map<number, () => void>(),
}))
vi.mock("node-pty", () => ({
  spawn: () => {
    const pid = fake.nextPid++
    const callbacks: Array<(d: string) => void> = []
    fake.data.set(pid, callbacks)
    return {
      pid,
      onData: (cb: (d: string) => void) => {
        callbacks.push(cb)
        return { dispose: () => {} }
      },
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
  __resetShuttingDownForTests,
  __setCloseDeps,
  _resetAssignedNamesForTests,
  closeAllSessions,
  createSession,
  getSession,
  listSessions,
  updateSession,
} from "../../lib/terminal-manager"
import { _resetReplayForTests } from "../../lib/terminalReplay"
import { __resetSnapshotForTests, freezeSnapshot, snapshotPath } from "../../lib/session-snapshot"
import { getReport } from "../../lib/keepAwake/reports"

function exitSession(id: string): void {
  const session = getSession(id)
  if (session) fake.exits.get(session.pty.pid)?.()
}

function emit(id: string, data: string): void {
  const session = getSession(id)
  for (const cb of fake.data.get(session!.pty.pid) ?? []) cb(data)
}

const FRAME = { type: "terminal-sessions" }
const frames = () =>
  realtime.broadcast.mock.calls.filter(([msg]) => msg?.type === "terminal-sessions").length

const app = () => makeApp(terminalRouter, "/api/terminal")
const open = () => createSession({ cwd: process.cwd(), cols: 80, rows: 24, project: "contoso" })
const binding = { kind: "claude", conversationId: "conv-1", cwd: "/work" }

let previousStateDir: string | undefined
let tempDir: string

beforeEach(() => {
  previousStateDir = process.env.PANEL_AUTH_STATE_DIR
  tempDir = mkdtempSync(join(tmpdir(), "panel-terminal-agent-"))
  process.env.PANEL_AUTH_STATE_DIR = tempDir
  _resetAssignedNamesForTests()
  __resetSnapshotForTests()
  __setCloseDeps({
    kill: (pid) => void setTimeout(() => fake.exits.get(pid)?.(), 0),
    readTable: () => new Map(),
    isAlive: (pid) => fake.exits.has(pid),
  })
  realtime.broadcast.mockClear()
})

afterEach(() => {
  for (const s of listSessions()) exitSession(s.id)
  __resetSnapshotForTests()
  __setCloseDeps()
  __resetShuttingDownForTests()
  _resetReplayForTests()
  if (previousStateDir === undefined) delete process.env.PANEL_AUTH_STATE_DIR
  else process.env.PANEL_AUTH_STATE_DIR = previousStateDir
  rmSync(tempDir, { recursive: true, force: true })
})

describe("PUT /api/terminal/sessions/:id/agent", () => {
  it("PUT agent binds the conversation (204)", async () => {
    const s = open()
    const res = await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(binding)
    expect(res.status).toBe(204)

    const list = await request(app()).get("/api/terminal/sessions")
    expect(list.body.find((x: { id: string }) => x.id === s.id).agent).toEqual(binding)

    // A later bind replaces the earlier one.
    const next = { kind: "codex", conversationId: "conv-2", cwd: "/other" }
    await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(next).expect(204)
    expect(listSessions().find((x) => x.id === s.id)?.agent).toEqual(next)
  })

  it("PUT agent rejects a bad body (400) and unknown id (404)", async () => {
    const s = open()
    realtime.broadcast.mockClear()

    for (const body of [
      {},
      { ...binding, kind: "gpt" },
      { ...binding, conversationId: "../etc" },
      { ...binding, cwd: "relative/dir" },
    ]) {
      const res = await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(body)
      expect(res.status).toBe(400)
      expect(typeof res.body.error).toBe("string")
    }

    const missing = await request(app()).put("/api/terminal/sessions/nope/agent").send(binding)
    expect(missing.status).toBe(404)

    expect(listSessions().find((x) => x.id === s.id)?.agent).toBeUndefined()
    expect(listSessions().some((x) => x.id === "nope")).toBe(false)
    expect(frames()).toBe(0)
  })
})

describe("terminal-sessions frame", () => {
  it("list changes broadcast a terminal-sessions frame", async () => {
    // Each trigger alone: dropping any single broadcast fails its step.
    open()
    expect(frames()).toBe(1)
    expect(realtime.broadcast).toHaveBeenCalledWith(FRAME)

    const s = open()
    realtime.broadcast.mockClear()
    updateSession(s.id, { name: "renamed" })
    expect(frames()).toBe(1)

    realtime.broadcast.mockClear()
    updateSession(s.id, { project: "fabrikam" })
    expect(frames()).toBe(1)

    realtime.broadcast.mockClear()
    await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(binding).expect(204)
    expect(frames()).toBe(1)

    realtime.broadcast.mockClear()
    emit(s.id, "\x1b]0;building\x07")
    expect(frames()).toBe(1)
    // An unchanged title is no list change.
    emit(s.id, "\x1b]0;building\x07")
    expect(frames()).toBe(1)

    realtime.broadcast.mockClear()
    emit(s.id, "\x1b]0;\x07")
    expect(frames()).toBe(1)

    realtime.broadcast.mockClear()
    exitSession(s.id)
    expect(frames()).toBe(1)
  })

  it("a no-op PATCH broadcasts no frame", async () => {
    const s = open()
    realtime.broadcast.mockClear()
    // Neither field given, then both given unchanged: no list change either way.
    await request(app()).patch(`/api/terminal/sessions/${s.id}`).send({}).expect(200)
    await request(app())
      .patch(`/api/terminal/sessions/${s.id}`)
      .send({ name: s.name })
      .expect(200)
    updateSession(s.id, { name: s.name, project: s.project })
    expect(frames()).toBe(0)
  })

  it("an unchanged bind is no list change", async () => {
    const s = open()
    await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(binding).expect(204)
    realtime.broadcast.mockClear()
    // Every agent turn re-reports the same binding: still 204, but no frame.
    await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send({ ...binding }).expect(204)
    expect(frames()).toBe(0)
    // Any one field changing is a change.
    for (const next of [
      { ...binding, kind: "codex" },
      { ...binding, kind: "codex", conversationId: "conv-2" },
      { ...binding, kind: "codex", conversationId: "conv-2", cwd: "/other" },
    ]) {
      realtime.broadcast.mockClear()
      await request(app()).put(`/api/terminal/sessions/${s.id}/agent`).send(next).expect(204)
      expect(frames()).toBe(1)
    }
  })

  it("the shutdown sweep broadcasts no frames", async () => {
    open()
    open()
    realtime.broadcast.mockClear()
    await closeAllSessions({ hupToTermMs: null, termToKillMs: 10, afterKillMs: 10 })
    expect(listSessions()).toEqual([])
    expect(frames()).toBe(0)
  })
})

describe("background work on PUT agent", () => {
  const COMMAND = "sleep 40 && echo neutral-marker"
  const backgroundWork = {
    tasks: [{ type: "shell", command: COMMAND }, { type: "subagent" }],
    wakeups: [{ nextFireAt: 1798412220000 }],
  }
  const put = (id: string, body: object) =>
    request(app()).put(`/api/terminal/sessions/${id}/agent`).send(body)

  it("stores the report and clears it on a report without the field", async () => {
    const s = open()
    await put(s.id, { ...binding, backgroundWork }).expect(204)
    expect(getReport(s.id)).toEqual(backgroundWork)

    // The binding is unchanged here, and the report must still be replaced.
    const next = { tasks: [], wakeups: [{ nextFireAt: 5 }] }
    await put(s.id, { ...binding, backgroundWork: next }).expect(204)
    expect(getReport(s.id)).toEqual(next)

    await put(s.id, binding).expect(204)
    expect(getReport(s.id)).toBeUndefined()
  })

  it("accepts a codex body without the field", async () => {
    const s = open()
    const codex = { ...binding, kind: "codex" }
    await put(s.id, codex).expect(204)
    expect(getSession(s.id)?.agent).toEqual(codex)
    expect(getReport(s.id)).toBeUndefined()
  })

  it("a malformed report still binds the conversation", async () => {
    const s = open()
    const task = { type: "shell", command: "true" }
    const malformed = [
      null,
      "text",
      [],
      {},
      { tasks: [{ command: "true" }], wakeups: [] },
      { tasks: [], wakeups: [{ nextFireAt: "soon" }] },
      { tasks: [{ ...task, command: "x".repeat(1_001) }], wakeups: [] },
      { tasks: Array.from({ length: 51 }, () => task), wakeups: [] },
      { tasks: [], wakeups: Array.from({ length: 51 }, () => ({ nextFireAt: 1 })) },
    ]
    for (const [i, bad] of malformed.entries()) {
      await put(s.id, { ...binding, backgroundWork }).expect(204)
      expect(getReport(s.id)).toEqual(backgroundWork)
      const next = { ...binding, conversationId: `conv-bad-${i}` }
      await put(s.id, { ...next, backgroundWork: bad }).expect(204)
      expect(getSession(s.id)?.agent).toEqual(next)
      expect(getReport(s.id)).toBeUndefined()
    }
  })

  it("keeps no report for a refused binding or an unknown session", async () => {
    const s = open()
    await put(s.id, { ...binding, kind: "gpt", backgroundWork }).expect(400)
    expect(getReport(s.id)).toBeUndefined()
    await put("nope", { ...binding, backgroundWork }).expect(404)
    expect(getReport("nope")).toBeUndefined()
  })

  it("the session snapshot never contains a task command", async () => {
    const s = open()
    const answer = await put(s.id, { ...binding, backgroundWork }).expect(204)
    expect(getReport(s.id)).toEqual(backgroundWork)

    // Freezing writes the pending snapshot at once.
    freezeSnapshot()
    const saved = readFileSync(snapshotPath(), "utf8")
    expect(JSON.parse(saved).sessions[0].agent).toEqual(binding)

    const list = await request(app()).get("/api/terminal/sessions").expect(200)
    const restorable = await request(app()).get("/api/terminal/restorable").expect(200)
    const frameText = JSON.stringify(realtime.broadcast.mock.calls)
    for (const text of [saved, answer.text, list.text, restorable.text, frameText]) {
      expect(text).not.toContain("neutral-marker")
      expect(text).not.toContain("backgroundWork")
    }
  })

  it("a closed session has no report", async () => {
    const closed = open()
    await put(closed.id, { ...binding, backgroundWork }).expect(204)
    expect(getReport(closed.id)).toEqual(backgroundWork)
    await request(app()).delete(`/api/terminal/sessions/${closed.id}`).expect(200)
    expect(getReport(closed.id)).toBeUndefined()

    const exited = open()
    await put(exited.id, { ...binding, backgroundWork }).expect(204)
    expect(getReport(exited.id)).toEqual(backgroundWork)
    exitSession(exited.id)
    expect(getReport(exited.id)).toBeUndefined()
  })
})
