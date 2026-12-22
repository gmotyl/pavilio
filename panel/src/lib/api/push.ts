import type { PushKeyResponse, PushSubscriptionBody } from "../../../shared/api/push";
import { apiGet, apiPost } from "./client";

/** Typed client for the `/api/push` route family. Storing and deleting answer 204. */

const BASE = "/api/push";

export const pushApi = {
  /** The VAPID public key to subscribe with. */
  key: (init?: { signal?: AbortSignal }) => apiGet<PushKeyResponse>(`${BASE}/key`, init),
  subscribe: (body: PushSubscriptionBody, init?: { signal?: AbortSignal }) =>
    apiPost<void>(`${BASE}/subscriptions`, body, init),
  unsubscribe: (endpoint: string, init?: { signal?: AbortSignal }) =>
    apiPost<void>(`${BASE}/subscriptions`, { endpoint }, { ...init, method: "DELETE" }),
};
