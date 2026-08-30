import type {
  AdVersionDoc,
  BotInstallationDoc,
  DeliveryAttemptDoc,
  DiscordGuildDoc,
  GuildConfigurationDoc,
  GuildManagerDoc,
  GuildMemberDoc,
  MatchingRulesDoc,
  PartnershipDoc,
  PartnershipTransactionDoc,
  PlanDetailDoc,
  ScheduleDoc,
  UserDoc,
} from "@rukki/firestore";

export interface UserRepository {
  upsertByDiscordId(input: { discordUserId: string; email: string | null; displayName: string | null }): Promise<UserDoc>;
  getByDiscordId(discordUserId: string): Promise<UserDoc | null>;
}

export interface GuildRepository {
  upsert(input: { guildId: string; name: string; icon: string | null; ownerDiscordUserId?: string }): Promise<DiscordGuildDoc>;
  get(guildId: string): Promise<DiscordGuildDoc | null>;
  list(): Promise<DiscordGuildDoc[]>;
}

export interface MemberRepository {
  upsertRole(input: { guildId: string; user: UserDoc; role: "owner" | "manager" }): Promise<GuildMemberDoc>;
  getRole(guildId: string, userId: string): Promise<"owner" | "manager" | null>;
}

export interface InstallationRepository {
  set(guildId: string, patch: Partial<BotInstallationDoc>): Promise<BotInstallationDoc>;
  get(guildId: string): Promise<BotInstallationDoc | null>;
}

export interface ConfigRepository {
  get(guildId: string): Promise<GuildConfigurationDoc | null>;
  save(doc: GuildConfigurationDoc): Promise<void>;
}

export interface AdRepository {
  listVersions(guildId: string): Promise<AdVersionDoc[]>;
  getVersion(adVersionId: string): Promise<AdVersionDoc | null>;
  saveVersion(doc: AdVersionDoc): Promise<void>;
}

export interface RulesRepository {
  get(guildId: string): Promise<MatchingRulesDoc | null>;
  save(doc: MatchingRulesDoc): Promise<void>;
}

export interface ScheduleRepository {
  get(guildId: string): Promise<ScheduleDoc | null>;
  save(doc: ScheduleDoc): Promise<void>;
  list(): Promise<ScheduleDoc[]>;
  delete(guildId: string): Promise<void>;
}

export interface PartnershipsRepository {
  get(partnershipId: string): Promise<PartnershipDoc | null>;
  save(doc: PartnershipDoc): Promise<void>;
  listByGuild(guildId: string): Promise<PartnershipDoc[]>;
}

export interface DeliveryAttemptsRepository {
  getById(attemptId: string): Promise<DeliveryAttemptDoc | null>;
  save(doc: DeliveryAttemptDoc): Promise<void>;
  listByPartnership(partnershipId: string): Promise<DeliveryAttemptDoc[]>;
}

export interface PlanRepository {
  get(planId: string): Promise<PlanDetailDoc | null>;
  list(): Promise<PlanDetailDoc[]>;
  save(doc: PlanDetailDoc): Promise<void>;
}

export interface PartnershipTransactionRepository {
  save(doc: PartnershipTransactionDoc): Promise<void>;
  getById(transactionId: string): Promise<PartnershipTransactionDoc | null>;
  listByGuild(guildId: string): Promise<PartnershipTransactionDoc[]>;
  listByPartnership(partnershipId: string): Promise<PartnershipTransactionDoc[]>;
}

export interface GuildManagerRepository {
  upsert(input: {
    guildId: string;
    discordUserId: string;
    username: string;
    displayName?: string | null;
    role: "owner" | "manager";
  }): Promise<GuildManagerDoc>;
  revoke(guildId: string, discordUserId: string): Promise<void>;
  listForGuild(guildId: string): Promise<GuildManagerDoc[]>;
}

export interface StatsRepository {
  countUsers(): Promise<number>;
  countAds(): Promise<number>;
  listJobs(): Promise<Array<{ jobId: string; status: string; scheduledFor: string }>>;
  listAudit(limit: number): Promise<
    Array<{
      auditId: string;
      actorAdminId: string;
      action: string;
      targetType: string;
      targetId: string;
      createdAt: string;
    }>
  >;
  listConsumptions(): Promise<Array<{ createdAt: string }>>;
  resetUsageLedger(): Promise<number>;
  getFlag(key: string): Promise<boolean>;
  setFlag(key: string, value: boolean): Promise<void>;
}

export interface AiConfigurationRepository {
  get(guildId: string): Promise<import("@rukki/firestore").AiConfigurationDoc | null>;
  save(doc: import("@rukki/firestore").AiConfigurationDoc): Promise<void>;
}

export interface ActivityAggregateRepository {
  upsert(doc: import("@rukki/firestore").ActivityAggregateDoc): Promise<void>;
  listByGuild(guildId: string, fromBucket?: string): Promise<import("@rukki/firestore").ActivityAggregateDoc[]>;
  deleteByGuild(guildId: string): Promise<void>;
}

export interface AnalysisRunRepository {
  get(runId: string): Promise<import("@rukki/firestore").AnalysisRunDoc | null>;
  save(doc: import("@rukki/firestore").AnalysisRunDoc): Promise<void>;
  listByGuild(guildId: string): Promise<import("@rukki/firestore").AnalysisRunDoc[]>;
  latestByGuild(guildId: string): Promise<import("@rukki/firestore").AnalysisRunDoc | null>;
}

export interface RecommendationRepository {
  save(doc: import("@rukki/firestore").RecommendationDoc): Promise<void>;
  listByRun(runId: string): Promise<import("@rukki/firestore").RecommendationDoc[]>;
  listByGuild(guildId: string): Promise<import("@rukki/firestore").RecommendationDoc[]>;
}

export interface AnalyzerStatusRepository {
  get(guildId: string): Promise<import("@rukki/firestore").AnalyzerStatusDoc | null>;
  save(doc: import("@rukki/firestore").AnalyzerStatusDoc): Promise<void>;
}
