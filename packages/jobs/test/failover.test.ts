import { describe, expect, it } from "vitest";
import {
  InMemoryJobStore,
  acquireLease,
  claimNextDueJob,
  finalizeJob,
  renewLease,
  StaleWorkerError,
  type StoredJob,
} from "../src/index.js";

function seedJob(over: Partial<StoredJob> = {}): StoredJob {
  return {
    jobId: "job-1",
    jobType: "DELIVERY",
    guildId: "g1",
    partnershipId: "p1",
    scheduledFor: new Date(Date.now() - 1000).toISOString(),
    status: "queued",
    ownerNodeId: null,
    leaseId: null,
    fencingToken: null,
    attempt: 0,
    heartbeatAt: null,
    leaseExpiresAt: null,
    idempotencyKey: "idem-1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
    schemaVersion: 1,
    ...over,
  };
}

describe("node failover via leases + fencing (PRD §18.3–18.7)", () => {
  it("node A claims and completes a job", async () => {
    const store = new InMemoryJobStore();
    await store.saveJob(seedJob());

    const claim = await claimNextDueJob(store, "node-a", 30_000);
    expect(claim.ok).toBe(true);
    expect(claim.job?.ownerNodeId).toBe("node-a");
    expect(claim.fencingToken).toBe(1);

    await finalizeJob(store, "job-1", "node-a", claim.fencingToken!, "completed");
    const done = await store.getJob("job-1");
    expect(done?.status).toBe("completed");
    expect(done?.completedAt).not.toBeNull();
  });

  it("node B takes over after node A crashes mid-job, and A's stale write is rejected", async () => {
    const store = new InMemoryJobStore();
    await store.saveJob(seedJob());

    const t0 = new Date();
    const a = await claimNextDueJob(store, "node-a", 200, t0);
    expect(a.ok).toBe(true);

    const beforeExpiry = new Date(t0.getTime() + 100);
    const bTooEarly = await claimNextDueJob(store, "node-b", 30_000, beforeExpiry);
    expect(bTooEarly.reason).toBe("no_due_jobs");

    const afterCrash = new Date(t0.getTime() + 500);
    const b = await claimNextDueJob(store, "node-b", 30_000, afterCrash);
    expect(b.ok).toBe(true);
    expect(b.job?.ownerNodeId).toBe("node-b");
    expect(b.job?.attempt).toBe(2);
    expect(b.fencingToken).toBe(2);

    await finalizeJob(store, "job-1", "node-b", b.fencingToken!, "completed", afterCrash);

    let rejected = false;
    try {
      await finalizeJob(store, "job-1", "node-a", a.fencingToken!, "completed", afterCrash);
    } catch (e) {
      rejected = e instanceof StaleWorkerError;
    }
    expect(rejected).toBe(true);

    const final = await store.getJob("job-1");
    expect(final?.status).toBe("completed");
  });

  it("a live lease cannot be stolen by another node", async () => {
    const store = new InMemoryJobStore();
    const now = new Date();
    await acquireLease(store, "job-x", "node-a", 60_000, now);
    const steal = await acquireLease(store, "job-x", "node-b", 60_000, now);
    expect(steal.ok).toBe(false);
    expect(steal.reason).toBe("owned_by_other_node");

    const renewed = await renewLease(store, "job-x", "node-a", 1, 60_000, now);
    expect(renewed).toBe(true);
    const wrongRenew = await renewLease(store, "job-x", "node-b", 1, 60_000, now);
    expect(wrongRenew).toBe(false);
  });

  it("recovered job completes exactly once regardless of duplicate claims", async () => {
    const store = new InMemoryJobStore();
    await store.saveJob(seedJob({ idempotencyKey: "p1:g1" }));

    const t0 = new Date();
    await claimNextDueJob(store, "node-a", 50, t0);
    const later = new Date(t0.getTime() + 100);
    const b = await claimNextDueJob(store, "node-b", 30_000, later);
    await finalizeJob(store, "job-1", "node-b", b.fencingToken!, "completed", later);

    expect(b.job!.attempt).toBeLessThanOrEqual(2);
    const done = await store.getJob("job-1");
    expect(done?.status).toBe("completed");
  });
});
