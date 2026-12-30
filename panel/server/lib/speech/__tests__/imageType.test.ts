import { describe, expect, it } from "vitest";
import { detectImageType } from "../imageType";

const bytes = (...parts: (number[] | string)[]) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));

describe("detectImageType", () => {
  it("detects png, jpeg, webp and gif by content", () => {
    expect(detectImageType(bytes([0x89], "PNG\r\n", [0x1a], "\n", [0, 0, 0, 13], "IHDR"))).toBe(
      "image/png",
    );
    expect(detectImageType(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16], "JFIF"))).toBe("image/jpeg");
    expect(detectImageType(bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 "))).toBe("image/webp");
    expect(detectImageType(bytes("GIF87a", [1, 0, 1, 0]))).toBe("image/gif");
    expect(detectImageType(bytes("GIF89a", [1, 0, 1, 0]))).toBe("image/gif");
    // A plain Uint8Array works as well as a Buffer.
    expect(detectImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]))).toBe("image/jpeg");
  });

  it("refuses svg and text with an image extension", () => {
    // The detector never sees a file name, so `shot.png` holding any of these
    // is judged by these bytes alone.
    expect(detectImageType(bytes('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeUndefined();
    expect(detectImageType(bytes('<?xml version="1.0"?><svg/>'))).toBeUndefined();
    expect(detectImageType(bytes("<!doctype html><html><body>hi</body></html>"))).toBeUndefined();
    expect(detectImageType(bytes("just some text"))).toBeUndefined();
    expect(detectImageType(bytes())).toBeUndefined();
    // Near misses: a RIFF container that is not WebP, a cut-off PNG signature
    // and a GIF marker with an unknown version.
    expect(detectImageType(bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt "))).toBeUndefined();
    expect(detectImageType(bytes([0x89], "PNG"))).toBeUndefined();
    expect(detectImageType(bytes("GIF90a"))).toBeUndefined();
    expect(detectImageType(bytes([0xff, 0xd8]))).toBeUndefined();
  });
});
