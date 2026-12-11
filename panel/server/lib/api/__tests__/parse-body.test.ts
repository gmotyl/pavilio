import { describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { z } from "zod";
import { parseBody } from "../parse-body";

const Body = z.object({ message: z.string({ error: "message is required" }) });

function fakeRes() {
  const res = {
    status: vi.fn(),
    json: vi.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function call(body: unknown, schema: z.ZodType = Body) {
  const res = fakeRes();
  const req = { body } as Request;
  const result = parseBody(schema, req, res as unknown as Response);
  return { result, res };
}

describe("parseBody", () => {
  it("returns the typed body when valid", () => {
    const { result, res } = call({ message: "hello" });

    expect(result).toEqual({ message: "hello" });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it("answers 400 with the schema's message when invalid", () => {
    const { result, res } = call({ message: 42 });

    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "message is required" });
  });

  it("treats a missing body as invalid for a required schema", () => {
    const { result, res } = call(undefined);

    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0]).toEqual({ error: expect.any(String) });
  });

  it("returns the schema's parsed output, not the raw body", () => {
    const { result, res } = call({}, z.object({ n: z.number().default(1) }));

    expect(result).toEqual({ n: 1 });
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it("reports the first issue's message when several fields are invalid", () => {
    const Two = z.object({ a: z.string({ error: "A" }), b: z.string({ error: "B" }) });
    const { result, res } = call({}, Two);

    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "A" });
  });

  it("lets the schema reject an undefined body instead of defaulting it to {}", () => {
    const { result, res } = call(undefined, z.object({ a: z.string().optional() }));

    expect(result).toBeNull();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledTimes(1);
  });
});
