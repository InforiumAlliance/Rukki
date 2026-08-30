import type { Firestore } from "firebase-admin/firestore";
import type { StoredJob } from "@rukki/jobs";
import type {
  AppStores,
  AdRepository,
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
  UserRepository,
} from "@rukki/core";
import type { JobStore } from "@rukki/jobs";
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
} from "./documents.js";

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

const nowIso = (): string => new Date().toISOString();

export class FirestoreStores implements AppStores {
  constructor(private readonly db: Firestore) {}

  private async getDoc<T>(col: string, id: string): Promise<T | null> {
    const snap = await this.db.collection(col).doc(id).get();
    return snap.exists ? (snap.data() as T) : null;
  }

  private async setDoc(col: string, id: string, data: unknown): Promise<void> {
    await this.db.collection(col).doc(id).set(data as Record<string, unknown>);
  }

  private async listWhere<T>(col: string, field: string, value: string): Promise<T[]> {
    const snap = await this.db.collection(col).where(field, "==", value).get();
    return snap.docs.map((d) => d.data() as T);
  }

  readonly users: UserRepository = {
    upsertByDiscordId: async (input) => {
      const existing = await this.listWhere<UserDoc>(C.users, "discordUserId", input.discordUserId);
      if (existing[0]) {
        const doc = { ...existing[0], email: input.email, displayName: input.displayName, lastLoginAt: nowIso(), updatedAt: nowIso() };
        await this.setDoc(C.users, doc.userId, doc);
        return doc;
      }
      const doc: UserDoc = {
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
    getByDiscordId: async (id) => (await this.listWhere<UserDoc>(C.users, "discordUserId", id))[0] ?? null,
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
    list: async () => {
      const snap = await this.db.collection(C.guilds).get();
      return snap.docs.map((d) => d.data() as DiscordGuildDoc);
    },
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
    list: async () => {
      const snap = await this.db.collection(C.schedules).get();
      return snap.docs.map((d) => d.data() as ScheduleDoc);
    },
    delete: async (guildId) => void (await this.db.collection(C.schedules).doc(guildId).delete()),
  };

  readonly quotaLedger: QuotaLedgerRepository = {
    listByGuild: async (guildId) => this.listWhere<UsageLedgerEntryDoc>(C.ledger, "guildId", guildId),
    getById: async (id) => this.getDoc<UsageLedgerEntryDoc>(C.ledger, id),
    save: async (doc) => void (await this.setDoc(C.ledger, doc.ledgerEntryId, doc)),
  };

  readonly jobs: JobStore = {
    listJobs: async () => {
      const snap = await this.db.collection(C.jobs).get();
      return snap.docs.map((d) => d.data() as StoredJob);
    },
    getJob: async (jobId) => this.getDoc(C.jobs, jobId),
    saveJob: async (job) => void (await this.setDoc(C.jobs, job.jobId, job)),
    getLease: async (jobId) => this.getDoc("jobLeases", jobId),
    saveLease: async (lease) => void (await this.setDoc("jobLeases", lease.jobId, lease)),
  };

  readonly billing: BillingRepositories = {
    events: {
      getById: async (id) => this.getDoc(C.billingEvents, id),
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
      save: async (s) => void (await this.setDoc(C.snaps, s.snapshotId, s)),
    },
    audit: {
      append: async (entry: AdminAuditLogDoc) => void (await this.setDoc(C.audit, entry.auditId, entry)),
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
    list: async () => {
      const snap = await this.db.collection(C.planDetails).get();
      return snap.docs.map((d) => d.data() as PlanDetailDoc);
    },
    save: async (doc) => void (await this.setDoc(C.planDetails, doc.planId, doc)),
  };

  readonly partnershipTransactions: PartnershipTransactionRepository = {
    save: async (doc) => void (await this.setDoc(C.pTransactions, doc.transactionId, doc)),
    getById: async (transactionId) => this.getDoc<PartnershipTransactionDoc>(C.pTransactions, transactionId),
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
    countUsers: async () => (await this.db.collection(C.users).count().get()).data().count,
    countAds: async () => (await this.db.collection(C.ads).count().get()).data().count,
    listJobs: async () => {
      const snap = await this.db.collection(C.jobs).get();
      return snap.docs.map((d) => {
        const j = d.data() as { jobId: string; status: string; scheduledFor: string };
        return { jobId: j.jobId, status: j.status, scheduledFor: j.scheduledFor };
      });
    },
    listAudit: async (limit) => {
      const snap = await this.db.collection(C.audit).orderBy("createdAt", "desc").limit(limit).get();
      return snap.docs.map((d) => d.data() as AdminAuditLogDoc);
    },
    listConsumptions: async () => {
      const list = await this.listWhere<{ type: string; createdAt: string }>(C.ledger, "type", "CONSUMPTION");
      return list.map((e) => ({ createdAt: e.createdAt }));
    },
    resetUsageLedger: async () => {
      const snap = await this.db.collection(C.ledger).get();
      const docs = snap.docs;
      let deleted = 0;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = this.db.batch();
        for (const d of docs.slice(i, i + 400)) {
          batch.delete(d.ref);
          deleted += 1;
        }
        await batch.commit();
      }
      return deleted;
    },
    getFlag: async (key) => Boolean((await this.getDoc<{ value: boolean }>(C.flags, key))?.value),
    setFlag: async (key, value) => void (await this.setDoc(C.flags, key, { key, value })),
  };

  readonly aiConfigurations = {
    get: async (guildId: string) => this.getDoc<import("./documents.js").AiConfigurationDoc>(C.aiConfigs, guildId),
    save: async (doc: import("./documents.js").AiConfigurationDoc) => void (await this.setDoc(C.aiConfigs, doc.guildId, doc)),
  } as import("@rukki/core").AiConfigurationRepository;

  readonly activityAggregates = {
    upsert: async (doc: import("./documents.js").ActivityAggregateDoc) => void (await this.setDoc(C.activity, doc.aggregateId, doc)),
    listByGuild: async (guildId: string, fromBucket?: string) => {
      const all = await this.listWhere<import("./documents.js").ActivityAggregateDoc>(C.activity, "guildId", guildId);
      const filtered = fromBucket ? all.filter((a) => a.bucket >= fromBucket) : all;
      return filtered.sort((a, b) => a.bucket.localeCompare(b.bucket));
    },
    deleteByGuild: async (guildId: string) => {
      const all = await this.listWhere<import("./documents.js").ActivityAggregateDoc>(C.activity, "guildId", guildId);
      for (const a of all) await this.db.collection(C.activity).doc(a.aggregateId).delete();
    },
  } as import("@rukki/core").ActivityAggregateRepository;

  readonly analysisRuns = {
    get: async (runId: string) => this.getDoc<import("./documents.js").AnalysisRunDoc>(C.analysisRuns, runId),
    save: async (doc: import("./documents.js").AnalysisRunDoc) => void (await this.setDoc(C.analysisRuns, doc.analysisRunId, doc)),
    listByGuild: async (guildId: string) => this.listWhere<import("./documents.js").AnalysisRunDoc>(C.analysisRuns, "guildId", guildId),
    latestByGuild: async (guildId: string) => {
      const list = await this.listWhere<import("./documents.js").AnalysisRunDoc>(C.analysisRuns, "guildId", guildId);
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
    },
  } as import("@rukki/core").AnalysisRunRepository;

  readonly recommendations = {
    save: async (doc: import("./documents.js").RecommendationDoc) => void (await this.setDoc(C.recommendations, doc.recommendationId, doc)),
    listByRun: async (runId: string) => this.listWhere<import("./documents.js").RecommendationDoc>(C.recommendations, "analysisRunId", runId),
    listByGuild: async (guildId: string) => this.listWhere<import("./documents.js").RecommendationDoc>(C.recommendations, "guildId", guildId),
  } as import("@rukki/core").RecommendationRepository;

  readonly analyzerStatus = {
    get: async (guildId: string) => this.getDoc<import("./documents.js").AnalyzerStatusDoc>(C.analyzerStatus, guildId),
    save: async (doc: import("./documents.js").AnalyzerStatusDoc) => void (await this.setDoc(C.analyzerStatus, doc.guildId, doc)),
  } as import("@rukki/core").AnalyzerStatusRepository;
}
