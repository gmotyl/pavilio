import type { Request, Response } from "express";
import type { z } from "zod";

/**
 * Validate `req.body` against a zod schema. Returns the parsed, typed body, or
 * answers `400 { error }` with the first issue's message and returns `null` —
 * the handler then simply returns. A missing body (`undefined`) is left to the
 * schema to accept or reject.
 */
export function parseBody<S extends z.ZodType>(
  schema: S,
  req: Request,
  res: Response,
): z.infer<S> | null {
  const result = schema.safeParse(req.body);
  if (result.success) return result.data;
  res.status(400).json({ error: result.error.issues[0]?.message ?? "Invalid request body" });
  return null;
}
