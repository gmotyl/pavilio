import { describe, expect, it } from "vitest";
import { preparePageText } from "../pageText";
import { createPreparations } from "../preparations";
import { prepare } from "../prepare";
import type { Utterance } from "../types";

const TEXT = "# Heading\n\nFirst paragraph with `code` in it.\n\nSecond paragraph.";

const utterance = (id: string, sessionId = "cell-a", text = TEXT): Utterance => ({
  id,
  sessionId,
  text,
  at: 1,
});

describe("preparations", () => {
  it("keeps the first real preparation whatever the language does later", () => {
    const preparations = createPreparations();
    const first = preparations.prepare(utterance("u1"), "pl");

    expect(first).toEqual(prepare(TEXT, { language: "pl" }));
    expect(preparations.prepare(utterance("u1"), "en")).toBe(first);
    expect(preparations.prepare(utterance("u1"), undefined)).toBe(first);
    expect(preparations.held("u1")).toBe(first);

    // Forgotten, it is prepared afresh in the language asked for now.
    preparations.forget("u1");
    expect(preparations.held("u1")).toBeUndefined();
    expect(preparations.prepare(utterance("u1"), "en").language).toBe("en");
  });

  it("a provisional preparation is reused, then replaced once the language is known", () => {
    const preparations = createPreparations();
    const provisional = preparations.prepare(utterance("u1"), undefined);

    expect(provisional.language).toBe("en");
    expect(preparations.prepare(utterance("u1"), undefined)).toBe(provisional);
    expect(preparations.held("u1")).toBeUndefined();

    const real = preparations.prepare(utterance("u1"), "pl");
    expect(real.language).toBe("pl");
    expect(preparations.held("u1")).toBe(real);
    expect(preparations.prepare(utterance("u1"), undefined)).toBe(real);

    // The provisional one is gone, not merely shadowed: one is left to ask about.
    const asked: string[] = [];
    preparations.dropUnqueued((_sessionId, id) => {
      asked.push(id);
      return true;
    });
    expect(asked).toEqual(["u1"]);
  });

  it("a page key is prepared block by block", () => {
    const preparations = createPreparations();
    const page = preparations.prepare(utterance("p1", "doc:notes/a.md"), "pl");

    // `preparePageText` shares one result per page text, so identity is what
    // tells it from `prepare`: the bar and play-from-here index these units.
    expect(page).toBe(preparePageText(TEXT, "pl"));
    expect(page.units.map((unit) => unit.text)).toEqual([
      "Heading",
      "First paragraph with code in it.",
      "Second paragraph.",
    ]);
    expect(preparations.prepare(utterance("p2", "doc:notes/a.md"), undefined)).toBe(
      preparePageText(TEXT, "en"),
    );
    expect(preparations.prepare(utterance("u1"), "pl")).not.toBe(preparePageText(TEXT, "pl"));
  });

  it("dropUnqueued forgets only utterances out of their queue", () => {
    const preparations = createPreparations();
    const kept = preparations.prepare(utterance("queued", "cell-a"), undefined);
    const dropped = preparations.prepare(utterance("gone", "cell-b"), undefined);
    const keptReal = preparations.prepare(utterance("queued-real", "cell-a"), "en");
    preparations.prepare(utterance("gone-real", "cell-b"), "en");

    const asked: [string, string][] = [];
    preparations.dropUnqueued((sessionId, id) => {
      asked.push([sessionId, id]);
      return sessionId === "cell-a";
    });

    expect(asked).toEqual([
      ["cell-a", "queued-real"],
      ["cell-b", "gone-real"],
      ["cell-a", "queued"],
      ["cell-b", "gone"],
    ]);
    expect(preparations.prepare(utterance("queued", "cell-a"), undefined)).toBe(kept);
    expect(preparations.unitsOf("gone")).toEqual([]);
    expect(preparations.prepare(utterance("gone", "cell-b"), undefined)).not.toBe(dropped);
    expect(preparations.held("queued-real")).toBe(keptReal);
    expect(preparations.held("gone-real")).toBeUndefined();
  });

  it("lets go of the last run's units with its answer", () => {
    const preparations = createPreparations();
    const { units } = preparations.prepareRun(utterance("u1"), "en");
    preparations.dropUnqueued((_sessionId, id) => id === "u1");
    expect(preparations.runUnitsOf("u1")).toBe(units);
    preparations.dropUnqueued(() => false);
    expect(preparations.runUnitsOf("u1")).toEqual([]);
  });

  it("unitsOf falls back to the provisional preparation", () => {
    const preparations = createPreparations();
    expect(preparations.unitsOf("u1")).toEqual([]);

    const provisional = preparations.prepare(utterance("u1"), undefined);
    expect(preparations.unitsOf("u1")).toBe(provisional.units);

    const real = preparations.prepare(utterance("u1"), "pl");
    expect(preparations.unitsOf("u1")).toBe(real.units);

    preparations.forget("u1");
    expect(preparations.unitsOf("u1")).toEqual([]);

    // A provisional preparation is forgotten too.
    preparations.prepare(utterance("u2"), undefined);
    preparations.forget("u2");
    expect(preparations.unitsOf("u2")).toEqual([]);
  });
});
