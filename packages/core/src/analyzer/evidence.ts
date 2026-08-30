import type { Recommendation } from "./recommendations.js";

export function validateRecommendationEvidence(rec: Recommendation, allowedMetrics: Set<string>): { valid: boolean; reason?: string } {
  if (!rec.evidence || rec.evidence.length === 0) return { valid: false, reason: "Missing evidence" };
  for (const ev of rec.evidence) {
    if (!allowedMetrics.has(ev.metric)) return { valid: false, reason: `Unsupported metric ${ev.metric}` };
    if (ev.change !== undefined && (ev.change < -100 || ev.change > 1000)) return { valid: false, reason: `Implausible change ${ev.change}` };
  }
  if (rec.confidence < 0 || rec.confidence > 1) return { valid: false, reason: "Confidence out of range" };
  return { valid: true };
}

export const ALLOWED_METRICS = new Set([
  "message_activity",
  "event_participation",
  "topic_engagement",
  "topic_participants",
  "best_hours",
  "unique_participants",
  "event_category_avg",
]);
