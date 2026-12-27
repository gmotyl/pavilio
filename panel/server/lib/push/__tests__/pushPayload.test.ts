import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encrypt } from "web-push";
import { MAX_SUMMARY_CHARS, notificationText } from "../../../../src/features/notifications/notificationText";
import { derivedProjectColor } from "../../../../src/features/projects/projectIdentity";

let root = "";
vi.mock("../../../config.js", () => ({ getConfig: () => ({ projectsDir: root }) }));

import { resolveProjectMark } from "../projectMark";
import { buildPushPayload } from "../pushPayload";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "panel-push-payload-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function project(name: string, identity?: object, kind = "project") {
  mkdirSync(join(root, name));
  writeFileSync(join(root, name, "PROJECT.md"), `---\nkind: ${kind}\n---\n# ${name}\n`);
  if (identity) writeFileSync(join(root, name, "identity.json"), JSON.stringify(identity));
}

const session = { id: "sess-42", name: "claude-3", project: "alpha" };
const iconOf = (name: string) => buildPushPayload({ session: { ...session, project: name } }).icon;

describe("push payload", () => {
  it("carries the same words as the page's notification", () => {
    project("alpha", { mark: "emoji:🚀" });
    const inputs = [
      { session },
      { session: { ...session, title: "Fix  the\nreader bar" } },
      { session, latestUtterance: `## Done\n\n**All** tests pass, see [the log](https://example.com). ${"word ".repeat(60)}` },
    ];
    for (const input of inputs) {
      const { icon: _icon, ...words } = buildPushPayload(input);
      expect(words).toEqual(notificationText(input));
    }
  });

  it("sends an emoji mark with the project colour", () => {
    project("alpha", { mark: "emoji:🚀", color: "#61afef" });
    project("beta", { mark: "emoji:🚀" });
    project("gamma", { mark: "emoji:🚀", color: "var(--accent)" });
    expect(iconOf("alpha")).toEqual({ emoji: "🚀", color: "#61afef" });
    expect(iconOf("beta")).toEqual({ emoji: "🚀", color: derivedProjectColor("beta") });
    // The worker paints with it, so anything but a hex must not get through.
    expect(iconOf("gamma")).toEqual({ emoji: "🚀", color: derivedProjectColor("gamma") });
  });

  it("sends a URL for image and registered marks", () => {
    project("alpha", { mark: "image:mark.webp" });
    project("beta & co", { mark: "lucide:rocket" });
    expect(iconOf("alpha")).toEqual({ url: "/api/push/icon/alpha" });
    expect(iconOf("beta & co")).toEqual({ url: "/api/push/icon/beta%20%26%20co" });
  });

  it("sends no icon for a project without a mark", () => {
    project("alpha", { color: "#61afef" });
    project("beta", { mark: "lucide:unregistered" });
    for (const name of ["alpha", "beta"]) {
      expect(buildPushPayload({ session: { ...session, project: name } })).not.toHaveProperty("icon");
    }
  });

  it("uses the fixed mark of a research or knowledge project", () => {
    project("alpha", { mark: "emoji:🚀" }, "research");
    project("beta", undefined, "knowledge");
    expect(iconOf("alpha")).toEqual({ url: "/api/push/icon/alpha" });
    expect(iconOf("beta")).toEqual({ url: "/api/push/icon/beta" });
  });

  it("sends the words without an icon when the project is unknown or unreadable", () => {
    // A directory in place of each file: reading it fails whoever runs the test.
    mkdirSync(join(root, "no-card", "PROJECT.md"), { recursive: true });
    writeFileSync(join(root, "no-card", "identity.json"), JSON.stringify({ mark: "emoji:🚀" }));
    project("no-identity");
    mkdirSync(join(root, "no-identity", "identity.json"));
    for (const name of ["deleted", "", "..", "no-card", "no-identity"]) {
      const input = { session: { ...session, project: name } };
      expect(buildPushPayload(input)).toEqual(notificationText(input));
    }
  });

  // A push body may be 4096 bytes, of which the encryption takes 103.
  const size = (payload: object) => Buffer.byteLength(JSON.stringify(payload));
  const LIMIT = 4096 - 103;

  it("keeps the icon within the limit at maximum lengths", () => {
    // 255 bytes is the longest directory name; percent-encoding triples it. A
    // session name has no limit of its own.
    const longest = "ł".repeat(127);
    project(longest, { mark: "lucide:rocket" });
    const payload = buildPushPayload({
      session: { id: "0".repeat(36), name: "漢".repeat(5000), project: longest },
      latestUtterance: `## 80/20\n${"漢".repeat(5000)}`,
    });
    expect(payload.icon).toBeDefined();
    expect(size(payload)).toBeLessThanOrEqual(LIMIT);
  });

  it("a push fits its limit with the longest summary", () => {
    // Three bytes a character is the most plain text takes; a control character takes six in JSON.
    const name = "\u0001".repeat(200);
    const summary = `${"漢".repeat(MAX_SUMMARY_CHARS - 1)}…`;
    for (const label of ["ł".repeat(127), "\u0001".repeat(2000)]) {
      const payload = buildPushPayload({
        session: { id: "0".repeat(36), name: "\u0001".repeat(5000), project: label },
        latestUtterance: `Start.\n\n## 80/20\n\n- ${"漢".repeat(5000)}`,
      });
      expect(size(payload)).toBeLessThanOrEqual(LIMIT);
      expect(payload.body).toBe(`${name}\n${summary}`);
    }
  });

  it("fits its limit when the summary is full of control characters", () => {
    const payload = buildPushPayload({
      session: { id: "0".repeat(36), name: "\u0001".repeat(5000), project: "\u0001".repeat(2000) },
      latestUtterance: `## 80/20\n${"a\u0001\ud800".repeat(2000)}`,
    });
    expect(size(payload)).toBeLessThanOrEqual(LIMIT);
    expect(payload.body).toMatch(/\na a a .*…$/);
  });

  it("leaves out an icon that does not fit, and nothing else", () => {
    // One grapheme, and so a valid mark, with as many joined parts as you like.
    const emoji = `👩${"\u200d👩".repeat(700)}`;
    project("alpha", { mark: `emoji:${emoji}` });
    const input = { session, latestUtterance: "All tests pass." };
    expect(resolveProjectMark("alpha")?.mark).toBe(`emoji:${emoji}`);
    expect(buildPushPayload(input)).toEqual(notificationText(input));
  });

  it("keeps an icon that just fits, and leaves out one that is a byte too long", () => {
    const emoji = `👩${"\u200d👩".repeat(530)}`;
    project("alpha", { mark: `emoji:${emoji}`, color: "#61afef" });
    const icon = { emoji, color: "#61afef" };
    const named = (length: number) => ({ session: { ...session, name: "x".repeat(length) } });
    const whole = (length: number) => ({ ...notificationText(named(length)), icon });
    const longest = 1 + LIMIT - size(whole(1));
    expect(size(whole(longest))).toBe(LIMIT);
    expect(buildPushPayload(named(longest))).toEqual(whole(longest));
    expect(size(whole(longest + 1))).toBe(LIMIT + 1);
    expect(buildPushPayload(named(longest + 1))).toEqual(notificationText(named(longest + 1)));
  });

  it("keeps the notification when the project's label does not fit", () => {
    // A terminal can be created with any label. One this long names no folder, so there is no page
    // to open and a shortened one would lead nowhere.
    for (const label of ["漢".repeat(30_000), "\u0001".repeat(2000), "x".repeat(2000)]) {
      const payload = buildPushPayload({
        session: { ...session, name: "\u0001".repeat(5000), project: label },
        latestUtterance: "漢".repeat(5000),
      });
      expect(size(payload)).toBeLessThanOrEqual(LIMIT);
      expect(payload.title).toBe(label.slice(0, 200));
      expect(payload.body).toContain("漢".repeat(100));
      expect(payload).toMatchObject({ tag: session.id, data: { sessionId: session.id, project: "" } });
    }
  });

  it("measures the limit as the encrypted body the push service gets", () => {
    const device = createECDH("prime256v1");
    device.generateKeys();
    const encrypted = (text: string) =>
      encrypt(device.getPublicKey("base64url"), randomBytes(16).toString("base64url"), text, "aes128gcm").cipherText.length;
    expect(encrypted("x".repeat(LIMIT))).toBe(4096);
  });
});
