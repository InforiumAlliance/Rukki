import { describe, expect, it } from "vitest";
import { checkLease, isStaleFencingToken, type JobLease } from "../src/index.js";

const lease = (over: Partial<JobLease> = {}): JobLease => ({
  jobId: "job1",
  nodeId: "node-a",
  fencingToken: 101,
  attempt: 1,
  leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
  heartbeatAt: new Date().toISOString(),
  ...over,
});

describe("lease/fencing rules (PRD §18.4–18.7)", () => {
  it("allows the valid owner with a live token", () => {
    expect(checkLease(lease(), "node-a", 101).allowed).toBe(true);
  });

  it("denies a different node (wrong_owner)", () => {
    expect(checkLease(lease(), "node-b", 101)).toEqual({
      allowed: false,
      reason: "wrong_owner",
    });
  });

  it("denies a stale token holder after failover", () => {
    expect(checkLease(lease({ fencingToken: 102 }), "node-a", 101)).toEqual({
      allowed: false,
      reason: "stale_token",
    });
  });

  it("denies an expired lease", () => {
    const expired = lease({
      leaseExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    const decision = checkLease(expired, "node-a", 101);
    expect(decision.allowed).toBe(false);
    expect(["expired", "stale_token"]).toContain(decision.reason);
  });

  it("flags old tokens as stale for write rejection", () => {
    expect(isStaleFencingToken(100, 102)).toBe(true);
    expect(isStaleFencingToken(102, 102)).toBe(false);
    expect(isStaleFencingToken(103, 102)).toBe(false);
  });
});
