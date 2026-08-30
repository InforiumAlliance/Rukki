import type { DailyMetric, HealthResult } from "./types.js";
import type { TrendResult } from "./types.js";

export function computeHealth(daily: DailyMetric[], trend: TrendResult): HealthResult {
  if (trend.trend === "insufficient_data") return { health: "insufficient_data", score: 0, factors: ["Not enough historical data"] };
  const avgMessages = daily.length ? daily.reduce((s, m) => s + m.messageCount, 0) / daily.length : 0;
  const avgParticipants = daily.length ? daily.reduce((s, m) => s + m.uniqueParticipants, 0) / daily.length : 0;
  const recent = daily.slice(-7);
  const recentAvg = recent.length ? recent.reduce((s, m) => s + m.messageCount, 0) / recent.length : 0;

  let score = 70;
  const factors: string[] = [];

  if (trend.trend === "declining") {
    score -= 20;
    factors.push("declining_message_volume");
  } else if (trend.trend === "rising") {
    score += 10;
  } else if (trend.trend === "volatile") {
    score -= 10;
    factors.push("volatile_activity");
  }

  if (recentAvg < avgMessages * 0.7) {
    score -= 10;
    factors.push("lower_unique_participants");
  }
  if (avgParticipants < 5) {
    score -= 15;
    factors.push("low_participation_base");
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  let health: HealthResult["health"] = "stable";
  if (score >= 75) health = "healthy";
  else if (score >= 55) health = "stable";
  else if (score >= 35) health = "needs_attention";
  else health = "at_risk";
  if (!factors.length) factors.push("stable_activity");
  return { health, score, factors };
}
