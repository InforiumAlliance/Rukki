import type {
  ActivityAggregateRepository,
  AdRepository,
  AiConfigurationRepository,
  AnalysisRunRepository,
  AnalyzerStatusRepository,
  ConfigRepository,
  DeliveryAttemptsRepository,
  GuildManagerRepository,
  GuildRepository,
  InstallationRepository,
  MemberRepository,
  PartnershipTransactionRepository,
  PartnershipsRepository,
  PlanRepository,
  RecommendationRepository,
  RulesRepository,
  ScheduleRepository,
  UserRepository,
} from "./repos.js";
import type { QuotaLedgerRepository } from "./quota.js";
import type { BillingRepositories } from "./billing.js";
import type { StatsRepository } from "./repos.js";
import { PLANS } from "@rukki/shared";
import type { PlanDetailDoc } from "@rukki/firestore";

export interface AppStores {
  users: UserRepository;
  guilds: GuildRepository;
  members: MemberRepository;
  installations: InstallationRepository;
  configs: ConfigRepository;
  ads: AdRepository;
  rules: RulesRepository;
  schedules: ScheduleRepository;
  quotaLedger: QuotaLedgerRepository;
  billing: BillingRepositories;
  partnerships: PartnershipsRepository;
  deliveryAttempts: DeliveryAttemptsRepository;
  planDetails: PlanRepository;
  partnershipTransactions: PartnershipTransactionRepository;
  guildManagers: GuildManagerRepository;
  stats: StatsRepository;
  aiConfigurations: AiConfigurationRepository;
  activityAggregates: ActivityAggregateRepository;
  analysisRuns: AnalysisRunRepository;
  recommendations: RecommendationRepository;
  analyzerStatus: AnalyzerStatusRepository;
}

type AnyDoc = Record<string, unknown>;

class Collection<T extends object> {
  private items = new Map<string, T>();

  get(key: string): T | null {
    return this.items.get(key) ?? null;
  }

  set(key: string, value: T): void {
    this.items.set(key, value);
  }

  delete(key: string): void {
    this.items.delete(key);
  }

  values(): T[] {
    return [...this.items.values()];
  }

  filter(pred: (v: T) => boolean): T[] {
    return this.values().filter(pred);
  }

  clear(): void {
    this.items.clear();
  }
}

const nowIso = (): string => new Date().toISOString();
const base = () => ({ schemaVersion: 1 as const, createdAt: nowIso(), updatedAt: nowIso() });

export class InMemoryStores implements AppStores {
  readonly usersCol = new Collection<AnyDoc>();
  readonly guildsCol = new Collection<AnyDoc>();
  readonly membersCol = new Collection<AnyDoc>();
  readonly installsCol = new Collection<AnyDoc>();
  readonly configsCol = new Collection<AnyDoc>();
  readonly adsCol = new Collection<AnyDoc>();
  readonly rulesCol = new Collection<AnyDoc>();
  readonly schedulesCol = new Collection<AnyDoc>();

  readonly users: UserRepository = {
    upsertByDiscordId: async (input) => {
      const existing = this.usersCol.values().find((u) => u["discordUserId"] === input.discordUserId);
      if (existing) {
        existing["email"] = input.email;
        existing["displayName"] = input.displayName;
        existing["lastLoginAt"] = nowIso();
        existing["updatedAt"] = nowIso();
        return existing as never;
      }
      const doc = {
        ...base(),
        userId: `usr_${input.discordUserId}`,
        discordUserId: input.discordUserId,
        email: input.email,
        displayName: input.displayName,
        status: "active",
        lastLoginAt: nowIso(),
      };
      this.usersCol.set(doc.userId as string, doc);
      return doc as never;
    },
    getByDiscordId: async (id) =>
      (this.usersCol.values().find((u) => u["discordUserId"] === id) as never) ?? null,
  };

  readonly guilds: GuildRepository = {
    upsert: async (input) => {
      const existing = this.guildsCol.get(input.guildId);
      if (existing) {
        existing["name"] = input.name;
        existing["icon"] = input.icon;
        existing["updatedAt"] = nowIso();
        return existing as never;
      }
      const doc = {
        ...base(),
        guildId: input.guildId,
        name: input.name,
        icon: input.icon,
        ownerDiscordUserId: input.ownerDiscordUserId ?? "",
        status: "active",
      };
      this.guildsCol.set(input.guildId, doc);
      return doc as never;
    },
    get: async (guildId) => (this.guildsCol.get(guildId) as never) ?? null,
    list: async () => this.guildsCol.values() as never,
  };

  readonly members: MemberRepository = {
    upsertRole: async ({ guildId, user, role }) => {
      const key = `${guildId}:${user.userId}`;
      const existing = this.membersCol.get(key);
      if (existing) {
        existing["role"] = role;
        existing["updatedAt"] = nowIso();
        return existing as never;
      }
      const doc = {
        ...base(),
        guildId,
        userId: user.userId,
        discordUserId: user.discordUserId,
        role,
        status: "active",
      };
      this.membersCol.set(key, doc);
      return doc as never;
    },
    getRole: async (guildId, userId) => {
      const doc = this.membersCol.get(`${guildId}:${userId}`);
      return doc ? ((doc["role"] as "owner" | "manager") ?? null) : null;
    },
  };

  readonly installations: InstallationRepository = {
    set: async (guildId, patch) => {
      const existing = this.installsCol.get(guildId);
      const doc = { ...(existing ?? { ...base(), installedAt: nowIso() }), ...patch, guildId, updatedAt: nowIso() };
      this.installsCol.set(guildId, doc);
      return doc as never;
    },
    get: async (guildId) => (this.installsCol.get(guildId) as never) ?? null,
  };

  readonly configs: ConfigRepository = {
    get: async (guildId) => (this.configsCol.get(guildId) as never) ?? null,
    save: async (doc) => void this.configsCol.set(doc.guildId, { ...doc }),
  };

  readonly ads: AdRepository = {
    listVersions: async (guildId) =>
      this.adsCol
        .filter((a) => a["guildId"] === guildId)
        .sort((x, y) => (x["version"] as number) - (y["version"] as number)) as never,
    getVersion: async (adVersionId) => (this.adsCol.get(adVersionId) as never) ?? null,
    saveVersion: async (doc) => void this.adsCol.set(doc.adVersionId, { ...doc }),
  };

  readonly rules: RulesRepository = {
    get: async (guildId) => (this.rulesCol.get(guildId) as never) ?? null,
    save: async (doc) => void this.rulesCol.set(doc.guildId, { ...doc }),
  };

  readonly schedules: ScheduleRepository = {
    get: async (guildId) => (this.schedulesCol.get(guildId) as never) ?? null,
    save: async (doc) => void this.schedulesCol.set(doc.guildId, { ...doc }),
    list: async () => this.schedulesCol.values() as never,
    delete: async (guildId) => void this.schedulesCol.delete(guildId),
  };

  readonly ledgerCol = new Collection<AnyDoc>();
  readonly quotaLedger: QuotaLedgerRepository = {
    listByGuild: async (guildId) =>
      this.ledgerCol.filter((e) => e["guildId"] === guildId) as never,
    listAll: async () => this.ledgerCol.values() as never,
    getById: async (id) => (this.ledgerCol.get(id) as never) ?? null,
    save: async (doc) => void this.ledgerCol.set(doc.ledgerEntryId, { ...doc }),
  };

  readonly billing: BillingRepositories = {
    events: {
      getById: async (id) => (this.billingEventsCol.get(id) as never) ?? null,
      save: async (e) =>
        void this.billingEventsCol.set(e.providerEventKey, e as unknown as Record<string, unknown>),
    },
    subscriptions: {
      getForGuild: async (guildId) => (this.subsCol.get(guildId) as never) ?? null,
      save: async (s) => void this.subsCol.set(s.guildId, { ...s }),
    },
    entitlements: {
      listForGuild: async (guildId) =>
        this.snapsCol
          .filter((s) => s["guildId"] === guildId)
          .sort((a, b) => String(a["effectiveAt"]).localeCompare(String(b["effectiveAt"]))) as never,
      listAll: async () => this.snapsCol.values() as never,
      save: async (s) => void this.snapsCol.set(s.snapshotId, { ...s }),
    },
    audit: {
      append: async (entry) =>
        void this.auditCol.set(entry.auditId, entry as unknown as Record<string, unknown>),
    },
  };

  readonly billingEventsCol = new Collection<Record<string, unknown>>();
  readonly subsCol = new Collection<AnyDoc>();
  readonly snapsCol = new Collection<AnyDoc>();
  readonly auditCol = new Collection<Record<string, unknown>>();
  readonly jobsCol = new Collection<AnyDoc>();
  readonly featureFlagsCol = new Collection<{ key: string; value: boolean }>();

  readonly partnershipsCol = new Collection<AnyDoc>();
  readonly partnerships: PartnershipsRepository = {
    get: async (partnershipId) => (this.partnershipsCol.get(partnershipId) as never) ?? null,
    save: async (doc) => void this.partnershipsCol.set(doc.partnershipId, { ...doc }),
    listByGuild: async (guildId) =>
      this.partnershipsCol.filter((p) => p["guildAId"] === guildId || p["guildBId"] === guildId) as never,
  };

  readonly deliveryAttemptsCol = new Collection<AnyDoc>();
  readonly deliveryAttempts: DeliveryAttemptsRepository = {
    getById: async (attemptId) => (this.deliveryAttemptsCol.get(attemptId) as never) ?? null,
    save: async (doc) => void this.deliveryAttemptsCol.set(doc.deliveryAttemptId, { ...doc }),
    listByPartnership: async (partnershipId) =>
      this.deliveryAttemptsCol.filter((a) => a["partnershipId"] === partnershipId) as never,
  };

  readonly planDetailsCol = new Collection<AnyDoc>();
  readonly planDetails: PlanRepository = {
    get: async (planId) => (this.planDetailsCol.get(planId) as never) ?? null,
    list: async () => [...this.planDetailsCol.values()] as never,
    save: async (doc) => void this.planDetailsCol.set(doc.planId, { ...doc }),
  };

  readonly partnershipTransactionsCol = new Collection<AnyDoc>();
  readonly partnershipTransactions: PartnershipTransactionRepository = {
    save: async (doc) => void this.partnershipTransactionsCol.set(doc.transactionId, { ...doc }),
    getById: async (transactionId) =>
      (this.partnershipTransactionsCol.get(transactionId) as never) ?? null,
    listByGuild: async (guildId) =>
      this.partnershipTransactionsCol
        .filter((t) => t["guildAId"] === guildId || t["guildBId"] === guildId) as never,
    listByPartnership: async (partnershipId) =>
      this.partnershipTransactionsCol.filter((t) => t["partnershipId"] === partnershipId) as never,
  };

  readonly guildManagersCol = new Collection<AnyDoc>();
  readonly guildManagers: GuildManagerRepository = {
    upsert: async ({ guildId, discordUserId, username, displayName, role }) => {
      const key = `${guildId}:${discordUserId}`;
      const existing = this.guildManagersCol.get(key);
      if (existing) {
        existing["username"] = username;
        existing["displayName"] = displayName ?? existing["displayName"];
        existing["role"] = role;
        existing["status"] = "active";
        existing["lastActionAt"] = nowIso();
        existing["updatedAt"] = nowIso();
        return existing as never;
      }
      const doc = {
        ...base(),
        guildId,
        discordUserId,
        username,
        displayName: displayName ?? null,
        role,
        status: "active",
        lastActionAt: nowIso(),
      };
      this.guildManagersCol.set(key, doc);
      return doc as never;
    },
    revoke: async (guildId, discordUserId) => {
      const doc = this.guildManagersCol.get(`${guildId}:${discordUserId}`);
      if (doc) {
        doc["status"] = "revoked";
        doc["updatedAt"] = nowIso();
      }
    },
    listForGuild: async (guildId) =>
      this.guildManagersCol.filter((m) => m["guildId"] === guildId) as never,
  };

  readonly stats: StatsRepository = {
    countUsers: async () => this.usersCol.values().length,
    countAds: async () => this.adsCol.values().length,
    listJobs: async () =>
      this.jobsCol.values() as unknown as Array<{ jobId: string; status: string; scheduledFor: string }>,
    listAudit: async (limit) => {
      const rows = this.auditCol.values() as unknown as Array<{
        auditId: string;
        actorAdminId: string;
        action: string;
        targetType: string;
        targetId: string;
        createdAt: string;
      }>;
      return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
    },
    listConsumptions: async () =>
      ((this.ledgerCol.values() as unknown as Array<{ type: string; createdAt: string }>))
        .filter((e) => e.type === "CONSUMPTION")
        .map((e) => ({ createdAt: e.createdAt })),
    resetUsageLedger: async () => {
      const cleared = this.ledgerCol.values().length;
      this.ledgerCol.clear();
      return cleared;
    },
    getFlag: async (key) => Boolean(this.featureFlagsCol.get(key)?.value),
    setFlag: async (key, value) => void this.featureFlagsCol.set(key, { key, value }),
  };

  readonly aiConfigsCol = new Collection<AnyDoc>();
  readonly aiConfigurations: AiConfigurationRepository = {
    get: async (guildId) => (this.aiConfigsCol.get(guildId) as never) ?? null,
    save: async (doc) => void this.aiConfigsCol.set(doc.guildId, { ...doc }),
  };

  readonly activityCol = new Collection<AnyDoc>();
  readonly activityAggregates: ActivityAggregateRepository = {
    upsert: async (doc) => void this.activityCol.set(doc.aggregateId, { ...doc }),
    listByGuild: async (guildId, fromBucket) => {
      const all = this.activityCol.filter((a) => a["guildId"] === guildId) as never[];
      const filtered = fromBucket ? all.filter((a: never) => (a as unknown as { bucket: string }).bucket >= fromBucket) : all;
      return filtered.sort((a: never, b: never) => (a as unknown as { bucket: string }).bucket.localeCompare((b as unknown as { bucket: string }).bucket)) as never;
    },
    deleteByGuild: async (guildId) => {
      for (const a of this.activityCol.filter((x) => x["guildId"] === guildId)) {
        this.activityCol.delete((a as unknown as { aggregateId: string }).aggregateId);
      }
    },
  };

  readonly analysisRunsCol = new Collection<AnyDoc>();
  readonly analysisRuns: AnalysisRunRepository = {
    get: async (runId) => (this.analysisRunsCol.get(runId) as never) ?? null,
    save: async (doc) => void this.analysisRunsCol.set(doc.analysisRunId, { ...doc }),
    listByGuild: async (guildId) => this.analysisRunsCol.filter((r) => r["guildId"] === guildId) as never,
    latestByGuild: async (guildId) => {
      const list = this.analysisRunsCol.filter((r) => r["guildId"] === guildId) as never[];
      const sorted = (list as unknown as { createdAt: string }[]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return (sorted[0] as never) ?? null;
    },
  };

  readonly recommendationsCol = new Collection<AnyDoc>();
  readonly recommendations: RecommendationRepository = {
    save: async (doc) => void this.recommendationsCol.set(doc.recommendationId, { ...doc }),
    listByRun: async (runId) => this.recommendationsCol.filter((r) => r["analysisRunId"] === runId) as never,
    listByGuild: async (guildId) => this.recommendationsCol.filter((r) => r["guildId"] === guildId) as never,
  };

  readonly analyzerStatusCol = new Collection<AnyDoc>();
  readonly analyzerStatus: AnalyzerStatusRepository = {
    get: async (guildId) => (this.analyzerStatusCol.get(guildId) as never) ?? null,
    save: async (doc) => void this.analyzerStatusCol.set(doc.guildId, { ...doc }),
  };
}

export function planDetailDocFromDefinition(planId: keyof typeof PLANS): PlanDetailDoc {
  const def = PLANS[planId];
  return {
    schemaVersion: 1,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    planId: def.planId,
    displayName: def.displayName,
    description: null,
    monthlyPriceUsd: def.monthlyPriceUsd,
    annualPriceUsd: def.annualPriceUsd,
    monthlyAllowance: def.monthlyAllowance,
    aiEnabled: def.aiEnabled,
    prioritySupport: def.prioritySupport,
    allowedPingModes: [...def.allowedPingModes],
    active: true,
  };
}

export async function seedDefaultPlanDetails(repo: PlanRepository): Promise<void> {
  for (const planId of Object.keys(PLANS)) {
    if (!(await repo.get(planId))) {
      await repo.save(planDetailDocFromDefinition(planId as keyof typeof PLANS));
    }
  }
}
