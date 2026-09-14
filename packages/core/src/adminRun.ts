import type { AppStores } from "./stores.js";
import { PartnershipService } from "./partnership.js";
import { QuotaService } from "./quota.js";
import { EntitlementService } from "./billing.js";
import { DomainEventCollector } from "./events.js";
import type { ServerMatchingProfile } from "./matching/index.js";
import type {
  AdVersionDoc,
  DeliveryAttemptDoc,
  GuildConfigurationDoc,
} from "@rukki/firestore";
import { sanitizeAdContent, postMessageToChannel, renderAdLayout, type PostOutcome } from "@rukki/discord-adapter";

export type AdPoster = (
  guildId: string,
  channelId: string,
  content: string,
) => Promise<PostOutcome>;

export function discordAdPoster(botToken: string): AdPoster {
  return (_guildId, channelId, content) => postMessageToChannel({ botToken, channelId, content });
}

export interface CompletedPair {
  partnershipId: string;
  partnerGuildId: string;
  partnerGuildName: string;
  score: number;
}

export interface FailedPair {
  partnerGuildName: string | null;
  reason: string;
}

export interface PartnershipRunResult {
  requested: number;
  started: number;
  completed: CompletedPair[];
  failed: FailedPair[];
  stoppedReason: "quota_exhausted" | "no_candidates" | "guild_not_ready" | null;
  message: string;
}

function parseLocalMinutes(localTime: string): number {
  const parts = localTime.split(":").map((x) => Number.parseInt(x, 10));
  const h = Number.isFinite(parts[0]) ? (parts[0] as number) : 0;
  const m = Number.isFinite(parts[1]) ? (parts[1] as number) : 0;
  return Math.min(23, Math.max(0, h)) * 60 + Math.min(59, Math.max(0, m));
}

function timezoneOffsetMinutes(tz: string): number {
  try {
    const now = new Date();
    const local = new Date(now.toLocaleString("en-US", { timeZone: tz }));
    const utc = new Date(now.toLocaleString("en-US", { timeZone: "UTC" }));
    return Math.round((local.getTime() - utc.getTime()) / 60_000);
  } catch {
    return 0;
  }
}

const NEUTRAL_MEMBER_COUNT = 500;

export interface GuildMatchingContext {
  profiles: Map<string, ServerMatchingProfile>;
  guildNames: Map<string, string>;
  adsByGuild: Map<string, AdVersionDoc>;
  configByGuild: Map<string, GuildConfigurationDoc>;
}

export async function buildProfilesForAllGuilds(stores: AppStores): Promise<GuildMatchingContext> {
  const guilds = await stores.guilds.list();
  const guildNames = new Map<string, string>();
  const profiles = new Map<string, ServerMatchingProfile>();
  const adsByGuild = new Map<string, AdVersionDoc>();
  const configByGuild = new Map<string, GuildConfigurationDoc>();

  await Promise.all(
    guilds.map(async (guild) => {
      guildNames.set(guild.guildId, guild.name);
      if (guild.status !== "active") return;

      const [config, rules, ads, schedule, install] = await Promise.all([
        stores.configs.get(guild.guildId),
        stores.rules.get(guild.guildId),
        stores.ads.listVersions(guild.guildId),
        stores.schedules.get(guild.guildId),
        stores.installations.get(guild.guildId),
      ]);
      if (!config?.partnershipChannelId) return;
      const ad = ads.at(-1) ?? null;
      if (!ad) return;
      const installHealthy = install == null || install.installationStatus !== "missing";

      configByGuild.set(guild.guildId, config);
      adsByGuild.set(guild.guildId, ad);

      profiles.set(guild.guildId, {
        guildId: guild.guildId,
        optedIn: true,
        suspended: false,
        blocked: false,
        hasBotInstall: installHealthy,
        channelValid: true,
        permissionsValid: true,
        quotaAvailable: true,
        moderationApproved: ad.moderationStatus !== "rejected",
        adReady: true,

        categories: rules?.categories ?? [ad.category],
        tags: rules?.tags ?? ad.tags ?? [],
        languages: rules?.languages ?? [ad.language ?? "en"],
        nsfwPolicy: rules?.nsfwPolicy ?? "exclude",
        region: rules?.region ?? null,
        memberCount: NEUTRAL_MEMBER_COUNT,
        activityLevel: "medium",
        timezoneOffsetMinutes: timezoneOffsetMinutes(config.timezone),
        scheduleDays: schedule?.days ?? [0, 1, 2, 3, 4, 5, 6],
        scheduleMinutes: parseLocalMinutes(schedule?.localTime ?? "18:00"),
        quietStartMinute: parseLocalMinutes(config.quietHours.startLocal),
        quietEndMinute: parseLocalMinutes(config.quietHours.endLocal),

        ownerDiscordUserId: guild.ownerDiscordUserId || `unknown:${guild.guildId}`,
        networkGuildIds: [],

        cooldownUntil: null,

        trustScore: 0.7,
        recentMatchCount: 0,
        exposureCount: 0,
        unselectedStreak: 0,
      });
    }),
  );
  return { profiles, guildNames, adsByGuild, configByGuild };
}

function outcomeFromPost(post: PostOutcome): "success" | "permanent_failure" | "transient_failure" {
  if (post.ok) return "success";
  return post.retryable ? "transient_failure" : "permanent_failure";
}

export function renderPlainAd(ad: AdVersionDoc): string {
  return renderAdLayout({
    serverName: sanitizeAdContent(ad.serverName, 100).text,
    description: sanitizeAdContent(ad.description).text,
    inviteUrl: ad.inviteUrl,
    cta: ad.cta || null,
    category: ad.category || null,
    tags: ad.tags ?? [],
  });
}

interface SideResult {
  ok: boolean;
  messageId: string | null;
  errorCode: string | null;
  status: "success" | "permanent_failure" | "transient_failure";
}

async function deliverSide(
  stores: AppStores,
  partnershipId: string,
  receivingGuildId: string,
  ad: AdVersionDoc,
  channel: GuildConfigurationDoc,
  poster: AdPoster | undefined,
): Promise<SideResult> {
  let result: SideResult;
  if (poster) {
    const post = await poster(receivingGuildId, channel.partnershipChannelId, renderPlainAd(ad));
    result = {
      ok: post.ok,
      messageId: post.messageId,
      errorCode: post.errorCode,
      status: outcomeFromPost(post),
    };
  } else {
    // No bot token configured on the API — record logically without posting.
    result = { ok: true, messageId: null, errorCode: null, status: "success" };
  }

  const attempt: DeliveryAttemptDoc = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deliveryAttemptId: `att_${partnershipId}_${receivingGuildId}_1`,
    partnershipId,
    guildId: receivingGuildId,
    channelId: channel.partnershipChannelId,
    adVersionId: ad.adVersionId,
    attemptNumber: 1,
    status: result.status,
    discordMessageId: result.messageId,
    errorCode: result.errorCode,
    retryAfter: null,
    nodeId: null,
  };
  const existing = await stores.deliveryAttempts.getById(attempt.deliveryAttemptId);
  if (!existing) await stores.deliveryAttempts.save(attempt);
  return result;
}

export async function runPartnershipsNow(
  stores: AppStores,
  seekerGuildId: string,
  count: number,
  opts?: { poster?: AdPoster },
): Promise<PartnershipRunResult> {
  const quota = new QuotaService(stores.quotaLedger);
  const entitlements = new EntitlementService(stores.billing);
  const events = new DomainEventCollector();
  const service = new PartnershipService(
    stores.partnerships,
    stores.deliveryAttempts,
    quota,
    events,
    undefined,
    stores.partnershipTransactions,
  );
  const poster = opts?.poster;

  const { profiles, guildNames, adsByGuild, configByGuild } = await buildProfilesForAllGuilds(stores);
  const seekerProfile = profiles.get(seekerGuildId);

  // Normalize first so every result (including early exits) reports the
  // sanitized request instead of a raw/NaN/huge caller value.
  const normalizedRequested = Number.isFinite(count) ? Math.max(1, Math.min(50, Math.floor(count))) : 1;

  const base = (
    completed: CompletedPair[],
    failed: FailedPair[],
    started: number,
    stoppedReason: PartnershipRunResult["stoppedReason"],
    message: string,
  ): PartnershipRunResult => ({
    requested: normalizedRequested,
    started,
    completed,
    failed,
    stoppedReason,
    message,
  });

  if (!seekerProfile || !adsByGuild.has(seekerGuildId) || !configByGuild.has(seekerGuildId)) {
    const why =
      !configByGuild.has(seekerGuildId)
        ? "This server has no partnership channel set yet."
        : !adsByGuild.has(seekerGuildId)
          ? "This server has no saved ad yet."
          : "This server is not eligible right now.";
    return base([], [], 0, "guild_not_ready", `Cannot start: ${why}`);
  }

  let seekerAllowance = 5;
  try {
    seekerAllowance = (await entitlements.effectiveEntitlement(seekerGuildId)).allowance;
  } catch {
    // keep default free allowance
  }

  // This is the HARD cap for this run — the loop below can never exceed it,
  // no matter how many credits remain.
  const requested = normalizedRequested;

  const openingBalance = await quota.summary(seekerGuildId, currentCycle(), seekerAllowance);
  if (openingBalance.remaining <= 0) {
    return base(
      [],
      [],
      0,
      "quota_exhausted",
      `⛔ Insufficient credits: this server has 0 credits left (${openingBalance.consumed}/${openingBalance.granted} used). Use /rukki usage to check, or upgrade with /rukki upgrade. Resets 1st next month UTC.`,
    );
  }
  // Never attempt more partnerships than the user asked for AND never more
  // than the credits actually remaining. This single bound fixes the
  // "ordered N but drained all credits" overrun.
  const max = Math.min(requested, openingBalance.remaining);

  // Seed with every server this guild has EVER partnered with so a run can
  // never partner the same server twice — even when requested count exceeds
  // the number of unique eligible candidates. In-run successes/failures are
  // added to the same set below.
  const usedPartnerIds = new Set<string>();
  try {
    const history = await stores.partnerships.listByGuild(seekerGuildId);
    for (const p of history) {
      const other = p.guildAId === seekerGuildId ? p.guildBId : p.guildAId;
      if (other) usedPartnerIds.add(other);
    }
  } catch {
    // history lookup must never block a run — in-run dedup still applies
  }

  const completed: CompletedPair[] = [];
  const failed: FailedPair[] = [];
  let started = 0;

  const noCandidates = (): PartnershipRunResult =>
    base(
      completed,
      failed,
      started,
      "no_candidates",
      started + failed.length > 0
        ? `Done ${completed.length} of ${requested} requested (${usedPartnerIds.size} unique server(s) already partnered — will not repeat a server). Stopped early: no more eligible partner servers left.`
        : "Cannot start: no other eligible partner servers found (already-partnered servers are never repeated).",
    );

  for (let i = 0; i < max; i++) {
    // Re-check every iteration: a concurrent run may have consumed credits.
    // Stop instead of overspending.
    const balance = await quota.summary(seekerGuildId, currentCycle(), seekerAllowance);
    if (balance.remaining <= 0) {
      const suffix =
        started > 0
          ? ` Only ${started} of ${requested} requested could run — insufficient credits for the rest.`
          : "";
      return base(
        completed,
        failed,
        started,
        "quota_exhausted",
        `Stopped after ${started} of ${requested} requested: this server has 0 credits left (${balance.consumed}/${balance.granted} used).${suffix} Use /rukki usage to check, or upgrade with /rukki upgrade. Resets 1st next month UTC.`,
      );
    }

    const candidates = [...profiles.values()].filter((p) => {
      if (p.guildId === seekerGuildId) return false;
      if (usedPartnerIds.has(p.guildId)) return false;
      const cfg = configByGuild.get(p.guildId);
      return cfg != null && adsByGuild.has(p.guildId);
    });
    if (candidates.length === 0) {
      return noCandidates();
    }

    const outcome = await service.runMatching(seekerGuildId, seekerProfile, candidates);
    if (!outcome) return noCandidates();
    // Defensive: matching must never hand back an already-used partner.
    // If it does (stale profiles, concurrent run), skip it without spending.
    if (usedPartnerIds.has(outcome.partnerGuildId)) {
      return noCandidates();
    }

    const partnerName = guildNames.get(outcome.partnerGuildId) ?? outcome.partnerGuildId;
    const partnerAd = adsByGuild.get(outcome.partnerGuildId)!;
    const partnerConfig = configByGuild.get(outcome.partnerGuildId)!;
    const seekerAd = adsByGuild.get(seekerGuildId)!;
    const seekerConfig = configByGuild.get(seekerGuildId)!;

    await service.reservePair(outcome.partnershipId);
    await service.startDelivery(outcome.partnershipId);

    // Both directions are attempted independently:
    // 1) your ad goes INTO the partner's channel…
    const outbound = await deliverSide(
      stores,
      outcome.partnershipId,
      outcome.partnerGuildId,
      seekerAd,
      partnerConfig,
      poster,
    );
    // 2) …and the partner's ad comes into YOUR channel.
    const inbound = await deliverSide(
      stores,
      outcome.partnershipId,
      seekerGuildId,
      partnerAd,
      seekerConfig,
      poster,
    );

    if (outbound.ok && inbound.ok) {
      await service.complete(outcome.partnershipId);
      usedPartnerIds.add(outcome.partnerGuildId);
      completed.push({
        partnershipId: outcome.partnershipId,
        partnerGuildId: outcome.partnerGuildId,
        partnerGuildName: partnerName,
        score: outcome.score,
      });
      started += 1;
    } else {
      try {
        await service.compensate(outcome.partnershipId);
      } catch {
        // already terminal in a state we cannot compensate from
      }
      const problems: string[] = [];
      if (!outbound.ok) problems.push(`your ad → their channel failed (${outbound.errorCode ?? "error"})`);
      if (!inbound.ok) problems.push(`their ad → your channel failed (${inbound.errorCode ?? "error"})`);
      failed.push({
        partnerGuildName: partnerName,
        reason: `${problems.join("; ")} — no credits were used`,
      });
      usedPartnerIds.add(outcome.partnerGuildId);
    }
  }

  const parts: string[] = [];
  if (completed.length > 0) {
    parts.push(
      `✅ ${completed.length} partnership(s) done — your ad was posted in: ${completed
        .map((c) => c.partnerGuildName)
        .join(", ")}, and their ads were posted in your channel. ${completed.length} credit(s) deducted from YOUR server only — partner servers are never charged.`,
    );
  }
  if (failed.length > 0) {
    parts.push(
      `⚠️ ${failed.length} failed: ${failed.map((f) => `${f.partnerGuildName} (${f.reason})`).join(", ")}. No credits were used for these.`,
    );
  }
  if (parts.length === 0) parts.push("Nothing could be started.");
  if (!poster) parts.push("(Bot token not configured on API — recorded only, no messages were sent to Discord.)");

  // The run fulfilled the request only when successes reach the requested
  // count. Anything less means we stopped early (quota cap or no unique
  // candidates left) — report it instead of silent success.
  if (started >= requested) {
    return base(completed, failed, started, null, parts.join("\n"));
  }
  if (failed.length === 0 && completed.length === max && max < requested) {
    parts.push(
      `Note: stopped at ${completed.length} of ${requested} requested — credit limit reached. No extra credits were used and no server was partnered twice.`,
    );
    return base(completed, failed, started, "quota_exhausted", parts.join("\n"));
  }
  return base(completed, failed, started, "no_candidates", parts.join("\n"));
}

function currentCycle(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}
