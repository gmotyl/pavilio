import type { PreferenceCodec } from "./types";

export const bool: PreferenceCodec<boolean> = {
  parse(raw) {
    if (raw === "true") return true;
    if (raw === "false") return false;
    throw new Error(`not a boolean: ${raw}`);
  },
  serialize(value) {
    return String(value);
  },
};

export const num: PreferenceCodec<number> = {
  parse(raw) {
    const value = Number(raw);
    // `Number("")` is 0, which would turn a blank stored value into a
    // plausible-looking width rather than a fall back to the default.
    if (raw.trim() === "" || !Number.isFinite(value)) throw new Error(`not a number: ${raw}`);
    return value;
  },
  serialize(value) {
    return String(value);
  },
};

export const str: PreferenceCodec<string> = {
  parse(raw) {
    return raw;
  },
  serialize(value) {
    return value;
  },
  storesText: true,
};

/** A function, not a constant: each declaration gets its own instance typed to its own payload. */
export function json<T>(): PreferenceCodec<T> {
  return {
    parse(raw) {
      return JSON.parse(raw) as T;
    },
    serialize(value) {
      return JSON.stringify(value);
    },
  };
}

/**
 * A string codec narrowed to a small union. `str` accepts anything, so an
 * unknown stored value would be handed back typed as a member it is not;
 * throwing instead lets the store fall back to the declared default.
 */
export function oneOf<T extends string>(values: readonly T[]): PreferenceCodec<T> {
  return {
    parse(raw) {
      if ((values as readonly string[]).includes(raw)) return raw as T;
      throw new Error(`not one of ${values.join("|")}: ${raw}`);
    },
    serialize(value) {
      return value;
    },
    storesText: true,
  };
}

/**
 * Text that may be absent: `null` is stored as the empty string and an empty
 * stored string reads back as `null`. For an override whose absence means
 * "use the wider value" — it keeps the stored text verbatim in the workspace
 * file, where `json<string | null>()` would wrap it in a pair of quotes.
 *
 * The cost is that a blank value and no value are one value. For an override
 * that is the right reading: a blank override overrides nothing.
 */
export const optionalStr: PreferenceCodec<string | null> = {
  parse(raw) {
    return raw === "" ? null : raw;
  },
  serialize(value) {
    return value ?? "";
  },
  storesText: true,
};

/**
 * A JSON list whose entries are checked one by one — for a hand-editable list
 * every consumer `.map`s, where `json<T[]>()` would hand `{}` or `5` straight
 * to a `.map` and take the surface down.
 *
 * `entry` returns the usable entry built from a parsed value, or `null` for
 * one that is not. So: not an array → throw (the store falls back to the
 * declared default); an unusable entry → dropped, the rest kept in order; a
 * list that HAD entries and kept none → throw, because that is a corrupted
 * list rather than a choice. An empty array is a choice — the user cleared the
 * list — and reads back empty.
 */
export function listOf<T>(entry: (value: unknown) => T | null): PreferenceCodec<T[]> {
  return {
    parse(raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error(`not a list: ${raw}`);
      const kept = parsed.map(entry).filter((value): value is T => value !== null);
      if (parsed.length > 0 && kept.length === 0) throw new Error(`no usable entry: ${raw}`);
      return kept;
    },
    serialize(value) {
      return JSON.stringify(value);
    },
  };
}

/** A number codec that pulls any stored value into [min, max]. */
export function clampedNum(min: number, max: number): PreferenceCodec<number> {
  return {
    parse: (raw) => Math.min(max, Math.max(min, num.parse(raw))),
    serialize: num.serialize,
  };
}

/**
 * A number that must lie in `[min, max]`. Unlike `clampedNum`, a value outside
 * the range is not pulled to the nearest bound: it throws, so the store falls
 * back to the declared default — a hand-edited 500 is a mistake, not "as much
 * as possible".
 */
export function boundedNum(min: number, max: number): PreferenceCodec<number> {
  return {
    parse(raw) {
      const value = num.parse(raw);
      if (value < min || value > max) throw new Error(`out of range ${min}–${max}: ${raw}`);
      return value;
    },
    serialize: num.serialize,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** The string-valued entries of `value`, built by `fromEntries` so a `__proto__` key stays an entry. */
export function stringEntries(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
