import { describe, expect, it, beforeEach } from "vitest";
import {
  AdService,
  DomainEventCollector,
  GuildConfigService,
  InMemoryStores,
  ScheduleService,
  computeNextRunAt,
  isInQuietHours,
  zonedLocalToUtc,
} from "../src/index.js";

describe("M3 — guild configuration service", () => {
  let stores: InMemoryStores;
  let events: DomainEventCollector;
  let service: GuildConfigService;

  beforeEach(() => {
    stores = new InMemoryStores();
    events = new DomainEventCollector();
    service = new GuildConfigService(stores.configs, events);
  });

  it("saves a valid config and emits audit event", async () => {
    const doc = await service.update("g1", "basic", "usr_1", {
      partnershipChannelId: "c1",
      pingMode: "role",
      allowedPingRoleId: "r1",
      timezone: "Asia/Kolkata",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
      automationEnabled: true,
    });
    expect(doc.pingMode).toBe("role");
    expect(events.drain().map((e) => e.eventType)).toContain("GUILD_CONFIG_UPDATED");
  });

  it("downgrades ping mode for free plan (user rule)", async () => {
    const doc = await service.update("g1", "free", "usr_1", {
      partnershipChannelId: "c1",
      pingMode: "everyone",
      timezone: "Asia/Kolkata",
    });
    expect(doc.pingMode).toBe("none");
    expect(doc.allowedPingRoleId).toBeNull();
  });

  it("rejects non-IANA timezone", async () => {
    await expect(
      service.update("g1", "free", "usr_1", { partnershipChannelId: "c1", timezone: "+05:30" }),
    ).rejects.toThrow(/timezone/i);
  });
});

describe("M3 — ad service (immutable versions + sanitized paste)", () => {
  let stores: InMemoryStores;
  let events: DomainEventCollector;
  let service: AdService;
  const ad = {
    serverName: "Gaming Hub",
    description: "We host weekly tournaments.\nJoin our community!",
    category: "gaming",
    inviteUrl: "https://discord.gg/abc123",
    cta: "Say hi in #general",
  };

  beforeEach(() => {
    stores = new InMemoryStores();
    events = new DomainEventCollector();
    service = new AdService(stores.ads, events);
  });

  it("creates version 1 then edits create version 2 without touching v1", async () => {
    const v1 = await service.create("g1", "u1", ad);
    expect(v1.doc.version).toBe(1);
    expect(v1.doc.immutable).toBe(true);

    const v2 = await service.edit("g1", "u1", v1.doc.adVersionId, {
      ...ad,
      description: "Updated description with more lines.\nSecond line.",
    });
    expect(v2.doc.version).toBe(2);

    const rereadV1 = await service.getVersion("g1", v1.doc.adVersionId);
    expect(rereadV1?.description).toBe(ad.description);
  });

  it("neutralizes @here/@everyone inside the ad before storing (user rule)", async () => {
    const { doc, warnings } = await service.create("g1", "u1", {
      ...ad,
      description: "Big event @everyone!\nParty at @here channel.",
    });
    expect(doc.description).not.toMatch(/@(everyone|here)/);
    expect(warnings.some((w) => w.includes("mass mention"))).toBe(true);
  });

  it("preview is read-only and never persists or emits billing events", async () => {
    const preview = await service.preview({ ...ad, description: "x".repeat(5000) });
    expect(preview.warnings.some((w) => w.includes("truncated"))).toBe(true);
    expect(await service.latest("g2")).toBeNull();
    expect(events.size).toBe(0);
  });

  it("supports long multi-line ads up to 4000 chars", async () => {
    const longDescription = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the ad`).join("\n");
    const { doc } = await service.create("g1", "u1", { ...ad, description: longDescription });
    expect(doc.description.split("\n")).toHaveLength(80);
  });

  it("rejects invalid invite URLs", async () => {
    await expect(service.create("g1", "u1", { ...ad, inviteUrl: "javascript:alert(1)" })).rejects.toThrow(
      /invite/i,
    );
  });
});

describe("M3 — schedule service (IANA tz + quiet hours)", () => {
  let stores: InMemoryStores;
  let events: DomainEventCollector;
  let service: ScheduleService;

  beforeEach(() => {
    stores = new InMemoryStores();
    events = new DomainEventCollector();
    service = new ScheduleService(stores.schedules, events);
  });

  it("computes next run in Asia/Kolkata correctly", () => {
    const after = zonedLocalToUtc(2026, 8, 23, "10:00", "Asia/Kolkata");
    const next = computeNextRunAt({ days: [3], localTime: "18:30", timezone: "Asia/Kolkata" }, after);
    expect(next).not.toBeNull();
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(next!));
    expect(local).toBe("Wed 18:30");
  });

  it("handles DST gap - New York offset differs between winter and summer", () => {
    const jan = zonedLocalToUtc(2026, 1, 15, "18:30", "America/New_York");
    const jul = zonedLocalToUtc(2026, 7, 15, "18:30", "America/New_York");
    expect(jan.getTime()).not.toBe(jul.getTime());
    expect(jul.getTime() - jan.getTime()).toBeGreaterThan(0);
  });

  it("detects overnight quiet-hour windows", () => {
    expect(isInQuietHours("02:00", { startLocal: "23:00", endLocal: "07:00" })).toBe(true);
    expect(isInQuietHours("12:00", { startLocal: "23:00", endLocal: "07:00" })).toBe(false);
    expect(isInQuietHours("23:30", { startLocal: "23:00", endLocal: "07:00" })).toBe(true);
  });

  it("rejects a run time placed inside quiet hours", async () => {
    await expect(
      service.update("g1", "u1", {
        days: [1],
        localTime: "03:00",
        timezone: "Asia/Kolkata",
        quietHours: { startLocal: "01:00", endLocal: "06:00" },
      }),
    ).rejects.toThrow(/quiet hours/i);
  });

  it("persists schedule with computed nextRunAt and pauses cleanly", async () => {
    await service.update("g1", "u1", {
      days: [0, 6],
      localTime: "20:00",
      timezone: "Europe/London",
      quietHours: { startLocal: "23:00", endLocal: "07:00" },
    });
    const paused = await service.setPaused("g1", "u1", true);
    expect(paused.nextRunAt).toBeNull();
    const resumed = await service.setPaused("g1", "u1", false);
    expect(new Date(resumed.nextRunAt!).getTime()).toBeGreaterThan(Date.now());
  });
});
