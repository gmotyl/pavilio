/** API contract for the `/api/keep-awake` route family. */

/** GET / */
export interface KeepAwakeResponse {
  /** Whether this panel can hold off its PC's sleep: only in WSL. */
  supported: boolean;
}
