import type { DailyMetric, TopicStat, EventStat, TrendResult, HealthResult } from "./types.js";

export interface Recommendation {
  title: string;
  recommendation: string;
  reason: string;
  evidence: { metric: string; change?: number; historicalAverage?: number; value?: number }[];
  confidence: number;
  dataPeriod: string;
  action: string;
  rationale: string;
  evidenceDateRange: { start: string; end: string };
  signals: string[];
  evidenceStrength: "weak" | "moderate" | "strong";
  limitations: string[];
}

export function generateRecommendations(input: {
  daily: DailyMetric[];
  topics: TopicStat[];
  events: EventStat[];
  trend: TrendResult;
  health: HealthResult;
  bestHours: string[];
  periodDays: number;
  dateRange: { start: string; end: string };
}): Recommendation[] {
  const recs: Recommendation[] = [];
  const { trend, health, topics, events, bestHours, periodDays, dateRange } = input;

  // 1. Run community event when declining and historical events performed well
  if (trend.trend === "declining" && events.some((e) => e.engagementIncrease > 20)) {
    const best = [...events].sort((a, b) => b.engagementIncrease - a.engagementIncrease)[0]!;
    recs.push({
      title: "Run a community event",
      recommendation: `Consider scheduling an interactive community event similar to "${best.eventName}".`,
      reason: "Recent discussion activity has declined while previous interactive events generated higher participation.",
      evidence: [{ metric: "message_activity", change: trend.changePercent }, { metric: "event_participation", historicalAverage: best.participants }],
      confidence: Math.min(0.92, trend.confidence + 0.1),
      dataPeriod: `last_${periodDays}days`,
      action: "Run a community event",
      rationale: "Historical server activity indicates stronger participation during events.",
      evidenceDateRange: dateRange,
      signals: ["activity_trend:declining", `event:${best.eventName}`],
      evidenceStrength: best.engagementIncrease > 40 ? "strong" : "moderate",
      limitations: ["Event success depends on timing and promotion"],
    });
  }

  // 2. Restart successful topics when strong topics exist and activity declining/stable
  const strongTopics = topics.filter((t) => t.engagementScore >= 70).sort((a, b) => b.engagementScore - a.engagementScore).slice(0, 2);
  if (strongTopics.length && (trend.trend === "declining" || trend.trend === "stable")) {
    for (const t of strongTopics) {
      recs.push({
        title: "Restart successful discussions",
        recommendation: `Revisit "${t.topic}" — it historically generated ${t.participants} participants and high engagement.`,
        reason: `"${t.topic}" generated stronger engagement than other topics in the analyzed period.`,
        evidence: [{ metric: "topic_engagement", value: t.engagementScore }, { metric: "topic_participants", value: t.participants }],
        confidence: 0.78,
        dataPeriod: `last_${periodDays}days`,
        action: "Restart successful topics",
        rationale: "Re-engaging proven topics can restore participation.",
        evidenceDateRange: dateRange,
        signals: [`topic:${t.topic}`, `engagement:${t.engagementScore}`],
        evidenceStrength: t.engagementScore > 80 ? "strong" : "moderate",
        limitations: ["Topic performance varies with context"],
      });
    }
  }

  // 3. Improve timing when bestHours exist
  if (bestHours.length) {
    recs.push({
      title: "Improve timing",
      recommendation: `Schedule announcements and events around ${bestHours.join(", ")} — historical activity peaks there.`,
      reason: "Clear activity peaks exist during specific hours.",
      evidence: [{ metric: "best_hours", value: bestHours.length }],
      confidence: 0.72,
      dataPeriod: `last_${periodDays}days`,
      action: "Improve timing",
      rationale: "Historical server activity indicates stronger participation during evening hours.",
      evidenceDateRange: dateRange,
      signals: bestHours.map((h) => `hour:${h}`),
      evidenceStrength: "moderate",
      limitations: ["Timezone differences affect peak interpretation"],
    });
  }

  // 4. Increase conversation when declining and no strong events
  if (trend.trend === "declining" && health.score < 60) {
    recs.push({
      title: "Increase conversation",
      recommendation: "Encourage open discussion threads and Q&A to lift message volume.",
      reason: "Message volume and participation have declined.",
      evidence: [{ metric: "message_activity", change: trend.changePercent }],
      confidence: 0.7,
      dataPeriod: `last_${periodDays}days`,
      action: "Increase conversation",
      rationale: "Boosting conversation frequency correlates with retention.",
      evidenceDateRange: dateRange,
      signals: ["activity:declining", `health:${health.health}`],
      evidenceStrength: "moderate",
      limitations: ["Requires moderator facilitation"],
    });
  }

  // 5. Repeat successful event formats
  const byType = new Map<string, EventStat[]>();
  for (const e of events) {
    const k = e.eventName.split(" ")[0] ?? e.eventName;
    const arr = byType.get(k) ?? [];
    arr.push(e);
    byType.set(k, arr);
  }
  for (const [k, list] of byType) {
    if (list.length >= 2 && list.every((e) => e.engagementIncrease > 15)) {
      const avg = list.reduce((s, e) => s + e.engagementIncrease, 0) / list.length;
      recs.push({
        title: "Repeat successful event formats",
        recommendation: `"${k}" events consistently outperformed others (avg +${Math.round(avg)}%). Repeat this format.`,
        reason: "Certain event categories consistently generated stronger participation.",
        evidence: [{ metric: "event_category_avg", value: Math.round(avg) }],
        confidence: 0.8,
        dataPeriod: `last_${periodDays}days`,
        action: "Repeat successful event formats",
        rationale: "Repeating proven formats reduces risk.",
        evidenceDateRange: dateRange,
        signals: list.map((e) => `event:${e.eventName}`),
        evidenceStrength: "strong",
        limitations: ["Past success does not guarantee future success"],
      });
      break;
    }
  }

  // 6. Member participation opportunities when concentration high
  const avgParticipants = input.daily.length ? input.daily.reduce((s, m) => s + m.uniqueParticipants, 0) / input.daily.length : 0;
  if (avgParticipants > 0 && avgParticipants < 4 && health.health !== "healthy") {
    recs.push({
      title: "Member participation opportunities",
      recommendation: "Create low-barrier activities (polls, introductions) to broaden participation.",
      reason: "Participation is concentrated among very few users.",
      evidence: [{ metric: "unique_participants", value: Math.round(avgParticipants) }],
      confidence: 0.65,
      dataPeriod: `last_${periodDays}days`,
      action: "Member participation opportunities",
      rationale: "Broadening participation improves retention.",
      evidenceDateRange: dateRange,
      signals: ["concentration:high"],
      evidenceStrength: "weak",
      limitations: ["Small sample size"],
    });
  }

  // Ensure every recommendation is explainable and has evidence
  return recs.slice(0, 5).map((r) => ({ ...r, managementDecisionReminder: true as const }));
}
