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

type Method = "POST" | "PUT" | "PATCH" | "DELETE";

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text as the body.
  }
  const error =
    body !== null && typeof body === "object" && "error" in body ? body.error : undefined;
  const message = typeof error === "string" && error ? error : `HTTP ${res.status}`;
  throw new ApiError(res.status, body, message);
}

export async function apiGet<T>(url: string, init?: { signal?: AbortSignal }): Promise<T> {
  // Forward an init only when one is given, so a plain GET stays `fetch(url)`.
  return handle<T>(await (init ? fetch(url, { signal: init.signal }) : fetch(url)));
}

export async function apiPost<T>(
  url: string,
  body?: unknown | FormData,
  init?: { method?: Method; signal?: AbortSignal },
): Promise<T> {
  const request: RequestInit = { method: init?.method ?? "POST" };
  if (init?.signal) request.signal = init.signal;
  if (body instanceof FormData) {
    // Let the browser set the multipart boundary.
    request.body = body;
  } else if (body !== undefined) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(body);
  }
  return handle<T>(await fetch(url, request));
}
