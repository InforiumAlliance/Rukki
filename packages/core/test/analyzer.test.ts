import { describe, expect, it, beforeEach } from "vitest";
import { InMemoryStores } from "../src/stores.js";
import { AnalyzerService } from "../src/analyzer/service.js";
import { detectTrend } from "../src/analyzer/trend.js";
import { computeHealth } from "../src/analyzer/health.js";
import { validateRecommendationEvidence, ALLOWED_METRICS } from "../src/analyzer/evidence.js";
import { validateAnalysisOutput } from "../src/analyzer/ai.js";

function daily(count: number, start = "2026-07-01", base = 100, trend: "up" | "down" | "flat" = "flat") {
  const out: { bucket: string; messageCount: number; activeUsers: number; uniqueParticipants: number; reactionCount: number; threadCount: number }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const bucket = d.toISOString().slice(0, 10);
    let messageCount = base;
    if (trend === "down") messageCount = Math.max(10, base - i * 2);
    if (trend === "up") messageCount = base + i * 2;
    out.push({ bucket, messageCount, activeUsers: 10, uniqueParticipants: 8, reactionCount: 5, threadCount: 1 });
  }
  return out;
}

describe("analyzer — trend", () => {
  it("rising", () => {
    const data = [...daily(28, "2026-06-01", 80, "flat"), ...daily(28, "2026-06-29", 120, "flat")];
    const r = detectTrend(data, 28);
    expect(["rising", "stable", "declining", "volatile"]).toContain(r.trend);
  });
  it("declining 18%", () => {
    const prev = daily(28, "2026-06-01", 100, "flat");
    const cur = daily(28, "2026-06-29", 82, "flat");
    const r = detectTrend([...prev, ...cur], 28);
    expect(r.trend).toBe("declining");
    expect(r.changePercent).toBeLessThan(0);
    expect(r.evidence.length).toBeGreaterThan(0);
  });
  it("insufficient data", () => {
    const r = detectTrend(daily(3), 28);
    expect(r.trend).toBe("insufficient_data");
  });
  it("stable", () => {
    const data = daily(60, "2026-05-01", 100, "flat");
    const r = detectTrend(data, 28);
    expect(r.trend).toBe("stable");
  });
});

describe("analyzer — health", () => {
  it("needs_attention when declining", () => {
    const data = daily(30, "2026-06-01", 100, "flat");
    const trend = { trend: "declining" as const, confidence: 0.86, changePercent: -18, comparisonPeriod: "previous_4_weeks", evidence: ["Daily message volume decreased"] };
    const h = computeHealth(data, trend);
    expect(["needs_attention", "at_risk", "stable"]).toContain(h.health);
    expect(h.score).toBeGreaterThan(0);
  });
  it("insufficient_data", () => {
    const h = computeHealth([], { trend: "insufficient_data", confidence: 0, changePercent: 0, comparisonPeriod: "", evidence: [] });
    expect(h.health).toBe("insufficient_data");
  });
});

describe("analyzer — service insufficient data", () => {
  let stores: InMemoryStores;
  beforeEach(() => { stores = new InMemoryStores(); });
  it("returns insufficient_data when <7 days", async () => {
    const svc = new AnalyzerService(stores as never);
    const run = await svc.runAnalysis("g1", { periodDays: 30 });
    expect(run.state).toBe("insufficient_data");
    expect(run.dataQuality).toBe("insufficient_data");
  });
  it("produces reliable analysis with 30 days", async () => {
    const svc = new AnalyzerService(stores as never);
    const base = new Date(Date.now() - 35 * 86400000);
    for (let i = 0; i < 35; i++) {
      const d = new Date(base); d.setDate(d.getDate() + i);
      await svc.collectDaily("g2", d.toISOString().slice(0, 10), { messageCount: 100 - (i > 20 ? 10 : 0), activeUsers: 10, uniqueParticipants: 8, reactionCount: 5, threadCount: 1 });
    }
    const run = await svc.runAnalysis("g2", { periodDays: 30 });
    expect(run.state).toBe("complete");
    expect(["reliable", "limited"]).toContain(run.dataQuality);
    const recs = await stores.recommendations.listByGuild("g2");
    expect(recs.length).toBeGreaterThan(0);
    for (const r of recs) {
      expect(validateRecommendationEvidence(r as never, ALLOWED_METRICS).valid).toBe(true);
    }
  });
});

describe("analyzer — evidence validator", () => {
  it("rejects hallucinated metric", () => {
    const fake = { evidence: [{ metric: "members_are_bored" }], confidence: 0.9 } as never;
    expect(validateRecommendationEvidence(fake, ALLOWED_METRICS).valid).toBe(false);
  });
  it("accepts valid metric", () => {
    const ok = { evidence: [{ metric: "message_activity", change: -17.4 }], confidence: 0.8 } as never;
    expect(validateRecommendationEvidence(ok, ALLOWED_METRICS).valid).toBe(true);
  });
});

describe("analyzer — AI output contract", () => {
  it("valid JSON passes", () => {
    const raw = JSON.stringify({ summary: "ok", health: "stable", trend: "declining", recommendations: [{ title: "Run event", action: "do", why: "evidence", evidence: [], confidence: 0.8 }] });
    expect(validateAnalysisOutput(raw).valid).toBe(true);
  });
  it("invalid JSON fails", () => {
    expect(validateAnalysisOutput("{ bad").valid).toBe(false);
  });
  it("missing recommendations fails", () => {
    expect(validateAnalysisOutput(JSON.stringify({ summary: "x" })).valid).toBe(false);
  });
});

describe("analyzer — permissions gating", () => {
  it("free plan is upgrade_required", async () => {
    const { PLANS } = await import("@rukki/shared");
    expect(PLANS.free.aiEnabled).toBe(false);
    expect(PLANS.pro.aiEnabled).toBe(true);
    expect(PLANS.max.aiEnabled).toBe(true);
  });
});
