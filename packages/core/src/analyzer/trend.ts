import type { DailyMetric, TrendResult } from "./types.js";
import { comparePeriods } from "./analytics.js";

export function detectTrend(daily: DailyMetric[], periodDays = 28): TrendResult {
  if (daily.length < 7) {
    return { trend: "insufficient_data", confidence: 0, changePercent: 0, comparisonPeriod: `previous_${periodDays}days`, evidence: ["Not enough historical data yet. Continue using Rukki to unlock deeper insights."] };
  }
  const sorted = [...daily].sort((a, b) => a.bucket.localeCompare(b.bucket));
  const current = sorted.slice(-periodDays);
  const previous = sorted.slice(-periodDays * 2, -periodDays);
  if (previous.length < 7) {
    return { trend: "insufficient_data", confidence: 0.4, changePercent: 0, comparisonPeriod: `previous_${periodDays}days`, evidence: ["Limited comparison window"] };
  }
  const { changePercent } = comparePeriods(current, previous);
  const curVar = variance(current.map((m) => m.messageCount));
  const prevVar = variance(previous.map((m) => m.messageCount));
  const isVolatile = curVar > 0.5 * Math.abs(current.reduce((s, m) => s + m.messageCount, 0) / current.length) || prevVar > 0.5 * Math.abs(previous.reduce((s, m) => s + m.messageCount, 0) / previous.length);

  let trend: TrendResult["trend"] = "stable";
  let confidence = 0.6;
  const evidence: string[] = [];
  if (Math.abs(changePercent) < 5 && !isVolatile) {
    trend = "stable";
    confidence = 0.7;
    evidence.push("Daily message volume stable");
  } else if (changePercent <= -10) {
    trend = "declining";
    confidence = Math.min(0.95, 0.6 + Math.abs(changePercent) / 100);
    evidence.push("Daily message volume decreased");
    const uniqCur = current.reduce((s, m) => s + m.uniqueParticipants, 0) / current.length;
    const uniqPrev = previous.reduce((s, m) => s + m.uniqueParticipants, 0) / previous.length;
    if (uniqCur < uniqPrev) evidence.push("Fewer unique participants were active");
  } else if (changePercent >= 10) {
    trend = "rising";
    confidence = Math.min(0.95, 0.6 + changePercent / 100);
    evidence.push("Daily message volume increased");
  } else if (isVolatile) {
    trend = "volatile";
    confidence = 0.65;
    evidence.push("Activity shows high variance");
  }
  return { trend, confidence: Math.round(confidence * 100) / 100, changePercent: Math.round(changePercent * 10) / 10, comparisonPeriod: `previous_${periodDays}days`, evidence };
}

function variance(vals: number[]): number {
  if (!vals.length) return 0;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  return vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
}
