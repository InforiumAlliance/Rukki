import { describe, expect, it, beforeEach } from "vitest";
import { InMemoryStores, runPartnershipsNow, type AdPoster } from "../src/index.js";
import type { PostOutcome } from "@rukki/discord-adapter";

let stores: InMemoryStores;

const GUILDS = [
  ["g-a", "Alpha", "ch-a"],
  ["g-b", "Beta", "ch-b"],
  ["g-c", "Gamma", "ch-c"],
] as const;

beforeEach(async () => {
  stores = new InMemoryStores();
  for (const [id, name, channel] of GUILDS) {
    await stores.guilds.upsert({ guildId: id, name, icon: null });
    await stores.configs.save({
      guildId: id,
      automationEnabled: true,
      partnershipChannelId: channel,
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
      description: `ad of ${name}`,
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
});

describe("adminRun — real two-way delivery", () => {
  it("posts your ad into the partner channel AND their ad into yours", async () => {
    const posted: Array<{ channelId: string; content: string }> = [];
    const poster: AdPoster = async (_guildId, channelId, content) => {
      posted.push({ channelId, content });
      return { ok: true, messageId: `msg_${posted.length}`, errorCode: null, retryable: false };
    };

    const result = await runPartnershipsNow(stores, "g-a", 2, { poster });

    expect(result.started).toBe(2);
    expect(result.completed).toHaveLength(2);
    // Alpha's ad must land in BOTH partner channels…
    const alphaDestinations = posted
      .filter((p) => p.content.includes("Alpha"))
      .map((p) => p.channelId);
    expect(alphaDestinations.sort()).toEqual(["ch-b", "ch-c"]);
    // …and both partner ads must land in Alpha's channel
    const inAlphaChannel = posted.filter((p) => p.channelId === "ch-a").map((p) => p.content);
    expect(inAlphaChannel.some((c) => c.includes("Beta"))).toBe(true);
    expect(inAlphaChannel.some((c) => c.includes("Gamma"))).toBe(true);
    // plain text ads carry an invite link
    expect(posted.every((p) => p.content.includes("Join: https://discord.gg/"))).toBe(true);

    const attemptLists = await Promise.all(
      result.completed.map((c) => stores.deliveryAttempts.listByPartnership(c.partnershipId)),
    );
    for (const attempts of attemptLists) {
      expect(attempts).toHaveLength(2);
      expect(attempts.every((a) => a.status === "success")).toBe(true);
      expect(attempts.every((a) => a.discordMessageId != null)).toBe(true);
    }

    const txns = await stores.partnershipTransactions.listByGuild("g-a");
    expect(txns).toHaveLength(2);
    expect(txns.every((t) => t.state === "completed")).toBe(true);
  });

  it("charges only the ordering server - partners keep full credits", async () => {
    const poster: AdPoster = async () => ({ ok: true, messageId: `msg_${Math.random()}`, errorCode: null, retryable: false });

    const { QuotaService } = await import("../src/quota.js");
    const quota = new QuotaService(stores.quotaLedger);

    const result = await runPartnershipsNow(stores, "g-a", 2, { poster });
    expect(result.completed).toHaveLength(2);

    const cycle = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;
    for (const partner of ["g-b", "g-c"]) {
      const s = await quota.summary(partner, cycle, 50);
      expect(s.consumed).toBe(0);
      expect(s.reserved).toBe(0);
      expect(s.released).toBe(0);
      expect(s.remaining).toBe(50);
    }

    const seeker = await quota.summary("g-a", cycle, 50);
    expect(seeker.consumed).toBe(2);
    expect(seeker.remaining).toBe(48);
  });

  it("never exceeds the requested count and never repeats a partner (count > candidates)", async () => {
    // Regression: ordering 20 with plentiful credits must NOT drain all
    // credits, and the same server must never be partnered twice.
    const poster: AdPoster = async () => ({ ok: true, messageId: `msg_${Math.random()}`, errorCode: null, retryable: false });
    const { QuotaService } = await import("../src/quota.js");
    const quota = new QuotaService(stores.quotaLedger);
    const cycle = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;

    const result = await runPartnershipsNow(stores, "g-a", 20, { poster });

    // Only 2 unique candidates exist (g-b, g-c) — must stop there.
    expect(result.requested).toBe(20);
    expect(result.completed.length).toBeLessThanOrEqual(2);
    const ids = result.completed.map((c) => c.partnerGuildId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.stoppedReason).toBe("no_candidates");

    const summary = await quota.summary("g-a", cycle, 50);
    expect(summary.consumed).toBe(result.completed.length);
    // Credits must NOT be drained: 50 - completed, not 0.
    expect(summary.remaining).toBe(50 - result.completed.length);
  });

  it("caps partnerships at remaining credits (never drains more than requested)", async () => {
    // Free plan: 5 allowance, no entitlement snapshots seeded.
    const poster: AdPoster = async () => ({ ok: true, messageId: `msg_${Math.random()}`, errorCode: null, retryable: false });
    const { QuotaService } = await import("../src/quota.js");
    const quota = new QuotaService(stores.quotaLedger);
    const cycle = `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`;

    const result = await runPartnershipsNow(stores, "g-a", 20, { poster });

    expect(result.requested).toBe(20);
    // min(remaining=5, unique candidates=2) binds here.
    expect(result.completed.length).toBeLessThanOrEqual(5);
    const ids = result.completed.map((c) => c.partnerGuildId);
    expect(new Set(ids).size).toBe(ids.length);

    const summary = await quota.summary("g-a", cycle, 5);
    expect(summary.consumed).toBe(result.completed.length);
    expect(summary.consumed).toBeLessThanOrEqual(5);
  });

  it("does not consume credits when delivery fails on one side, but still attempts the other", async () => {
    let call = 0;
    const poster: AdPoster = async (_guildId, channelId): Promise<PostOutcome> => {
      call += 1;
      if (channelId !== "ch-a") {
        // any post INTO a partner channel fails permanently
        return { ok: false, messageId: null, errorCode: "HTTP_403", retryable: false };
      }
      return { ok: true, messageId: `msg_${call}`, errorCode: null, retryable: false };
    };

    const { QuotaService } = await import("../src/quota.js");
    const quota = new QuotaService(stores.quotaLedger);

    const result = await runPartnershipsNow(stores, "g-a", 1, { poster });

    expect(result.started).toBe(0);
    expect(result.failed).toHaveLength(1);
    expect(result.completed).toHaveLength(0);
    // the reverse direction was still attempted and succeeded
    expect(result.failed[0]!.reason).toContain("your ad → their channel failed");

    const summaryA = await quota.summary("g-a", "2026-08", 50);
    expect(summaryA.consumed).toBe(0);

    const txns = await stores.partnershipTransactions.listByGuild("g-a");
    expect(txns.length).toBeGreaterThanOrEqual(1);
    expect(txns.every((t) => t.state === "compensated")).toBe(true);
  });
});
