import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { stateDir } from "../mobile-auth.js";

/**
 * The PhoneBox webhook key and certificate pin, in `phonebox.json` beside the mobile auth state and
 * never in the preferences, which are committed to git. Read from disk on every call, so an edited
 * or deleted file takes effect at once. No log line or error carries the key.
 */

/** Only what an HTTP header can carry as one token; white space around a pasted key is dropped. */
export const phoneBoxKeySchema = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]+$/, "The key may hold only visible ASCII characters");

const stateSchema = z.object({
  key: phoneBoxKeySchema.optional().catch(undefined),
  // SHA-256 of the certificate's public key (SPKI), base64.
  pin: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/)
    .optional()
    .catch(undefined),
});

export type PhoneBoxState = z.infer<typeof stateSchema>;

function stateFile(): string {
  return join(stateDir(), "phonebox.json");
}

/** Null when the content is corrupt; throws when the file exists but cannot be read. */
function load(): PhoneBoxState | null {
  let content: string;
  try {
    content = readFileSync(stateFile(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  try {
    return stateSchema.parse(JSON.parse(content));
  } catch {
    return null; // the error stays unused: a JSON syntax error quotes the file, key included
  }
}

/** What is stored and usable. Never throws and never writes: an unusable file reads as empty. */
export function readPhoneBoxState(): PhoneBoxState {
  try {
    return load() ?? {};
  } catch {
    return {};
  }
}

/**
 * Change one field and keep the other. A corrupt file is replaced, as nothing in it can be used. One
 * that cannot be read is left alone and the error thrown: its content may be fine.
 */
function update(change: PhoneBoxState): void {
  const current = load();
  if (current === null) console.warn(`[phonebox] state file at ${stateFile()} is corrupt, starting fresh`);
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const tmp = `${stateFile()}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ ...current, ...change }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, stateFile());
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Store the key, or clear it with null. Throws for a key that `phoneBoxKeySchema` rejects. */
export function writePhoneBoxKey(key: string | null): void {
  if (key === null) return update({ key: undefined });
  const parsed = phoneBoxKeySchema.safeParse(key);
  if (!parsed.success) throw new Error("The PhoneBox key is empty or holds characters a header cannot carry");
  update({ key: parsed.data });
}

export function writePhoneBoxPin(pin: string): void {
  update({ pin });
}
