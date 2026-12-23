import type { PhoneBoxKeyBody, PhoneBoxStatusResponse } from "../../../shared/api/phonebox";
import { apiGet, apiGetText, apiPost } from "./client";

/** Typed client for the `/api/phonebox` route family. The writes answer 204. */

const BASE = "/api/phonebox";

export const phoneboxApi = {
  status: () => apiGet<PhoneBoxStatusResponse>(`${BASE}/status`),
  /** Store the webhook key; an empty one clears it. */
  saveKey: (key: string) => apiPost<void>(`${BASE}/key`, { key } satisfies PhoneBoxKeyBody, { method: "PUT" }),
  /** Can take half a minute when PhoneBox does not answer. */
  test: () => apiPost<void>(`${BASE}/test`, {}), // the server refuses a request that is not JSON
  trust: () => apiPost<void>(`${BASE}/trust`, {}),
  widget: () => apiGetText(`${BASE}/widget`),
};
