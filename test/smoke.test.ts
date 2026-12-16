import { describe, expect, it } from "vitest";
import { canManageProject, clampLeaseSeconds, isGitCommitSha } from "../src/domain";

describe("P006 collaboration domain guards", () => {
  it("clamps leases to the supported 30–900 second window", () => {
    expect(clampLeaseSeconds(1)).toBe(30);
    expect(clampLeaseSeconds(180)).toBe(180);
    expect(clampLeaseSeconds(3600)).toBe(900);
    expect(clampLeaseSeconds("invalid")).toBe(180);
  });

  it("accepts only full Git commit object IDs", () => {
    expect(isGitCommitSha("a".repeat(40))).toBe(true);
    expect(isGitCommitSha("b".repeat(64))).toBe(true);
    expect(isGitCommitSha("abc123")).toBe(false);
    expect(isGitCommitSha("")).toBe(false);
    expect(isGitCommitSha(null)).toBe(false);
  });

  it("limits project administration to owner and maintainer roles", () => {
    expect(canManageProject("owner")).toBe(true);
    expect(canManageProject("maintainer")).toBe(true);
    expect(canManageProject("contributor")).toBe(false);
    expect(canManageProject("reader")).toBe(false);
    expect(canManageProject(undefined)).toBe(false);
  });
});
