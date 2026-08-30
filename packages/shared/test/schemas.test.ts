import { describe, expect, it } from "vitest";
import { PLANS, isUpgrade, PLAN_IDS } from "../src/index.js";
import { guildConfigurationSchema, normalizeTimezone, scheduleSchema } from "../src/schemas.js";

describe("plans", () => {
  it("matches PRD §11 entitlement matrix", () => {
    expect(PLANS.free.monthlyAllowance).toBe(5);
    expect(PLANS.basic.monthlyAllowance).toBe(15);
    expect(PLANS.pro.monthlyAllowance).toBe(30);
    expect(PLANS.max.monthlyAllowance).toBe(50);
    expect(PLANS.free.aiEnabled).toBe(false);
    expect(PLANS.basic.aiEnabled).toBe(false);
    expect(PLANS.pro.aiEnabled).toBe(true);
    expect(PLANS.max.aiEnabled).toBe(true);
  });

  it("prices match PRD", () => {
    expect(PLANS.basic.monthlyPriceUsd).toBe(1.5);
    expect(PLANS.basic.annualPriceUsd).toBe(18);
    expect(PLANS.pro.monthlyPriceUsd).toBe(5);
    expect(PLANS.max.monthlyPriceUsd).toBe(10);
    expect(PLANS.max.annualPriceUsd).toBe(120);
  });

  it("orders plans free < basic < pro < max", () => {
    expect(isUpgrade("free", "basic")).toBe(true);
    expect(isUpgrade("basic", "pro")).toBe(true);
    expect(isUpgrade("max", "free")).toBe(false);
    expect(PLAN_IDS).toEqual(["free", "basic", "pro", "max"]);
  });
});

describe("guild configuration schema", () => {
  const valid = {
    guildId: "g1",
    automationEnabled: true,
    partnershipChannelId: "c1",
    pingMode: "none",
    allowedPingRoleId: null,
    timezone: "Asia/Kolkata",
    quietHours: { startLocal: "23:00", endLocal: "07:00" },
    dataCollectionEnabled: false,
    schemaVersion: 1,
  };

  it("accepts a valid config with IANA timezone", () => {
    expect(guildConfigurationSchema.safeParse(valid).success).toBe(true);
  });

  it("rejects fixed UTC offsets as timezone", () => {
    const bad = { ...valid, timezone: "+05:30" };
    expect(guildConfigurationSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects invalid quiet hours format", () => {
    const bad = { ...valid, quietHours: { startLocal: "24:99", endLocal: "07:00" } };
    expect(guildConfigurationSchema.safeParse(bad).success).toBe(false);
  });
});

describe("normalizeTimezone", () => {
  it("maps common abbreviations to IANA zones", () => {
    expect(normalizeTimezone("IST")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("ist")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("KOLKATA")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("GMT")).toBe("UTC");
    expect(normalizeTimezone("PST")).toBe("America/Los_Angeles");
  });

  it("accepts proper and sloppy canonical names", () => {
    expect(normalizeTimezone("Asia/Kolkata")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("asia/kolkata")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("ASIA KOLKATA")).toBe("Asia/Kolkata");
    expect(normalizeTimezone("UTC")).toBe("UTC");
  });

  it("returns null for garbage", () => {
    expect(normalizeTimezone("+05:30")).toBeNull();
    expect(normalizeTimezone("not a zone")).toBeNull();
    expect(normalizeTimezone("")).toBeNull();
  });
});

describe("schedule schema", () => {
  it("rejects empty days and bad time", () => {
    const base = {
      guildId: "g1",
      localTime: "18:30",
      timezone: "America/New_York",
      quietHours: { startLocal: "01:00", endLocal: "06:00" },
      paused: false,
      nextRunAt: null,
      schemaVersion: 1,
    };
    expect(scheduleSchema.safeParse({ ...base, days: [] }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, days: [0], localTime: "6pm" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ ...base, days: [0] }).success).toBe(true);
  });
});
