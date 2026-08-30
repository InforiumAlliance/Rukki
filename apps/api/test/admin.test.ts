import { describe, expect, it, beforeEach } from "vitest";
import { buildApp } from "../src/server.ts";
import type { InMemoryStores } from "@rukki/core";

const TOKEN = "test-admin-token";
let app: Awaited<ReturnType<typeof buildApp>>;
let stores: InMemoryStores;

beforeEach(async () => {
  process.env.ADMIN_API_TOKEN = TOKEN;
  app = await buildApp({ logger: false, sessionSecret: "s".repeat(48) });
  stores = (app as unknown as { rukki: { stores: InMemoryStores } }).rukki.stores;
});

describe("M10 — admin API", () => {
  it("rejects without or with wrong token", async () => {
    const no = await app.inject({ method: "GET", url: "/api/admin/metrics" });
    expect(no.statusCode).toBe(401);
    const bad = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": "wrong" } });
    expect(bad.statusCode).toBe(401);
  });

  it("returns metrics for a seeded guild", async () => {
    await stores.guilds.upsert({ guildId: "g1", name: "Alpha", icon: null });
    const quota = new (await import("@rukki/core")).QuotaService(stores.quotaLedger);
    await quota.reserve("g1", "pn_1", "2026-08");
    await quota.consume("g1", "pn_1", "2026-08");

    const res = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": TOKEN } });
    const body = JSON.parse(res.body) as { totals: Record<string, number>; guilds: Array<{ guildId: string; consumed: number }> };
    expect(res.statusCode).toBe(200);
    expect(body.totals.guilds).toBe(1);
    expect(body.totals.partnershipsCompleted).toBe(1);
    expect(body.guilds[0]!.consumed).toBe(1);
    expect(body.consumptionTrend).toHaveLength(14);
  });

  it("admin sets a custom partnership target and metrics reflect it", async () => {
    await stores.guilds.upsert({ guildId: "g-target", name: "Target Guild", icon: null });

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-target/allowance",
      payload: { amount: 9 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, guildId: "g-target", allowance: 9, previous: 5 });

    const m = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": TOKEN } });
    const g = (JSON.parse(m.body) as { guilds: Array<{ guildId: string; allowance: number }> }).guilds
      .find((x) => x.guildId === "g-target");
    expect(g?.allowance).toBe(9);
  });

  it("rejects invalid target amounts", async () => {
    await stores.guilds.upsert({ guildId: "g-t2", name: "T2", icon: null });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-t2/allowance",
      payload: { amount: -3 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("emergency stop toggles flag and is audited", async () => {
    const on = await app.inject({
      method: "POST",
      url: "/api/admin/emergency/stop-all",
      payload: { enabled: true },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(on.json()).toEqual({ ok: true, emergencyStop: true });

    const m = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": TOKEN } });
    expect((JSON.parse(m.body) as { totals: { emergencyStop: boolean } }).totals.emergencyStop).toBe(true);

    const audit = await app.inject({ method: "GET", url: "/api/admin/audit", headers: { "x-admin-token": TOKEN } });
    const actions = (JSON.parse(audit.body).audit as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain("EMERGENCY_STOP_ALL");
  });

  it("credits and debits apply the given amount and report balance", async () => {
    await stores.guilds.upsert({ guildId: "g-cred", name: "Credit Guild", icon: null });

    const add = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-cred/credits",
      payload: { action: "credit", amount: 5 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(add.statusCode).toBe(200);
    let body = add.json() as { applied: number; balance: Record<string, number> };
    expect(body.applied).toBe(5);
    // free base allowance is 5, +5 bonus credits => 10 total capacity
    expect(body.balance.granted).toBe(10);
    expect(body.balance.remaining).toBe(10);

    const use = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-cred/credits",
      payload: { action: "debit", amount: 2 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(use.statusCode).toBe(200);
    body = use.json() as typeof body;
    expect(body.balance.debited).toBe(2);
    expect(body.balance.granted).toBe(8);
    expect(body.balance.remaining).toBe(8);

    const reject = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-cred/credits",
      payload: { action: "credit", amount: 0 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(reject.statusCode).toBe(400);
  });

  it("ledger endpoint lists human-readable entries newest first", async () => {
    await stores.guilds.upsert({ guildId: "g-led", name: "Ledger Guild", icon: null });
    await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-led/credits",
      payload: { action: "credit", amount: 3, reason: "bonus" },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });

    const res = await app.inject({
      method: "GET",
      url: "/api/admin/guilds/g-led/ledger",
      headers: { "x-admin-token": TOKEN },
    });
    const rows = res.json() as { ledger: Array<{ type: string; label: string; direction: string }> };
    expect(rows.ledger.length).toBeGreaterThanOrEqual(1);
    expect(rows.ledger[0]!.type).toBe("ADMIN_CREDIT");
    expect(rows.ledger[0]!.label).toContain("Credits added");
    expect(rows.ledger[0]!.direction).toBe("in");
  });

  it("run partnerships endpoint validates count and reports readiness problems", async () => {
    await stores.guilds.upsert({ guildId: "g-run", name: "Run Guild", icon: null });

    const bad = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-run/partnerships/run",
      payload: { count: 0 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(bad.statusCode).toBe(400);

    const missing = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-nope/partnerships/run",
      payload: { count: 2 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("runs N partnerships end to end for a ready server", async () => {
    for (const [id, name] of [["g-a", "Alpha"], ["g-b", "Beta"], ["g-c", "Gamma"]] as const) {
      await stores.guilds.upsert({ guildId: id, name, icon: null });
      await stores.configs.save({
        guildId: id,
        automationEnabled: true,
        partnershipChannelId: "ch1",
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
        serverName: name,
        description: "desc",
        category: "community",
        tags: [],
        inviteUrl: `https://discord.gg/${id}`,
        cta: "",
        language: "en",
        bannerStoragePath: null,
        allowedMentions: { roles: false, everyone: false },
        moderationStatus: "approved",
        immutable: true,
        createdBy: "tester",
        createdByUsername: null,
        lastEditedByUsername: null,
      });
    }

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/guilds/g-a/partnerships/run",
      payload: { count: 2 },
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { ok: boolean }).ok).toBe(true);

    let body: { status: string; result?: { started: number; completed: Array<{ partnerGuildName: string }>; message: string }; error?: string } = {
      status: "running",
    };
    for (let i = 0; i < 40; i++) {
      const s = await app.inject({
        method: "GET",
        url: "/api/admin/guilds/g-a/partnerships/run-status",
        headers: { "x-admin-token": TOKEN },
      });
      body = s.json() as typeof body;
      if (body.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(body.status).toBe("done");
    expect(body.result!.started).toBe(2);
    expect(body.result!.completed).toHaveLength(2);
    expect(body.result!.message).toContain("✅ 2 partnership(s) done");

    const quota = new (await import("@rukki/core")).QuotaService(stores.quotaLedger);
    const summary = await quota.summary("g-a", "2026-08", 50);
    expect(summary.consumed).toBe(2);

    const txns = await stores.partnershipTransactions.listByGuild("g-a");
    expect(txns.length).toBe(2);
    expect(txns.every((t) => t.state === "completed")).toBe(true);
  });

  it("reset endpoint wipes usage counters but keeps servers and ads", async () => {
    await stores.guilds.upsert({ guildId: "g-reset", name: "Reset Guild", icon: null });
    const quota = new (await import("@rukki/core")).QuotaService(stores.quotaLedger);
    await quota.reserve("g-reset", "pn_r1", "2026-08");
    await quota.consume("g-reset", "pn_r1", "2026-08");

    const before = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": TOKEN } });
    expect((JSON.parse(before.body) as { totals: { partnershipsCompleted: number } }).totals.partnershipsCompleted).toBeGreaterThan(0);

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/reset/partnerships",
      payload: {},
      headers: { "x-admin-token": TOKEN, "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; cleared: number };
    expect(body.ok).toBe(true);
    expect(body.cleared).toBeGreaterThanOrEqual(2);

    const after = await app.inject({ method: "GET", url: "/api/admin/metrics", headers: { "x-admin-token": TOKEN } });
    const metrics = JSON.parse(after.body) as {
      totals: { partnershipsCompleted: number; guilds: number; adsCreated: number };
      guilds: Array<{ guildId: string; consumed: number; remaining: number; allowance: number }>;
    };
    expect(metrics.totals.partnershipsCompleted).toBe(0);

    // server still exists with a fresh full allowance
    const g = metrics.guilds.find((x) => x.guildId === "g-reset");
    expect(g?.consumed).toBe(0);
    expect(g?.remaining).toBe(g?.allowance);

    // audit entry recorded
    const audit = await app.inject({ method: "GET", url: "/api/admin/audit", headers: { "x-admin-token": TOKEN } });
    const actions = (JSON.parse(audit.body).audit as Array<{ action: string }>).map((a) => a.action);
    expect(actions).toContain("RESET_PARTNERSHIP_DATA");
  });
});
