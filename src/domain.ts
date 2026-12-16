export type ProjectRole = "owner" | "maintainer" | "contributor" | "reviewer" | "reader";

export function clampLeaseSeconds(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Math.min(900, Math.max(30, Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 180));
}

export function isGitCommitSha(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value);
}

export function isGitHubCommitUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") return false;
    return /^\/[^/]+\/[^/]+\/commit\/(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function canManageProject(role: unknown): boolean {
  return role === "owner" || role === "maintainer";
}
