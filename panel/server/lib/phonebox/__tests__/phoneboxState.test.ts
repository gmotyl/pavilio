import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPhoneBoxState, writePhoneBoxKey, writePhoneBoxPin } from "../phoneboxState";

const PIN = `${"A".repeat(43)}=`;
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "panel-phonebox-"));
  file = join(dir, "phonebox.json");
  vi.stubEnv("PANEL_AUTH_STATE_DIR", dir);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const onDisk = () => JSON.parse(readFileSync(file, "utf8"));

describe("PhoneBox state", () => {
  it("writes the state file for its owner only", () => {
    writeFileSync(file, "{}", { mode: 0o644 });
    const before = statSync(file).ino;

    writePhoneBoxKey("key-1");

    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(file).ino).not.toBe(before); // replaced, not rewritten in place
    expect(readdirSync(dir)).toEqual(["phonebox.json"]);
    expect(onDisk()).toEqual({ key: "key-1" });
  });

  it("creates a missing state directory", () => {
    vi.stubEnv("PANEL_AUTH_STATE_DIR", join(dir, "new"));
    writePhoneBoxKey("key-1");
    expect(statSync(join(dir, "new")).mode & 0o777).toBe(0o700);
    expect(readPhoneBoxState()).toEqual({ key: "key-1" });
  });

  it("keeps the pin when the key changes, and the key when the pin changes", () => {
    writePhoneBoxKey("key-1");
    writePhoneBoxPin(PIN);
    expect(readPhoneBoxState()).toEqual({ key: "key-1", pin: PIN });
    writePhoneBoxKey("key-2");
    expect(readPhoneBoxState()).toEqual({ key: "key-2", pin: PIN });
    writePhoneBoxKey(null);
    expect(onDisk()).toEqual({ pin: PIN });
  });

  it("a missing state file reads as empty", () => {
    expect(readPhoneBoxState()).toEqual({});
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each(["{ not json", "null", "[]", '"text"', '{"key":5,"pin":"short"}', '{"key":"line\\nbreak"}'])(
    "a corrupt state file reads as empty and is left alone: %s",
    (content) => {
      writeFileSync(file, content, { mode: 0o640 });
      const before = statSync(file);

      expect(readPhoneBoxState()).toEqual({});

      expect(readFileSync(file, "utf8")).toBe(content);
      expect(statSync(file)).toMatchObject({ ino: before.ino, mode: before.mode });
      expect(readdirSync(dir)).toEqual(["phonebox.json"]);
    },
  );

  it("a write replaces a corrupt file, without quoting it in the log", () => {
    writeFileSync(file, '{"key":"old-secret"');
    writePhoneBoxKey("key-1");
    expect(onDisk()).toEqual({ key: "key-1" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("old-secret");
  });

  it("an unreadable file reads as empty, and a write leaves it alone", () => {
    mkdirSync(file); // reading a directory fails for root too
    expect(readPhoneBoxState()).toEqual({});
    expect(() => writePhoneBoxKey("key-1")).toThrow("EISDIR");
    expect(readdirSync(dir)).toEqual(["phonebox.json"]);
  });

  it("trims a pasted key and rejects one that a header cannot carry", () => {
    writePhoneBoxKey("  key-1\r\n");
    expect(onDisk()).toEqual({ key: "key-1" });
    for (const bad of ["", " ", "sec\nret", "sec ret", "secr\u0105t"]) {
      let error: unknown;
      try {
        writePhoneBoxKey(bad);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(Error);
      if (bad.trim()) expect(String(error)).not.toContain(bad);
    }
    expect(onDisk()).toEqual({ key: "key-1" });
  });
});
