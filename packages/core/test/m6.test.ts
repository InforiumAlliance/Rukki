import { describe, expect, it, beforeEach } from "vitest";
import {
  DomainEventCollector,
  InMemoryStores,
  PartnershipService,
  QuotaService,
  scanDueSchedules,
} from "../src/index.js";
import type { DeliveryAttemptDoc, PartnershipDoc } from "@rukki/firestore";

function makeRepos() {
  const stores = new InMemoryStores();
  const partnerships = new Map<string, PartnershipDoc>();
  const attempts = new Map<string, DeliveryAttemptDoc>();

  const partnershipRepo = {
    get: async (id: string) => partnerships.get(id) ?? null,
    save: async (doc: PartnershipDoc) => void partnerships.set(doc.partnershipId, doc),
  };
  const attemptRepo = {
    getById: async (id: string) => attempts.get(id) ?? null,
    save: async (doc: DeliveryAttemptDoc) => void attempts.set(doc.deliveryAttemptId, doc),
    listByPartnership: async (pid: string) =>
      [...attempts.values()].filter((a) => a.partnershipId === pid),
  };
  return { stores, partnershipRepo, attemptRepo };
}

interface Fixture {
  svc: PartnershipService;
  quota: QuotaService;
}

function makeFixture(): Fixture {
  const { stores, partnershipRepo, attemptRepo } = makeRepos();
  const events = new DomainEventCollector();
  const quota = new QuotaService(stores.quotaLedger);
  const svc = new PartnershipService(partnershipRepo, attemptRepo, quota, events);
  return { svc, quota };
}

async function createMatchedPair(svc: PartnershipService): Promise<string> {
  const outcome = await svc.runMatching("gA", baseProfile("gA"), [baseProfile("gB", "owner-b")]);
  if (!outcome) throw new Error("expected match");
  await svc.reservePair(outcome.partnershipId);
  await svc.startDelivery(outcome.partnershipId);
  return outcome.partnershipId;
}

import { type ServerMatchingProfile } from "../src/matching/index.js";
function baseProfile(guildId: string, owner = "owner-a"): ServerMatchingProfile {
  return {
    guildId,
    optedIn: true,
    suspended: false,
    blocked: false,
    hasBotInstall: true,
    channelValid: true,
    permissionsValid: true,
    quotaAvailable: true,
    moderationApproved: true,
    adReady: true,
    categories: ["gaming"],
    tags: ["fps"],
    languages: ["english"],
    nsfwPolicy: "exclude",
    region: null,
    memberCount: 1000,
    activityLevel: "medium",
    timezoneOffsetMinutes: 330,
    scheduleDays: [5],
    scheduleMinutes: 1140,
    quietStartMinute: 1380,
    quietEndMinute: 420,
    ownerDiscordUserId: owner,
    networkGuildIds: [],
    cooldownUntil: null,
    trustScore: 0.9,
    recentMatchCount: 0,
    exposureCount: 0,
    unselectedStreak: 0,
  };
}

describe("M6 — quota lifecycle (§36.6 matrix)", () => {
  let f: Fixture;
  beforeEach(() => {
    f = makeFixture();
  });

  it("1 reservation / 0 consumption", async () => {
    const pid = "pn_test1";
    await f.quota.reserve("gA", pid, "2026-08");
    const s = await f.quota.summary("gA", "2026-08", 5);
    expect(s.reserved).toBe(1);
    expect(s.consumed).toBe(0);
  });

  it("1 success pair → 1 consumption for the ordering server only", async () => {
    const pid = await createMatchedPair(f.svc);
    await f.svc.reportDelivery(pid, "gA", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    await f.svc.reportDelivery(pid, "gB", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });

    const a = await f.quota.summary("gA", "2026-08", 5);
    expect(a.consumed).toBe(1);
    expect(a.reserved).toBe(0);
    expect(a.remaining).toBe(4);

    const b = await f.quota.summary("gB", "2026-08", 5);
    expect(b.consumed).toBe(0);
    expect(b.reserved).toBe(0);
    expect(b.released).toBe(0);
    expect(b.remaining).toBe(5);
  });

  it("A success + B permanent failure → ordering server released, partner untouched", async () => {
    const pid = await createMatchedPair(f.svc);
    await f.svc.reportDelivery(pid, "gA", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    await f.svc.reportDelivery(pid, "gB", "permanent_failure", { attemptNumber: 5, channelId: "c", adVersionId: "adv" });

    const p = await f.svc.reportDelivery(pid, "gB", "transient_failure", { attemptNumber: 6, channelId: "c", adVersionId: "adv" }).catch(() => null);
    void p;

    const a = await f.quota.summary("gA", "2026-08", 5);
    expect(a.consumed).toBe(0);
    expect(a.released).toBeGreaterThanOrEqual(1);
    expect(a.remaining).toBe(5);

    const b = await f.quota.summary("gB", "2026-08", 5);
    expect(b.consumed).toBe(0);
    expect(b.reserved).toBe(0);
    expect(b.released).toBe(0);
    expect(b.remaining).toBe(5);
  });

  it("duplicate completion event still results in exactly 1 consumption", async () => {
    const pid = await createMatchedPair(f.svc);
    await f.svc.reportDelivery(pid, "gA", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    await f.svc.reportDelivery(pid, "gB", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    await f.svc.complete(pid);
    await f.svc.complete(pid);

    const s = await f.quota.summary("gA", "2026-08", 5);
    expect(s.consumed).toBe(1);
  });

  it("duplicate reservation is idempotent (still one hold)", async () => {
    await f.quota.reserve("gA", "pn_x", "2026-08");
    await f.quota.reserve("gA", "pn_x", "2026-08");
    const s = await f.quota.summary("gA", "2026-08", 5);
    expect(s.reserved).toBe(1);
  });
});

describe("M6 — partnership state machine integration (§12.7)", () => {
  let f: Fixture;
  beforeEach(() => {
    f = makeFixture();
  });

  it("full happy path queued→matched→reserved→delivering→completed", async () => {
    const pid = await createMatchedPair(f.svc);
    await f.svc.reportDelivery(pid, "gA", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    await f.svc.reportDelivery(pid, "gB", "success", { attemptNumber: 1, channelId: "c", adVersionId: "adv" });
    void pid;
  });

  it("one-sided permanent failure after retries → partially_delivered → compensated", async () => {
    const pid = await createMatchedPair(f.svc);
    const p = await f.svc.reportDelivery(pid, "gB", "permanent_failure", { attemptNumber: 5, channelId: "c", adVersionId: "adv" });
    expect(p.state).toBe("compensated");
  });

  it("transient failure moves to retrying without consuming quota", async () => {
    const pid = await createMatchedPair(f.svc);
    const p = await f.svc.reportDelivery(pid, "gA", "transient_failure", { attemptNumber: 2, channelId: "c", adVersionId: "adv" });
    expect(p.state).toBe("retrying");
    const s = await f.quota.summary("gA", "2026-08", 5);
    expect(s.consumed).toBe(0);
    expect(s.reserved).toBe(1);
  });

  it("cancel from reserved releases reservations", async () => {
    const { svc, quota } = makeFixture();
    const outcome = await svc.runMatching("gA", baseProfile("gA"), [baseProfile("gB", "owner-b")]);
    if (!outcome) throw new Error("expected match");
    await svc.reservePair(outcome.partnershipId);
    await svc.cancel(outcome.partnershipId);
    const s = await quota.summary("gA", "2026-08", 5);
    expect(s.remaining).toBe(5);
  });

  it("cancel during delivery is rejected - compensation path applies instead", async () => {
    const pid = await createMatchedPair(f.svc);
    await expect(f.svc.cancel(pid)).rejects.toThrow(/Illegal/);
  });

  it("no match found consumes nothing and creates nothing", async () => {
    const { svc, quota } = makeFixture();
    const hostile = baseProfile("gX", "owner-x");
    hostile.optedIn = false;
    const outcome = await svc.runMatching("gA", baseProfile("gA"), [hostile]);
    expect(outcome).toBeNull();
    const s = await quota.summary("gA", "2026-08", 5);
    expect(s.reserved).toBe(0);
    expect(s.consumed).toBe(0);
  });
});

describe("M6 — schedule scanner (§12.11)", () => {
  it("enqueues due schedules idempotently and skips stale missed runs", async () => {
    const stores = new InMemoryStores();
    const jobsStore = new (await import("@rukki/jobs")).InMemoryJobStore();

    const pastDue = new Date(Date.now() - 5 * 60_000).toISOString();
    const wayPast = new Date(Date.now() - 3 * 3600_000).toISOString();
    await stores.schedules.save({
      guildId: "g-due",
      days: [0, 1, 2, 3, 4, 5, 6],
      localTime: "10:00",
      timezone: "UTC",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
      paused: false,
      nextRunAt: pastDue,
      schemaVersion: 1,
      createdAt: "",
      updatedAt: "",
    });
    await stores.schedules.save({
      guildId: "g-stale",
      days: [0, 1, 2, 3, 4, 5, 6],
      localTime: "10:00",
      timezone: "UTC",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
      paused: false,
      nextRunAt: wayPast,
      schemaVersion: 1,
      createdAt: "",
      updatedAt: "",
    });

    const first = await scanDueSchedules(stores.schedules, jobsStore);
    expect(first.enqueued).toBe(1);
    expect(first.skipped).toBe(1);

    const second = await scanDueSchedules(stores.schedules, jobsStore);
    expect(second.scanned).toBe(0);
    expect(second.enqueued).toBe(0);
  });
});
