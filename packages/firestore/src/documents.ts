import type {
  AdVersion,
  AiAnalyzerState,
  BillingInterval,
  DeliveryStatus,
  GuildConfiguration,
  LedgerEntryType,
  MatchingRules,
  ModerationStatus,
  PartnershipState,
  PingMode,
  PlanId,
  Schedule,
} from "@rukki/shared";

export const COLLECTIONS = [
  "users",
  "discordGuilds",
  "guildMembers",
  "botInstallations",
  "guildConfigurations",
  "partnershipAds",
  "adVersions",
  "matchingRules",
  "schedules",
  "partnerCandidates",
  "partnerships",
  "deliveryAttempts",
  "usageLedger",
  "usageAggregates",
  "plans",
  "planDetails",
  "subscriptions",
  "partnershipTransactions",
  "entitlementSnapshots",
  "guildManagers",
  "billingEvents",
  "aiConfigurations",
  "activityAggregates",
  "analysisRuns",
  "recommendations",
  "notifications",
  "moderationCases",
  "adminUsers",
  "adminAuditLogs",
  "featureFlags",
  "jobQueue",
  "jobLeases",
  "nodeHeartbeats",
] as const;

export type CollectionName = (typeof COLLECTIONS)[number];

export interface BaseDoc {
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
}

export interface UserDoc extends BaseDoc {
  userId: string;
  discordUserId: string;
  email: string | null;
  displayName: string | null;
  status: "active" | "suspended" | "deleted";
  lastLoginAt: string | null;
}

export interface DiscordGuildDoc extends BaseDoc {
  guildId: string;
  name: string;
  icon: string | null;
  ownerDiscordUserId: string;
  status: "active" | "suspended" | "blocked" | "left";
}

export interface GuildMemberDoc extends BaseDoc {
  guildId: string;
  userId: string;
  discordUserId: string;
  role: "owner" | "manager";
  status: "active" | "revoked";
}

export interface BotInstallationDoc extends BaseDoc {
  guildId: string;
  applicationId: string;
  installedAt: string;
  installationStatus: "installed" | "missing" | "pending";
  permissionSnapshot: Record<string, boolean>;
  lastValidatedAt: string | null;
  lastSeenAt: string | null;
}

export interface PartnershipDoc extends BaseDoc {
  partnershipId: string;
  guildAId: string;
  guildBId: string;
  matchScore: number;
  matchReasons: string[];
  state: PartnershipState;
  scheduledFor: string | null;
  reservedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  idempotencyKey: string;
}

export interface DeliveryAttemptDoc extends BaseDoc {
  deliveryAttemptId: string;
  partnershipId: string;
  guildId: string;
  channelId: string;
  adVersionId: string;
  attemptNumber: number;
  status: DeliveryStatus;
  discordMessageId: string | null;
  errorCode: string | null;
  retryAfter: string | null;
  nodeId: string | null;
}

export interface UsageLedgerEntryDoc extends BaseDoc {
  ledgerEntryId: string;
  guildId: string;
  partnershipId: string | null;
  type: LedgerEntryType;
  status: "pending" | "applied" | "voided";
  quantity: number;
  cycleId: string;
  idempotencyKey: string;
  reason: string | null;
  createdBy: string | null;
}

export interface PlanDetailDoc extends BaseDoc {
  planId: PlanId;
  displayName: string;
  description: string | null;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  monthlyAllowance: number;
  aiEnabled: boolean;
  prioritySupport: false | "standard" | "priority";
  allowedPingModes: PingMode[];
  active: boolean;
}

export interface PartnershipTransactionDoc extends BaseDoc {
  transactionId: string;
  partnershipId: string;
  guildAId: string;
  guildBId: string;
  planAId: PlanId | null;
  planBId: PlanId | null;
  matchScore: number;
  matchReasons: string[];
  state: PartnershipState;
  initiatedAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  recordedBy: "system" | "admin";
  note: string | null;
}

export interface GuildManagerDoc extends BaseDoc {
  guildId: string;
  discordUserId: string;
  username: string;
  displayName: string | null;
  role: "owner" | "manager";
  status: "active" | "revoked";
  lastActionAt: string | null;
}

export interface SubscriptionDoc extends BaseDoc {
  subscriptionId: string;
  guildId: string;
  razorpayCustomerId: string | null;
  razorpaySubscriptionId: string | null;
  razorpayPlanId: string | null;
  planId: PlanId;
  billingInterval: BillingInterval;
  status:
    | "none"
    | "created"
    | "active"
    | "past_due"
    | "cancelled"
    | "expired"
    | "halted";
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: string | null;
}

export interface AdminAuditLogDoc {
  auditId: string;
  actorAdminId: string;
  action: string;
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  reason: string;
  requestId: string;
  ipHashOrRedactedContext: string;
  createdAt: string;
}

export type GuildConfigurationDoc = GuildConfiguration & BaseDoc;
export type AdVersionDoc = AdVersion & BaseDoc;
export type MatchingRulesDoc = MatchingRules & BaseDoc;
export type ScheduleDoc = Schedule & BaseDoc;

export interface AiConfigurationDoc extends BaseDoc {
  guildId: string;
  enabled: boolean;
  allowedChannelIds: string[];
  excludedChannelIds: string[];
  retentionPolicy: string;
  analysisSchedule: "daily" | "off";
  minimumDataThresholdDays: number;
}

export interface AnalyzerStatusDoc extends BaseDoc {
  guildId: string;
  state: AiAnalyzerState;
  moderationStatusNote: ModerationStatus | null;
}

export interface ActivityAggregateDoc extends BaseDoc {
  aggregateId: string;
  guildId: string;
  bucket: string; // YYYY-MM-DD or YYYY-MM-DDTHH
  granularity: "daily" | "hourly";
  messageCount: number;
  activeUsers: number;
  uniqueParticipants: number;
  reactionCount: number;
  threadCount: number;
  voiceMinutes: number;
  eventCount: number;
  newMembers: number;
}

export interface AnalysisRunDoc extends BaseDoc {
  analysisRunId: string;
  guildId: string;
  state: AiAnalyzerState;
  periodDays: number;
  requestedBy: string | null;
  startedAt: string | null;
  completedAt: string | null;
  activityTrend: {
    trend: "rising" | "stable" | "declining" | "volatile" | "insufficient_data";
    confidence: number;
    changePercent: number;
    comparisonPeriod: string;
    evidence: string[];
  } | null;
  health: {
    health: "healthy" | "stable" | "needs_attention" | "at_risk" | "insufficient_data";
    score: number;
    factors: string[];
  } | null;
  bestTimes: { hour: number; dayOfWeek: number; score: number }[];
  topicStats: { topic: string; messageCount: number; participants: number; engagementScore: number; trend: string }[];
  eventStats: { eventName: string; participants: number; engagementIncrease: number }[];
  dataQuality: "insufficient_data" | "limited" | "reliable";
  error: string | null;
}

export interface RecommendationDoc extends BaseDoc {
  recommendationId: string;
  analysisRunId: string;
  guildId: string;
  title: string;
  recommendation: string;
  reason: string;
  evidence: unknown[];
  confidence: number;
  dataPeriod: string;
  action: string;
  rationale: string;
  evidenceDateRange: { start: string; end: string };
  signals: string[];
  evidenceStrength: "weak" | "moderate" | "strong";
  limitations: string[];
  managementDecisionReminder: true;
}
