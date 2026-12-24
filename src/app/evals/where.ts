const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** Where the saved conversations ran, for a reader of the live site. */
export function whereRun(target: string): string {
  const host = URL.canParse(target) ? new URL(target).hostname : "";
  if (LOCAL.test(host)) return "They ran against a copy of this app on the developer’s computer, not on the live site.";
  return `They ran against ${target.replace(/\/$/, "")}.`;
}
