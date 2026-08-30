export type TrendLabel = "rising" | "stable" | "declining" | "volatile" | "insufficient_data";
export type HealthLabel = "healthy" | "stable" | "needs_attention" | "at_risk" | "insufficient_data";
export type DataQuality = "insufficient_data" | "limited" | "reliable";

export interface DailyMetric {
  bucket: string; // YYYY-MM-DD
  messageCount: number;
  activeUsers: number;
  uniqueParticipants: number;
  reactionCount: number;
  threadCount: number;
}

export interface TrendResult {
  trend: TrendLabel;
  confidence: number;
  changePercent: number;
  comparisonPeriod: string;
  evidence: string[];
}

export interface HealthResult {
  health: HealthLabel;
  score: number;
  factors: string[];
}

export interface BestTimeSlot {
  hour: number;
  dayOfWeek: number;
  score: number;
}

export interface TopicStat {
  topic: string;
  messageCount: number;
  participants: number;
  engagementScore: number;
  trend: string;
}

export interface EventStat {
  eventName: string;
  participants: number;
  engagementIncrease: number;
}

export interface Evidence {
  metric: string;
  change?: number;
  historicalAverage?: number;
  value?: number;
}

export interface RecommendationInput {
  title: string;
  recommendation: string;
  reason: string;
  evidence: Evidence[];
  confidence: number;
  dataPeriod: string;
  action: string;
  rationale: string;
  evidenceDateRange: { start: string; end: string };
  signals: string[];
  evidenceStrength: "weak" | "moderate" | "strong";
  limitations: string[];
}

export interface StructuredEvidence {
  activityTrend: TrendLabel;
  activityChange: number;
  dataQuality: DataQuality;
  successfulEvents: EventStat[];
  strongTopics: TopicStat[];
  bestHours: string[];
  bestDays: string[];
  health: HealthResult;
  periodDays: number;
}

export interface AnalysisOutput {
  summary: string;
  health: string;
  trend: string;
  recommendations: RecommendationInput[];
}
