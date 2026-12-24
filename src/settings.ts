/** The message names the variables, never a value. It is for the log, not for callers. */
export class MissingSettingError extends Error {
  constructor(readonly names: string[]) {
    super(`Not set: ${names.join(", ")}. See .env.example.`);
    this.name = "MissingSettingError";
  }
}

/** All of them, or one error that names every variable that is missing. */
export function settings<N extends string>(...names: N[]): Record<N, string> {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) throw new MissingSettingError(missing);
  return Object.fromEntries(names.map((name) => [name, process.env[name]])) as Record<N, string>;
}
