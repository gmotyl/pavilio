import { describe, expect, it } from "vitest";
import { answerImageUrl } from "../answerImageUrl";

/** The query of a built URL, decoded the way the server decodes it. */
const queryOf = (url: string) => new URLSearchParams(url.slice(url.indexOf("?") + 1));

describe("answerImageUrl", () => {
  it("builds the image URL from the answer id and source", () => {
    const url = answerImageUrl("u-7", "/home/dev/shots/a.png");
    expect(url).toBe("/api/speech/image?utterance=u-7&src=%2Fhome%2Fdev%2Fshots%2Fa.png");

    const home = answerImageUrl("u 7&x", "~/shots/first%20shot.png");
    expect(home.startsWith("/api/speech/image?")).toBe(true);
    expect(queryOf(home).get("utterance")).toBe("u 7&x");
    // Encoded once: the server reads back the source as the parser gave it.
    expect(queryOf(home).get("src")).toBe("~/shots/first%20shot.png");
    expect([...queryOf(home).keys()]).toEqual(["utterance", "src"]);
  });

  it("keeps a %2F folder intact through the URL", () => {
    const src = "/home/dev/a%2Fb/x.png";
    const url = answerImageUrl("u-1", src);
    expect(queryOf(url).get("src")).toBe(src);
    expect(url).toContain("a%252Fb");
  });

  it("leaves http, data and api sources unchanged", () => {
    for (const src of [
      "http://example.com/a.png",
      "https://example.com/a.png",
      "HTTPS://example.com/a.png",
      "data:image/png;base64,AAAA",
      "/api/files/raw?path=shots%2Fa.png",
      "//example.com/a.png",
      "shots/a.png",
      "./a.png",
      "~user/a.png",
      "",
    ]) {
      expect(answerImageUrl("u-1", src), src).toBe(src);
    }
  });
});
