import { describe, expect, it } from "vitest";
import {
  findMatch,
  MATCH_WEIGHTS,
  mulberry32,
  rankCandidates,
  selectWithBoundedRandomness,
  scoreCandidate,
  hardCompatible,
  type ServerMatchingProfile,
} from "../src/matching/index.js";

function profile(over: Partial<ServerMatchingProfile> = {}): ServerMatchingProfile {
  return {
    guildId: "cand",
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
    tags: ["fps", "chill"],
    languages: ["english", "hindi"],
    nsfwPolicy: "exclude",
    region: "IN",
    memberCount: 1000,
    activityLevel: "medium",
    timezoneOffsetMinutes: 330,
    scheduleDays: [5, 6],
    scheduleMinutes: 1140,
    quietStartMinute: 1380,
    quietEndMinute: 420,
    ownerDiscordUserId: "owner-cand",
    networkGuildIds: [],
    cooldownUntil: null,
    trustScore: 0.8,
    recentMatchCount: 0,
    exposureCount: 0,
    unselectedStreak: 0,
    ...over,
  };
}

const seeker = profile({ guildId: "seeker", ownerDiscordUserId: "owner-seeker" });

describe("M5 — hard filters (§12.3)", () => {
  const cases: Array<[string, Partial<ServerMatchingProfile>, string]> = [
    ["not opted in", { optedIn: false }, "not_opted_in"],
    ["suspended server", { suspended: true }, "suspended"],
    ["blocked server", { blocked: true }, "blocked"],
    ["no bot install", { hasBotInstall: false }, "no_bot_install"],
    ["invalid channel", { channelValid: false }, "channel_invalid"],
    ["invalid permissions", { permissionsValid: false }, "permissions_invalid"],
    ["quota exhausted", { quotaAvailable: false }, "quota_unavailable"],
    ["ad not ready", { adReady: false }, "ad_not_ready"],
    ["moderation pending", { moderationApproved: false }, "moderation_not_approved"],
    [
      "cooldown active",
      { cooldownUntil: new Date(Date.now() + 86_400_000).toISOString() },
      "cooldown_active",
    ],
  ];

  for (const [name, patch, reason] of cases) {
    it(`rejects ${name}`, () => {
      expect(hardCompatible(seeker, profile(patch))).toEqual({
        pass: false,
        reason,
      });
    });
  }

  it("rejects same-owner network conflict (founder decision #15 default)", () => {
    const r = hardCompatible(seeker, profile({ ownerDiscordUserId: "owner-seeker" }));
    expect(r.reason).toBe("owner_network_conflict");
  });

  it("rejects zero schedule overlap", () => {
    const r = hardCompatible(seeker, profile({ scheduleDays: [1] }));
    expect(r.reason).toBe("schedule_no_overlap");
  });

  it("passes an identical healthy candidate", () => {
    expect(hardCompatible(seeker, profile()).pass).toBe(true);
  });
});

describe("M5 — weighted scoring (§12.6)", () => {
  it("perfect twin scores near 100", () => {
    const s = scoreCandidate(seeker, profile({ guildId: "twin" }));
    expect(s.score).toBeGreaterThanOrEqual(95);
  });

  it("disjoint profiles fall below the default threshold of 55", () => {
    const s = scoreCandidate(
      seeker,
      profile({
        categories: ["music"],
        tags: ["rock"],
        languages: ["spanish"],
        activityLevel: "low",
        memberCount: 500_000,
        timezoneOffsetMinutes: -420,
        scheduleDays: [2],
      }),
    );
    expect(s.score).toBeLessThan(55);
  });

  it("weights sum to exactly 100 (§12.3)", () => {
    const total = Object.values(MATCH_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(total).toBe(100);
  });

  it("fairness boost lifts a starving candidate above an equal rival", () => {
    const fresh = profile({ guildId: "fresh" });
    const starving = profile({ guildId: "starving", unselectedStreak: 10 });
    const sFresh = scoreCandidate(seeker, fresh).components["fairness"]!;
    const sStarving = scoreCandidate(seeker, starving).components["fairness"]!;
    expect(sStarving).toBeGreaterThan(sFresh);
  });
});

describe("M5 — findMatch orchestration + explainability (§12.5)", () => {
  it("matches a compatible partner and produces human-readable reasons without confidential data", () => {
    const result = findMatch(seeker, [
      profile({ guildId: "good" }),
      profile({ guildId: "bad", optedIn: false }),
    ]);
    expect(result.status).toBe("matched");
    expect(result.partner?.guildId).toBe("good");
    expect(result.score).toBeGreaterThanOrEqual(55);
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.reasons.join(" ")).toMatch(/Shared|support|overlap/i);
    expect(JSON.stringify(result)).not.toContain("trustScore");
  });

  it("returns empty_pool when every candidate fails hard filters", () => {
    const r = findMatch(seeker, [profile({ quotaAvailable: false })]);
    expect(r.noMatchReason).toBe("empty_pool");
  });

  it("respects blocked list from rules", () => {
    const r = findMatch(seeker, [profile()], { blockedGuildIds: ["cand"] });
    expect(r.status).toBe("no_match");
  });
});

describe("M5 — fairness distribution (§36.4): no systematic starvation", () => {
  it("every equally-scored candidate gets selected across many runs", () => {
    const candidates = [0, 1, 2, 3].map((i) => profile({ guildId: `equal-${i}` }));
    const wins = new Map<string, number>();
    const rng = mulberry32(42);

    for (let run = 0; run < 400; run++) {
      const result = findMatch(seeker, candidates.map((c) => ({ ...c })), { rng });
      if (result.partner) wins.set(result.partner.guildId, (wins.get(result.partner.guildId) ?? 0) + 1);
    }
    expect(wins.size).toBe(4);
    for (const count of wins.values()) {
      expect(count).toBeGreaterThan(40);
      expect(count).toBeLessThan(360);
    }
  });

  it("bounded randomness only picks from the top band", () => {
    const ranked = rankCandidates([
      { profile: profile({ guildId: "low" }), score: 30, components: {} },
      { profile: profile({ guildId: "mid" }), score: 70, components: {} },
      { profile: profile({ guildId: "top" }), score: 90, components: {} },
    ]);
    for (let i = 0; i < 50; i++) {
      const picked = selectWithBoundedRandomness(ranked, mulberry32(i * 7 + 1), 5);
      expect(picked.profile.guildId).toBe("top");
    }
    const spread = selectWithBoundedRandomness(ranked, mulberry32(3), 25);
    expect(["top", "mid"]).toContain(spread.profile.guildId);
  });
});
