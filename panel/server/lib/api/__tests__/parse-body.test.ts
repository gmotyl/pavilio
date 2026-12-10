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

function call(body: unknown) {
  const res = fakeRes();
  const req = { body } as Request;
  const result = parseBody(Body, req, res as unknown as Response);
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
});
