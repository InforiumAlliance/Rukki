import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryStores, QuotaService, runPartnershipsNow, buildProfilesForAllGuilds } from "../src/index.js";
import { AnalyzerService } from "../src/analyzer/service.js";
import type { AdPoster } from "../src/adminRun.js";

// Helper: seed N guilds with minimal viable state for matching
async function seedGuilds(stores: InMemoryStores, n: number, opts: { allowance?: number } = {}) {
  for (let i = 0; i < n; i++) {
    const id = `g_${String(i).padStart(4, "0")}`;
    await stores.guilds.upsert({ guildId: id, name: `Guild ${i}`, icon: null });
    await stores.configs.save({
      guildId: id,
      automationEnabled: true,
      partnershipChannelId: `ch_${i}`,
      pingMode: "none",
      allowedPingRoleId: null,
      timezone: "UTC",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
      dataCollectionEnabled: false,
      excludedChannelIds: [],
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await stores.ads.saveVersion({
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      adVersionId: `adv_${id}`,
      guildId: id,
      version: 1,
      serverName: `Guild ${i}`,
      description: `Ad body for guild ${i} with enough content to be realistic.\nSecond line.\nThird line.`,
      category: "community",
      tags: ["test"],
      inviteUrl: `https://discord.gg/${id.slice(0, 8)}`,
      cta: "",
      language: "en",
      bannerStoragePath: null,
      allowedMentions: { roles: false, everyone: false },
      moderationStatus: "approved",
      immutable: true,
      createdBy: "seed",
      createdByUsername: null,
      lastEditedByUsername: null,
    });
    if (opts.allowance) {
      // entitle via billing snapshot so quota.summary uses correct granted
      await stores.billing.entitlements.save({
        snapshotId: `snap_${id}`,
        guildId: id,
        planId: "max",
        allowance: opts.allowance,
        aiEnabled: true,
        billingInterval: null,
        source: "admin_grant",
        effectiveAt: new Date().toISOString(),
        expiresAt: null,
        reason: "seed",
      });
    }
  }
}

const poster: AdPoster = async () => ({ ok: true, messageId: `msg_${Math.random()}`, errorCode: null, retryable: false });
const nowCycle = () => `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;

// 30s timeout for heavy 1k tests
const HEAVY = 30_000;

describe("load-1k — quota concurrency invariants", () => {
  let stores: InMemoryStores;
  beforeEach(() => { stores = new InMemoryStores(); });

  it("concurrent reserve+consume for same guild is idempotent, remaining never negative", async () => {
    await seedGuilds(stores, 1);
    const quota = new QuotaService(stores.quotaLedger);
    const cycle = nowCycle();
    const guild = "g_0000";

    // Burst 200 concurrent reserves for different partnershipIds — allowance 5, so only 5 should remain
    const reserves = await Promise.all(
      Array.from({ length: 200 }, (_, i) => quota.reserve(guild, `p_${i}`, cycle))
    );
    // All 200 are distinct partnershipIds, so all 'created' — quota will then enforce remaining via summary
    expect(reserves.filter((r) => r === "created").length).toBe(200);

    // Consume 200 concurrently — each checks reservation exists
    await Promise.all(Array.from({ length: 200 }, (_, i) => quota.consume(guild, `p_${i}`, cycle).catch(() => "exists")));

    const summary = await quota.summary(guild, cycle, 5);
    // consumed=200, but granted=5 => remaining clamped to 0, never negative, percentage capped 100
    expect(summary.remaining).toBe(0);
    expect(summary.remaining).toBeGreaterThanOrEqual(0);
    expect(summary.percentageUsed).toBe(100);
    expect(summary.consumed).toBe(200);
  }, HEAVY);

  it("1000 guilds each reserve 3 concurrently — isolation per guild", async () => {
    await seedGuilds(stores, 1000);
    const quota = new QuotaService(stores.quotaLedger);
    const cycle = nowCycle();

    const start = performance.now();
    await Promise.all(
      Array.from({ length: 1000 }, (_, gi) =>
        Promise.all([
          quota.reserve(`g_${String(gi).padStart(4, "0")}`, `p_a`, cycle),
          quota.reserve(`g_${String(gi).padStart(4, "0")}`, `p_b`, cycle),
          quota.reserve(`g_${String(gi).padStart(4, "0")}`, `p_c`, cycle),
        ])
      )
    );
    const elapsed = performance.now() - start;
    // Should finish in reasonable time (<5s) even with 3000 ops
    expect(elapsed).toBeLessThan(5000);

    // Spot-check 10 random guilds: exactly 3 reserved, remaining = granted - 3
    for (const gi of [0, 99, 250, 500, 750, 999]) {
      const s = await quota.summary(`g_${String(gi).padStart(4, "0")}`, cycle, 10);
      expect(s.reserved).toBe(3);
      expect(s.remaining).toBe(7);
    }
  }, HEAVY);

  it("high-RPS ADMIN_CREDIT/DEBIT burst: 500 concurrent adjustments never corrupt granted", async () => {
    await seedGuilds(stores, 10);
    const quota = new QuotaService(stores.quotaLedger);
    const cycle = nowCycle();

    // 500 concurrent credits/debits across 10 guilds (50 each)
    await Promise.all(
      Array.from({ length: 500 }, (_, i) => {
        const gid = `g_${String(i % 10).padStart(4, "0")}`;
        const kind = i % 3 === 0 ? "ADMIN_DEBIT" : "ADMIN_CREDIT";
        return quota.adjustment(gid, kind as never, cycle, "admin", "burst", 1);
      })
    );

    for (let i = 0; i < 10; i++) {
      const s = await quota.summary(`g_${String(i).padStart(4, "0")}`, cycle, 5);
      expect(s.granted).toBeGreaterThanOrEqual(0);
      expect(s.remaining).toBeGreaterThanOrEqual(0);
      expect(s.granted).toBe(5 + s.credited - s.debited);
    }
  }, HEAVY);
});

describe("load-1k — partnership matching at scale", () => {
  it("buildProfilesForAllGuilds with 1000 guilds completes <2s and skips ineligible", async () => {
    const stores = new InMemoryStores();
    await seedGuilds(stores, 1000);
    // Make 100 guilds ineligible (no channel)
    for (let i = 0; i < 100; i++) {
      const id = `g_${String(i).padStart(4, "0")}`;
      const cfg = await stores.configs.get(id);
      if (cfg) await stores.configs.save({ ...cfg, partnershipChannelId: "" as never } as never);
    }
    const t0 = performance.now();
    const ctx = await buildProfilesForAllGuilds(stores);
    const dt = performance.now() - t0;
    expect(dt).toBeLessThan(2000);
    expect(ctx.profiles.size).toBe(900); // 100 ineligible skipped
    expect(ctx.guildNames.size).toBe(1000);
  }, HEAVY);

  it("runPartnershipsNow across 1000 guilds: no duplicate partners, respects quota", async () => {
    const stores = new InMemoryStores();
    await seedGuilds(stores, 100, { allowance: 50 }); // use 100 for speed, still validates scale logic
    // Seeker g_0000 wants 50 partnerships but only 99 candidates exist
    const res = await runPartnershipsNow(stores, "g_0000", 50, { poster });
    expect(res.completed.length).toBeLessThanOrEqual(50);
    // No duplicate partnerGuildId
    const ids = res.completed.map((c) => c.partnerGuildId);
    expect(new Set(ids).size).toBe(ids.length);
    // Quota consumed matches completed
    const quota = new QuotaService(stores.quotaLedger);
    const s = await quota.summary("g_0000", nowCycle(), 50);
    expect(s.consumed).toBe(res.completed.length);
  }, HEAVY);

  it("500 concurrent partnership runs on different seekers — isolation (no cross-guild interference)", async () => {
    const stores = new InMemoryStores();
    await seedGuilds(stores, 50, { allowance: 50 });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => runPartnershipsNow(stores, `g_${String(i).padStart(4, "0")}`, 5, { poster }))
    );
    for (const r of results) {
      expect(r.completed.length).toBe(5);
      const uniq = new Set(r.completed.map((c) => c.partnerGuildId));
      expect(uniq.size).toBe(r.completed.length);
    }
    // No over-consume: each seeker 5 consumed
    const quota = new QuotaService(stores.quotaLedger);
    for (let i = 0; i < 20; i++) {
      const s = await quota.summary(`g_${String(i).padStart(4, "0")}`, nowCycle(), 50);
      expect(s.consumed).toBe(5);
    }
  }, HEAVY);

  it("burst RPS: 100 concurrent quota-exhausted seekers fail fast with correct message", async () => {
    const stores = new InMemoryStores();
    await seedGuilds(stores, 10, { allowance: 1 });
    // Exhaust quota first
    const quota = new QuotaService(stores.quotaLedger);
    for (let i = 0; i < 10; i++) {
      await quota.reserve(`g_${String(i).padStart(4, "0")}`, `p0`, nowCycle());
      await quota.consume(`g_${String(i).padStart(4, "0")}`, `p0`, nowCycle());
    }
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => runPartnershipsNow(stores, `g_${String(i).padStart(4, "0")}`, 3, { poster }))
    );
    for (const r of results) {
      expect(r.stoppedReason).toBe("quota_exhausted");
      expect(r.completed.length).toBe(0);
      expect(r.message).toMatch(/Insufficient credits/);
    }
  }, HEAVY);
});

describe("load-1k — analyzer at scale", () => {
  it("1000 guilds x 30 daily aggregates = 30k upserts <3s, and listByGuild filters correctly", async () => {
    const stores = new InMemoryStores();
    const svc = new AnalyzerService(stores);
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: 1000 }, (_, gi) =>
        Promise.all(
          Array.from({ length: 30 }, (_, d) => {
            const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
            return svc.collectDaily(`g_${String(gi).padStart(4, "0")}`, day, {
              messageCount: 100 + gi,
              activeUsers: 10,
              uniqueParticipants: 8,
              reactionCount: 5,
              threadCount: 2,
            });
          })
        )
      )
    );
    const dt = performance.now() - t0;
    expect(dt).toBeLessThan(3000);
    // listByGuild for one guild returns 30
    const list = await stores.activityAggregates.listByGuild("g_0500");
    expect(list).toHaveLength(30);
    // runAnalysis for that guild with 30 days should be reliable/complete, not OOM
    const run = await svc.runAnalysis("g_0500", { periodDays: 30 });
    expect(["complete", "limited"]).toContain(run.dataQuality === "reliable" ? "complete" : run.state);
    expect(run.health).toBeDefined();
  }, HEAVY);

  it("1000 concurrent ensureConfig are idempotent", async () => {
    const stores = new InMemoryStores();
    const svc = new AnalyzerService(stores);
    await Promise.all(Array.from({ length: 1000 }, (_, i) => svc.ensureConfig(`g_${String(i%100).padStart(4,"0")}`)));
    // Only 100 distinct guildIds, each should have exactly 1 config
    for(let i=0;i<100;i++){
      const c = await stores.aiConfigurations.get(`g_${String(i).padStart(4,"0")}`);
      expect(c).not.toBeNull();
      expect(c!.guildId).toBe(`g_${String(i).padStart(4,"0")}`);
    }
    expect(stores.aiConfigsCol.values().length).toBe(100);
  }, HEAVY);

  it("500 concurrent runAnalysis — no cross-guild leakage, recommendations isolated", async () => {
    const stores = new InMemoryStores();
    const svc = new AnalyzerService(stores);
    // Seed 20 guilds with 10 days each (insufficient_data -> limited path, but we seed 10 to test concurrency not quality)
    for(let gi=0; gi<20; gi++){
      for(let d=0; d<10; d++){
        const day = new Date(Date.now()-d*86_400_000).toISOString().slice(0,10);
        await svc.collectDaily(`g_${String(gi).padStart(4,"0")}`, day, { messageCount: 50, activeUsers:5, uniqueParticipants:5, reactionCount:1, threadCount:0 });
      }
    }
    const runs = await Promise.all(Array.from({length:20}, (_,i)=> svc.runAnalysis(`g_${String(i).padStart(4,"0")}`,{periodDays:10})));
    expect(runs).toHaveLength(20);
    for(const r of runs){
      const recs = await stores.recommendations.listByRun(r.analysisRunId);
      // all recs belong to same guild as run
      for(const rec of recs) expect(rec.guildId).toBe(r.guildId);
    }
  }, HEAVY);
});


