export type FieldErrors = Record<string, string>;
export type ApiResult<T> = { status: number; data: T | null; error: string | null; fields: FieldErrors };

/** The server answers a missing session in words for API clients. */
const SIGNED_OUT = "Your session has ended. Go to the home page to start a new demo or log in.";
const OFFLINE = "Could not reach Twiggy. Check your connection and try again.";

const BROKEN = "The server had a problem. Please try again.";

function readJson(text: string) {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** Calls our REST API. Never throws: a refusal, a bad input and a dead network all come back as `error`. */
export async function api<T>(path: string, method: "GET" | "POST" | "PUT" | "DELETE" = "GET", body?: unknown): Promise<ApiResult<T>> {
  try {
    const response = await fetch(path, {
      method,
      ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const data = text ? readJson(text) : null;
    if (data === undefined) return { status: response.status, data: null, error: BROKEN, fields: {} };
    if (response.ok) return { status: response.status, data, error: null, fields: {} };
    if (response.status === 401 && !path.startsWith("/api/auth/")) return { status: 401, data: null, error: SIGNED_OUT, fields: {} };
    const issues: { field: string; message: string }[] = data?.details ?? [];
    return {
      status: response.status, data,
      error: issues.length > 0 ? `Please check: ${[...new Set(issues.map((i) => i.message))].join(" ")}` : data?.message ?? data?.error ?? "Something went wrong. Please try again.",
      fields: Object.fromEntries(issues.map((i) => [i.field.split(".")[0], i.message])),
    };
  } catch {
    return { status: 0, data: null, error: OFFLINE, fields: {} };
  }
}
