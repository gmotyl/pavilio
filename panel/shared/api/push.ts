import { z } from "zod";

/**
 * API contract for the `/api/push` route family. Request schemas: the server answers
 * `400 { error: <first issue> }`. Responses are plain interfaces.
 */

const ENDPOINT = "endpoint must be an https URL";
const KEYS = "keys must hold p256dh and auth";

/** What `PushSubscription.toJSON()` yields in the browser; other fields are dropped. */
export const pushSubscriptionBody = z.object(
  {
    endpoint: z.url({ protocol: /^https$/, error: ENDPOINT }),
    keys: z.object(
      { p256dh: z.string({ error: KEYS }).min(1, KEYS), auth: z.string({ error: KEYS }).min(1, KEYS) },
      { error: KEYS },
    ),
  },
  { error: "request body must be an object" },
);
export type PushSubscriptionBody = z.infer<typeof pushSubscriptionBody>;

/** GET /key — the VAPID public key, base64url, as `pushManager.subscribe` takes it. */
export interface PushKeyResponse {
  publicKey: string;
}
