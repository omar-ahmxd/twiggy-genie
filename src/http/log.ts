import { MissingSettingError } from "../settings";

/**
 * Logs an unexpected error without what the user typed. A database error repeats the query with its values, such as an
 * email or an address, and other messages may do the same. So only the kind, the code, the query's name and the place are kept.
 */
export function logError(label: string, error: unknown) {
  if (error instanceof MissingSettingError) return console.error(label, error.message);
  let code: string | undefined, query: string | undefined;
  for (let e = error as { code?: unknown; query?: unknown; cause?: unknown } | undefined, depth = 0; e && depth < 5; e = e.cause as typeof e, depth++) {
    if (typeof e.code === "string") code ??= e.code;
    if (typeof e.query === "string") query ??= nameOf(e.query);
  }
  const at = error instanceof Error ? (error.stack ?? "").split("\n").filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line)).slice(0, 6).map((line) => line.trim()) : [];
  console.error(label, { error: error instanceof Error ? error.name : typeof error, code, query, at });
}

/** "insert into users". */
function nameOf(query: string): string {
  const verb = /^\s*(select|insert|update|delete|with)\b/i.exec(query)?.[1].toLowerCase() ?? "query";
  const table = /\b(?:from|into|update)\s+"?([a-z_]+)"?/i.exec(query)?.[1];
  return [verb === "insert" ? "insert into" : verb === "delete" ? "delete from" : verb, table].filter(Boolean).join(" ");
}
