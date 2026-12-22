// web-push 4 ships no types and `@types/web-push` describes v3. Only what the panel uses.
declare module "web-push" {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };

  /** What `sendNotification` does to the payload. Used by a test only. */
  export function encrypt(
    p256dh: string,
    auth: string,
    payload: string,
    contentEncoding: "aes128gcm",
  ): { cipherText: Buffer };

  /** Rejects with `WebPushError` for an answer outside 2xx, else with the underlying error. */
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      TTL: number;
      urgency: "very-low" | "low" | "normal" | "high";
      topic: string;
      /** Milliseconds the socket may stay idle, not a limit on the whole request. */
      timeout: number;
      agent: import("node:https").Agent;
    },
  ): Promise<unknown>;

  /** Also carries the endpoint, the response headers and the body: never log it whole. */
  export class WebPushError extends Error {
    constructor(message: string, statusCode: number, headers: object, body: string, endpoint: string);
    statusCode: number;
  }
}
