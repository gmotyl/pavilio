/**
 * Typed fetch core for the panel's API families. Callers get the contract
 * type on 2xx and a single `ApiError` otherwise; network errors and aborts
 * from `fetch` itself pass through untouched.
 */

export class ApiError extends Error {
  readonly status: number;
  /** Parsed JSON when the body is JSON, otherwise the raw response text. */
  readonly body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/**
 * A 2xx answer of an unexpected shape, raised by a reader that checks it. Asking again gets the
 * same answer, so the query client never retries it.
 */
export class ShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShapeError";
  }
}

/** Whether `error` is a 4xx answer: a client error does not heal by asking again. */
export function isClientError(error: unknown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

type Method = "POST" | "PUT" | "PATCH" | "DELETE";

/** The `error` field of an error body, when it is a string. */
export function bodyError(body: unknown): string | undefined {
  const error = body !== null && typeof body === "object" && "error" in body ? body.error : undefined;
  return typeof error === "string" ? error : undefined;
}

/**
 * `HTTP <status>` for an `ApiError`, otherwise the error's own message: what
 * call sites showed before the core read the server's `error` field.
 */
export function statusMessage(e: unknown): string {
  if (e instanceof ApiError) return `HTTP ${e.status}`;
  return e instanceof Error ? e.message : String(e);
}

async function handle<T>(res: Response, as: "json" | "text" = "json"): Promise<T> {
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (as === "text" ? await res.text() : await res.json()) as T;
  }
  throw await refusal(res);
}

async function refusal(res: Response): Promise<ApiError> {
  return new ApiError(res.status, ...(await errorBody(res)));
}

/** The error body (parsed JSON, else the text) and the message it carries. */
async function errorBody(res: Response): Promise<[unknown, string]> {
  let body: unknown;
  if (typeof res.text !== "function") {
    // Stub-shaped responses only: hand-rolled test fetch stubs often offer
    // `json()` but no `text()`. A real Response always has `text()`, so this
    // branch never runs in the browser. A stub with no readable body still
    // reports the status.
    body = await Promise.resolve()
      .then(() => res.json())
      .catch(() => "");
  } else {
    // A failed body read (aborted stream, already consumed) still reports the status.
    const text = await res.text().catch(() => "");
    body = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: keep the text as the body.
    }
  }
  return [body, bodyError(body) || `HTTP ${res.status}`];
}

// Forward an init only when one is given, so a plain GET stays `fetch(url)`.
const get = (url: string, init?: { signal?: AbortSignal }) => (init ? fetch(url, { signal: init.signal }) : fetch(url));

export async function apiGet<T>(url: string, init?: { signal?: AbortSignal }): Promise<T> {
  return handle<T>(await get(url, init));
}

/** `apiGet` for endpoints answering plain text (file contents, diffs). */
export async function apiGetText(url: string, init?: { signal?: AbortSignal }): Promise<string> {
  return handle<string>(await get(url, init), "text");
}

type WriteInit = { method?: Method; signal?: AbortSignal };

function write(url: string, body: unknown | FormData, init: WriteInit | undefined): Promise<Response> {
  const request: RequestInit = { method: init?.method ?? "POST" };
  if (init?.signal) request.signal = init.signal;
  if (body instanceof FormData) {
    // Let the browser set the multipart boundary.
    request.body = body;
  } else if (body !== undefined) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(body);
  }
  return fetch(url, request);
}

export async function apiPost<T>(url: string, body?: unknown | FormData, init?: WriteInit): Promise<T> {
  return handle<T>(await write(url, body, init));
}

/** `apiPost` for a caller that needs only the outcome: any 2xx resolves, its body unread. */
export async function apiSend(url: string, body?: unknown | FormData, init?: WriteInit): Promise<void> {
  const res = await write(url, body, init);
  if (!res.ok) throw await refusal(res);
}
