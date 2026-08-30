export const AI_ANALYZER_STATES = [
  "upgrade_required",
  "not_configured",
  "permission_missing",
  "collecting",
  "insufficient_data",
  "queued",
  "running",
  "complete",
  "stale",
  "failed",
  "subscription_lapsed",
  "bot_removed",
] as const;

export type AiAnalyzerState = (typeof AI_ANALYZER_STATES)[number];

export const EVIDENCE_STRENGTHS = ["weak", "moderate", "strong"] as const;
export type EvidenceStrength = (typeof EVIDENCE_STRENGTHS)[number];

export const DEFAULT_MINIMUM_DATA_DAYS = 14;

export interface Recommendation {
  recommendationId: string;
  analysisRunId: string;
  guildId: string;
  action: string;
  rationale: string;
  evidenceDateRange: { start: string; end: string };
  signals: string[];
  evidenceStrength: EvidenceStrength;
  limitations: string[];
  managementDecisionReminder: true;
}
