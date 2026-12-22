import { z } from "zod";

/**
 * API contract for the `/api/phonebox` route family. A key the server refuses is answered with
 * `400 { error }`; the answer never quotes it. A failed test or trust is `502 PhoneBoxFailure`.
 */

/** PUT /key — the webhook key to store; an empty one clears it. */
export const phoneBoxKeyBody = z.object(
  { key: z.string({ error: "key must be a string" }) },
  { error: "request body must be an object" },
);
export type PhoneBoxKeyBody = z.infer<typeof phoneBoxKeyBody>;

export type PhoneBoxFailureCode =
  | "no-key"
  | "no-pin"
  | "untrusted-certificate"
  | "refused"
  | "unreachable"
  | "bad-response"
  /** A failure of the panel, not of PhoneBox. */
  | "internal";

export interface PhoneBoxFailure {
  code: PhoneBoxFailureCode;
  error: string;
}

/** GET /status */
export interface PhoneBoxStatusResponse {
  hasKey: boolean;
  hasPin: boolean;
  /** The address used while none is set. */
  detectedHost: string | null;
  lastSuccessAt: number | null;
  lastError: { code: PhoneBoxFailureCode; message: string } | null;
}
