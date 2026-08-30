import { describe, expect, it } from "vitest";
import {
  InMemoryIdempotencyStore,
  IdempotencyConflictError,
  beginIdempotentOperation,
  DEFAULT_RETRY_SCHEDULE_MS,
  effectiveDelayMs,
  recoverExpiredJobs,
  retryDelayMs,
  shouldGiveUp,
  InMemoryJobStore,
  MAX_DELIVERY_ATTEMPTS,
} from "../src/index.js";

describe("M4 — retry policy (§12.10)", () => {
  it("follows 0s/15s/1m/5m/15m schedule", () => {
    expect(DEFAULT_RETRY_SCHEDULE_MS).toEqual([0, 15_000, 60_000, 300_000, 900_000]);
    expect(retryDelayMs(0)).toBe(0);
    expect(retryDelayMs(2)).toBe(60_000);
  });

  it("gives up after max attempts", () => {
    expect(shouldGiveUp(4)).toBe(false);
    expect(shouldGiveUp(5)).toBe(true);
    expect(MAX_DELIVERY_ATTEMPTS).toBe(5);
  });

  it("honors Discord-provided retry_after when longer than our schedule", () => {
    const d = effectiveDelayMs(1, { retryAfterMs: 45_000, isGlobal: false });
    expect(d).toBeGreaterThan(15_000);
    const global = effectiveDelayMs(1, { retryAfterMs: 45_000, isGlobal: true });
    expect(global).toBeGreaterThan(d);
    const normal = effectiveDelayMs(3, { retryAfterMs: 100, isGlobal: false });
    expect(normal).toBe(300_000);
  });
});

describe("M4 — idempotency store (§23)", () => {
  it("replays the stored result for identical key+hash", async () => {
    const store = new InMemoryIdempotencyStore();
    const first = await beginIdempotentOperation<string>(store, "op1", "hashA");
    expect(first.kind).toBe("fresh");
    await (first as { complete: (r: string) => Promise<void> }).complete("done");

    const replay = await beginIdempotentOperation<string>(store, "op1", "hashA");
    expect(replay).toEqual({ kind: "replayed", result: "done" });
  });

  it("conflicts when same key arrives with a different payload hash", async () => {
    const store = new InMemoryIdempotencyStore();
    await beginIdempotentOperation(store, "op2", "hashX");
    await expect(beginIdempotentOperation(store, "op2", "hashY")).rejects.toThrow(IdempotencyConflictError);
  });

  it("in-flight duplicate gets fresh-completer and converges to one result", async () => {
    const store = new InMemoryIdempotencyStore();
    const a = await beginIdempotentOperation<number>(store, "op3", "h");
    const b = await beginIdempotentOperation<number>(store, "op3", "h");
    if (a.kind !== "fresh" || b.kind !== "fresh") throw new Error("expected fresh");
    await a.complete(42);
    await b.complete(99);
    const final = await beginIdempotentOperation<number>(store, "op3", "h");
    expect(final).toEqual({ kind: "replayed", result: 42 });
  });
});

describe("M4 — lease recovery worker", () => {
  it("resets running jobs whose leases expired and fails those past max attempts", async () => {
    const store = new InMemoryJobStore();
    const mk = (jobId: string, attempt: number) => ({
      jobId,
      jobType: "DELIVERY" as const,
      guildId: "g1",
      partnershipId: "p1",
      scheduledFor: new Date(Date.now() - 5000).toISOString(),
      status: "running" as const,
      ownerNodeId: "dead-node",
      leaseId: jobId,
      fencingToken: 9,
      attempt,
      heartbeatAt: null,
      leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      idempotencyKey: `k-${jobId}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
      schemaVersion: 1 as const,
    });
    await store.saveJob(mk("job-young", 1));
    await store.saveJob(mk("job-old", 5));

    const report = await recoverExpiredJobs(store);
    expect(report.recovered).toHaveLength(2);
    const young = await store.getJob("job-young");
    const old = await store.getJob("job-old");
    expect(young?.status).toBe("retrying");
    expect(old?.status).toBe("failed");
    expect(young?.ownerNodeId).toBeNull();
  });
});
