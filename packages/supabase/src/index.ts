import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  AdRepository,
  AppStores,
  BillingRepositories,
  ConfigRepository,
  DeliveryAttemptsRepository,
  EntitlementSnapshotRecord,
  GuildManagerRepository,
  GuildRepository,
  InstallationRepository,
  MemberRepository,
  PartnershipTransactionRepository,
  PartnershipsRepository,
  PlanRepository,
  QuotaLedgerRepository,
  RulesRepository,
  ScheduleRepository,
  StatsRepository,
  StoredBillingEvent,
  UserRepository,
} from "@rukki/core";
import type {
  AdminAuditLogDoc,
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
  SubscriptionDoc,
  UsageLedgerEntryDoc,
  UserDoc,
} from "@rukki/firestore";
import type { JobLease, JobStore, StoredJob } from "@rukki/jobs";

const C = {
  users: "users",
  guilds: "discordGuilds",
  members: "guildMembers",
  installs: "botInstallations",
  configs: "guildConfigurations",
  ads: "adVersions",
  rules: "matchingRules",
  schedules: "schedules",
  ledger: "usageLedger",
  jobs: "jobQueue",
  leases: "jobLeases",
  subs: "subscriptions",
  snaps: "entitlementSnapshots",
  billingEvents: "billingEvents",
  audit: "adminAuditLogs",
  flags: "featureFlags",
  partnerships: "partnerships",
  attempts: "deliveryAttempts",
  planDetails: "planDetails",
  pTransactions: "partnershipTransactions",
  managers: "guildManagers",
  aiConfigs: "aiConfigurations",
  activity: "activityAggregates",
  analysisRuns: "analysisRuns",
  recommendations: "recommendations",
  analyzerStatus: "analyzerStatus",
};

export const SUPABASE_TABLES = Object.values(C);

function throwIfError(error: { message: string; code?: string; details?: string } | null, op: string): void {
  if (error) throw new Error(`[supabase] ${op} failed (${error.code ?? "error"}): ${error.message}`);
}

export function createSupabaseClient(url: string, secretKey: string): SupabaseClient {
  if (!url || !secretKey) {
    throw new Error("[supabase] SUPABASE_URL and SUPABASE_SECRET_KEY are required.");
  }
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Document store mirroring the Firestore layout: one Postgres table per
 * collection, each row `id text primary key` + `data jsonb` holding the
 * exact document shapes from @rukki/firestore documents.ts.
 */
export class SupabaseStores implements AppStores {
  constructor(private readonly client: SupabaseClient) {}

  private async getDoc<T>(col: string, id: string): Promise<T | null> {
    const { data, error } = await this.client
      .from(col)
      .select("data")
      .eq("id", id)
      .maybeSingle<{ data: T }>();
    throwIfError(error, `${col}.get(${id})`);
    return data?.data ?? null;
  }

  private async setDoc(col: string, id: string, doc: unknown): Promise<void> {
    const { error } = await this.client.from(col).upsert({ id, data: doc }, { onConflict: "id" });
    throwIfError(error, `${col}.set(${id})`);
  }

  private async listWhere<T>(col: string, field: string, value: string): Promise<T[]> {
    const { data, error } = await this.client
      .from(col)
      .select("data")
      .eq(`data->>${field}`, value);
    throwIfError(error, `${col}.where(${field}=${value})`);
    return (data ?? []).map((r) => (r as { data: T }).data);
  }

  private async listAll<T>(col: string): Promise<T[]> {
    const { data, error } = await this.client.from(col).select("data");
    throwIfError(error, `${col}.all()`);
    return (data ?? []).map((r) => (r as { data: T }).data);
  }

  private async countAll(col: string): Promise<number> {
    const { count, error } = await this.client
      .from(col)
      .select("id", { count: "exact", head: true });
    throwIfError(error, `${col}.count()`);
    return count ?? 0;
  }

  readonly users: UserRepository = {
    upsertByDiscordId: async (input) => {
      const existing = await this.listWhere<UserDoc>(C.users, "discordUserId", input.discordUserId);
      const doc: UserDoc = existing[0]
        ? { ...existing[0], email: input.email, displayName: input.displayName, lastLoginAt: nowIso(), updatedAt: nowIso() }
        : {
            schemaVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            userId: `usr_${input.discordUserId}`,
            discordUserId: input.discordUserId,
            email: input.email,
            displayName: input.displayName,
            status: "active",
            lastLoginAt: nowIso(),
          };
      await this.setDoc(C.users, doc.userId, doc);
      return doc;
    },
    getByDiscordId: async (id) =>
      (await this.listWhere<UserDoc>(C.users, "discordUserId", id))[0] ?? null,
  };

  readonly guilds: GuildRepository = {
    upsert: async (input) => {
      const existing = await this.getDoc<DiscordGuildDoc>(C.guilds, input.guildId);
      const doc: DiscordGuildDoc = existing
        ? { ...existing, name: input.name, icon: input.icon, updatedAt: nowIso() }
        : {
            schemaVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            guildId: input.guildId,
            name: input.name,
            icon: input.icon,
            ownerDiscordUserId: input.ownerDiscordUserId ?? "",
            status: "active",
          };
      await this.setDoc(C.guilds, input.guildId, doc);
      return doc;
    },
    get: async (guildId) => this.getDoc<DiscordGuildDoc>(C.guilds, guildId),
    list: async () => this.listAll<DiscordGuildDoc>(C.guilds),
  };

  readonly members: MemberRepository = {
    upsertRole: async ({ guildId, user, role }) => {
      const id = `${guildId}:${user.userId}`;
      const existing = await this.getDoc<GuildMemberDoc>(C.members, id);
      const doc: GuildMemberDoc = existing
        ? { ...existing, role, updatedAt: nowIso() }
        : {
            schemaVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            guildId,
            userId: user.userId,
            discordUserId: user.discordUserId,
            role,
            status: "active",
          };
      await this.setDoc(C.members, id, doc);
      return doc;
    },
    getRole: async (guildId, userId) => {
      const doc = await this.getDoc<GuildMemberDoc>(C.members, `${guildId}:${userId}`);
      return doc?.role ?? null;
    },
  };

  readonly installations: InstallationRepository = {
    set: async (guildId, patch) => {
      const existing = await this.getDoc<BotInstallationDoc>(C.installs, guildId);
      const doc = {
        ...(existing ?? { schemaVersion: 1, createdAt: nowIso(), installedAt: nowIso() }),
        ...patch,
        guildId,
        updatedAt: nowIso(),
      } as BotInstallationDoc;
      await this.setDoc(C.installs, guildId, doc);
      return doc;
    },
    get: async (guildId) => this.getDoc<BotInstallationDoc>(C.installs, guildId),
  };

  readonly configs: ConfigRepository = {
    get: async (guildId) => this.getDoc<GuildConfigurationDoc>(C.configs, guildId),
    save: async (doc) => void (await this.setDoc(C.configs, doc.guildId, doc)),
  };

  readonly ads: AdRepository = {
    listVersions: async (guildId) => {
      const list = await this.listWhere<AdVersionDoc>(C.ads, "guildId", guildId);
      return list.sort((a, b) => a.version - b.version);
    },
    getVersion: async (adVersionId) => this.getDoc<AdVersionDoc>(C.ads, adVersionId),
    saveVersion: async (doc) => void (await this.setDoc(C.ads, doc.adVersionId, doc)),
  };

  readonly rules: RulesRepository = {
    get: async (guildId) => this.getDoc<MatchingRulesDoc>(C.rules, guildId),
    save: async (doc) => void (await this.setDoc(C.rules, doc.guildId, doc)),
  };

  readonly schedules: ScheduleRepository = {
    get: async (guildId) => this.getDoc<ScheduleDoc>(C.schedules, guildId),
    save: async (doc) => void (await this.setDoc(C.schedules, doc.guildId, doc)),
    list: async () => this.listAll<ScheduleDoc>(C.schedules),
    delete: async (guildId) => {
      const { error } = await this.client.from(C.schedules).delete().eq("id", guildId);
      throwIfError(error, `${C.schedules}.delete(${guildId})`);
    },
  };

  readonly quotaLedger: QuotaLedgerRepository = {
    listByGuild: async (guildId) => this.listWhere<UsageLedgerEntryDoc>(C.ledger, "guildId", guildId),
    listAll: async () => this.listAll<UsageLedgerEntryDoc>(C.ledger),
    getById: async (id) => this.getDoc<UsageLedgerEntryDoc>(C.ledger, id),
    save: async (doc) => void (await this.setDoc(C.ledger, doc.ledgerEntryId, doc)),
  };

  /** Same tables the bot worker uses via SupabaseJobStore. */
  get jobs(): JobStore {
    return new SupabaseJobStore(this.client);
  }

  readonly billing: BillingRepositories = {
    events: {
      getById: async (id) => this.getDoc<StoredBillingEvent>(C.billingEvents, id),
      save: async (e) => void (await this.setDoc(C.billingEvents, e.providerEventKey, e)),
    },
    subscriptions: {
      getForGuild: async (guildId) => this.getDoc<SubscriptionDoc>(C.subs, guildId),
      save: async (s) => void (await this.setDoc(C.subs, s.guildId, s)),
    },
    entitlements: {
      listForGuild: async (guildId) => {
        const list = await this.listWhere<EntitlementSnapshotRecord>(C.snaps, "guildId", guildId);
        return list.sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
      },
      listAll: async () => {
        const list = await this.listAll<EntitlementSnapshotRecord>(C.snaps);
        return list.sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
      },
      save: async (s) => void (await this.setDoc(C.snaps, s.snapshotId, s)),
    },
    audit: {
      append: async (entry) => void (await this.setDoc(C.audit, entry.auditId, entry)),
    },
  };

  readonly partnerships: PartnershipsRepository = {
    get: async (partnershipId) => this.getDoc<PartnershipDoc>(C.partnerships, partnershipId),
    save: async (doc) => void (await this.setDoc(C.partnerships, doc.partnershipId, doc)),
    listByGuild: async (guildId) =>
      (
        await Promise.all([
          this.listWhere<PartnershipDoc>(C.partnerships, "guildAId", guildId),
          this.listWhere<PartnershipDoc>(C.partnerships, "guildBId", guildId),
        ])
      )
        .flat()
        .filter((p, i, all) => all.findIndex((x) => x.partnershipId === p.partnershipId) === i),
  };

  readonly deliveryAttempts: DeliveryAttemptsRepository = {
    getById: async (attemptId) => this.getDoc<DeliveryAttemptDoc>(C.attempts, attemptId),
    save: async (doc) => void (await this.setDoc(C.attempts, doc.deliveryAttemptId, doc)),
    listByPartnership: async (partnershipId) =>
      this.listWhere<DeliveryAttemptDoc>(C.attempts, "partnershipId", partnershipId),
  };

  readonly planDetails: PlanRepository = {
    get: async (planId) => this.getDoc<PlanDetailDoc>(C.planDetails, planId),
    list: async () => this.listAll<PlanDetailDoc>(C.planDetails),
    save: async (doc) => void (await this.setDoc(C.planDetails, doc.planId, doc)),
  };

  readonly partnershipTransactions: PartnershipTransactionRepository = {
    save: async (doc) => void (await this.setDoc(C.pTransactions, doc.transactionId, doc)),
    getById: async (transactionId) =>
      this.getDoc<PartnershipTransactionDoc>(C.pTransactions, transactionId),
    listByGuild: async (guildId) =>
      (
        await Promise.all([
          this.listWhere<PartnershipTransactionDoc>(C.pTransactions, "guildAId", guildId),
          this.listWhere<PartnershipTransactionDoc>(C.pTransactions, "guildBId", guildId),
        ])
      )
        .flat()
        .filter((t, i, all) => all.findIndex((x) => x.transactionId === t.transactionId) === i)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    listByPartnership: async (partnershipId) =>
      this.listWhere<PartnershipTransactionDoc>(C.pTransactions, "partnershipId", partnershipId),
  };

  readonly guildManagers: GuildManagerRepository = {
    upsert: async ({ guildId, discordUserId, username, displayName, role }) => {
      const id = `${guildId}:${discordUserId}`;
      const existing = await this.getDoc<GuildManagerDoc>(C.managers, id);
      const doc: GuildManagerDoc = existing
        ? {
            ...existing,
            username,
            displayName: displayName ?? existing.displayName,
            role,
            status: "active",
            lastActionAt: nowIso(),
            updatedAt: nowIso(),
          }
        : {
            schemaVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            guildId,
            discordUserId,
            username,
            displayName: displayName ?? null,
            role,
            status: "active",
            lastActionAt: nowIso(),
          };
      await this.setDoc(C.managers, id, doc);
      return doc;
    },
    revoke: async (guildId, discordUserId) => {
      const id = `${guildId}:${discordUserId}`;
      const existing = await this.getDoc<GuildManagerDoc>(C.managers, id);
      if (!existing) return;
      await this.setDoc(C.managers, id, { ...existing, status: "revoked", updatedAt: nowIso() });
    },
    listForGuild: async (guildId) => this.listWhere<GuildManagerDoc>(C.managers, "guildId", guildId),
  };

  readonly stats: StatsRepository = {
    countUsers: async () => this.countAll(C.users),
    countAds: async () => this.countAll(C.ads),
    listJobs: async () => {
      const jobs = await this.listAll<{ jobId: string; status: string; scheduledFor: string }>(C.jobs);
      return jobs.map((j) => ({ jobId: j.jobId, status: j.status, scheduledFor: j.scheduledFor }));
    },
    listAudit: async (limit) => {
      const { data, error } = await this.client
        .from(C.audit)
        .select("data")
        .order("data->>createdAt", { ascending: false })
        .limit(limit);
      throwIfError(error, `${C.audit}.listAudit()`);
      return (data ?? []).map((r) => (r as { data: AdminAuditLogDoc }).data);
    },
    listConsumptions: async () => {
      const entries = await this.listWhere<{ createdAt: string }>(C.ledger, "type", "CONSUMPTION");
      return entries.map((e) => ({ createdAt: e.createdAt }));
    },
    resetUsageLedger: async () => {
      const { data, error } = await this.client.from(C.ledger).select("id");
      throwIfError(error, `${C.ledger}.ids()`);
      const ids = (data ?? []).map((r) => (r as { id: string }).id);
      if (ids.length === 0) return 0;
      const del = await this.client.from(C.ledger).delete().in("id", ids);
      throwIfError(del.error, `${C.ledger}.reset()`);
      return ids.length;
    },
    getFlag: async (key) => Boolean((await this.getDoc<{ value: boolean }>(C.flags, key))?.value),
    setFlag: async (key, value) => void (await this.setDoc(C.flags, key, { key, value })),
  };

  readonly aiConfigurations = {
    get: async (guildId: string) => this.getDoc<import("@rukki/firestore").AiConfigurationDoc>(C.aiConfigs, guildId),
    save: async (doc: import("@rukki/firestore").AiConfigurationDoc) => void (await this.setDoc(C.aiConfigs, doc.guildId, doc)),
  } as import("@rukki/core").AiConfigurationRepository;

  readonly activityAggregates = {
    upsert: async (doc: import("@rukki/firestore").ActivityAggregateDoc) => void (await this.setDoc(C.activity, doc.aggregateId, doc)),
    listByGuild: async (guildId: string, fromBucket?: string) => {
      const all = await this.listWhere<import("@rukki/firestore").ActivityAggregateDoc>(C.activity, "guildId", guildId);
      const filtered = fromBucket ? all.filter((a) => a.bucket >= fromBucket) : all;
      return filtered.sort((a, b) => a.bucket.localeCompare(b.bucket));
    },
    deleteByGuild: async (guildId: string) => {
      const all = await this.listWhere<import("@rukki/firestore").ActivityAggregateDoc>(C.activity, "guildId", guildId);
      for (const a of all) {
        const { error } = await this.client.from(C.activity).delete().eq("id", a.aggregateId);
        throwIfError(error, `${C.activity}.delete(${a.aggregateId})`);
      }
    },
  } as import("@rukki/core").ActivityAggregateRepository;

  readonly analysisRuns = {
    get: async (runId: string) => this.getDoc<import("@rukki/firestore").AnalysisRunDoc>(C.analysisRuns, runId),
    save: async (doc: import("@rukki/firestore").AnalysisRunDoc) => void (await this.setDoc(C.analysisRuns, doc.analysisRunId, doc)),
    listByGuild: async (guildId: string) => this.listWhere<import("@rukki/firestore").AnalysisRunDoc>(C.analysisRuns, "guildId", guildId),
    latestByGuild: async (guildId: string) => {
      const list = await this.listWhere<import("@rukki/firestore").AnalysisRunDoc>(C.analysisRuns, "guildId", guildId);
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
    },
  } as import("@rukki/core").AnalysisRunRepository;

  readonly recommendations = {
    save: async (doc: import("@rukki/firestore").RecommendationDoc) => void (await this.setDoc(C.recommendations, doc.recommendationId, doc)),
    listByRun: async (runId: string) => this.listWhere<import("@rukki/firestore").RecommendationDoc>(C.recommendations, "analysisRunId", runId),
    listByGuild: async (guildId: string) => this.listWhere<import("@rukki/firestore").RecommendationDoc>(C.recommendations, "guildId", guildId),
  } as import("@rukki/core").RecommendationRepository;

  readonly analyzerStatus = {
    get: async (guildId: string) => this.getDoc<import("@rukki/firestore").AnalyzerStatusDoc>(C.analyzerStatus, guildId),
    save: async (doc: import("@rukki/firestore").AnalyzerStatusDoc) => void (await this.setDoc(C.analyzerStatus, doc.guildId, doc)),
  } as import("@rukki/core").AnalyzerStatusRepository;
}

const nowIso = (): string => new Date().toISOString();

export class SupabaseJobStore implements JobStore {
  constructor(private readonly client: SupabaseClient) {}

  async listJobs(): Promise<StoredJob[]> {
    const { data, error } = await this.client.from("jobQueue").select("data");
    throwIfError(error, "jobQueue.list()");
    return (data ?? []).map((r) => (r as { data: StoredJob }).data);
  }

  async getJob(jobId: string): Promise<StoredJob | null> {
    const { data, error } = await this.client
      .from("jobQueue")
      .select("data")
      .eq("id", jobId)
      .maybeSingle<{ data: StoredJob }>();
    throwIfError(error, `jobQueue.get(${jobId})`);
    return data?.data ?? null;
  }

  async saveJob(job: StoredJob): Promise<void> {
    const { error } = await this.client
      .from("jobQueue")
      .upsert({ id: job.jobId, data: job }, { onConflict: "id" });
    throwIfError(error, `jobQueue.save(${job.jobId})`);
  }

  async getLease(jobId: string): Promise<JobLease | null> {
    const { data, error } = await this.client
      .from("jobLeases")
      .select("data")
      .eq("id", jobId)
      .maybeSingle<{ data: JobLease }>();
    throwIfError(error, `jobLeases.get(${jobId})`);
    return data?.data ?? null;
  }

  async saveLease(lease: JobLease): Promise<void> {
    const { error } = await this.client
      .from("jobLeases")
      .upsert({ id: lease.jobId, data: lease }, { onConflict: "id" });
    throwIfError(error, `jobLeases.save(${lease.jobId})`);
  }
}

/** Cheap connectivity probe used at startup instead of a Firestore read. */
export async function probeSupabase(client: SupabaseClient): Promise<void> {
  const { error } = await client.from("discordGuilds").select("id").limit(1);
  throwIfError(error, "probe(discordGuilds)");
}
