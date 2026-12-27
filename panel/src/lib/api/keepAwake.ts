import type { KeepAwakeResponse } from "../../../shared/api/keep-awake";
import { apiGet } from "./client";

/** Typed client for the `/api/keep-awake` route family. */

export const keepAwakeApi = {
  get: () => apiGet<KeepAwakeResponse>("/api/keep-awake"),
};
