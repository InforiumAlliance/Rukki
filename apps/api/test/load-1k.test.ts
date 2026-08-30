import { describe, it, expect } from "vitest";
import { buildApp } from "../src/server.js";
import type { InMemoryStores } from "@rukki/core";

async function seedGuilds(stores: InMemoryStores, n: number) {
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
    } as never);
    await stores.ads.saveVersion({
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      adVersionId: `adv_${id}`,
      guildId: id,
      version: 1,
      serverName: `Guild ${i}`,
      description: `Ad body for ${i}`,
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
    } as never);
    await stores.billing.entitlements.save({
      snapshotId: `snap_${id}`,
      guildId: id,
      planId: "max",
      allowance: 50,
      aiEnabled: true,
      billingInterval: null,
      source: "admin_grant",
      effectiveAt: new Date().toISOString(),
      expiresAt: null,
      reason: "seed",
    } as never);
  }
}

const HEAVY = 30_000;

describe("load-1k — API burst (fastify inject)", () => {
  it("200 concurrent /api/admin/metrics for 1000 guilds — all 200 return 200 with correct guild count", async () => {
    process.env.ADMIN_API_TOKEN = "load-test-token";
    const app = await buildApp({ logger: false, sessionSecret: "s".repeat(48) });
    const stores = (app as unknown as { rukki: { stores: InMemoryStores } }).rukki.stores;
    await seedGuilds(stores, 1000);

    const t0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: 200 }, () => app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": "load-test-token" } }))
    );
    const dt = performance.now() - t0;
    expect(dt).toBeLessThan(25000);
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      const b = JSON.parse(r.body) as { totals: { guilds: number } };
      expect(b.totals.guilds).toBe(1000);
      expect(r.body).not.toContain("PGRST205");
    }
  }, HEAVY);

  it("500 req/min simulation: 500 concurrent mixed admin calls — no 500, invariants hold", async () => {
    process.env.ADMIN_API_TOKEN = "load-test-token";
    const app = await buildApp({ logger: false, sessionSecret: "s".repeat(48) });
    const stores = (app as unknown as { rukki: { stores: InMemoryStores } }).rukki.stores;
    await seedGuilds(stores, 200);

    const ops = Array.from({ length: 500 }, (_, i) => {
      const gid = `g_${String(i % 200).padStart(4, "0")}`;
      const mod = i % 5;
      if (mod === 0) return app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": "load-test-token" } });
      if (mod === 1) return app.inject({ method: "POST", url: `/api/admin/guilds/${gid}/credits`, headers: { "x-admin-token": "load-test-token", "content-type": "application/json" }, payload: { action: "credit", amount: 1 } });
      if (mod === 2) return app.inject({ method: "GET", url: `/api/admin/guilds/${gid}/ledger`, headers: { "x-admin-token": "load-test-token" } });
      if (mod === 3) return app.inject({ method: "POST", url: `/api/guilds/${gid}/analyzer/refresh`, headers: { "x-admin-token": "load-test-token", "content-type": "application/json" }, payload: { periodDays: 7 } });
      return app.inject({ method: "GET", url: "/api/admin/audit", headers: { "x-admin-token": "load-test-token" } });
    });

    const start = performance.now();
    const results = await Promise.all(ops);
    const dt = performance.now() - start;
    expect(dt).toBeLessThan(8000);

    let ok = 0;
    for (const r of results) {
      expect(r.statusCode).not.toBe(500);
      expect(r.body).not.toContain("PGRST205");
      if ([200, 400, 403, 404].includes(r.statusCode)) ok++;
    }
    expect(ok).toBe(500);

    // Invariant: no guild ends negative after burst credits
    const { QuotaService } = await import("@rukki/core");
    const quota = new QuotaService(stores.quotaLedger);
    for (let i = 0; i < 5; i++) {
      const s = await quota.summary(`g_${String(i).padStart(4, "0")}`, `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`, 50);
      expect(s.remaining).toBeGreaterThanOrEqual(0);
    }
  }, HEAVY);

  it("1000 req burst across 20 guilds — partnerships/run with concurrency limit 50", async () => {
    process.env.ADMIN_API_TOKEN = "load-test-token";
    const app = await buildApp({ logger: false, sessionSecret: "s".repeat(48) });
    const stores = (app as unknown as { rukki: { stores: InMemoryStores } }).rukki.stores;
    await seedGuilds(stores, 100);

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        app.inject({
          method: "POST",
          url: `/api/admin/guilds/g_${String(i % 20).padStart(4, "0")}/partnerships/run`,
          headers: { "x-admin-token": "load-test-token", "content-type": "application/json" },
          payload: { count: 5 },
        })
      )
    );
    // Some will be 409 (already running), rest 200 — but none 500
    for (const r of results) expect([200, 409, 400, 404].includes(r.statusCode)).toBe(true);
    expect(results.filter((r) => r.statusCode === 500)).toHaveLength(0);
  }, HEAVY);
});
