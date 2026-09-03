import {
  AdService,
  seedDefaultPlanDetails,
  type DomainEventCollector,
  EntitlementService,
  GuildConfigService,
  QuotaService,
  ScheduleService,
  type AppStores,
} from "@rukki/core";
import { computeBotChannelPermissions, ephemeral, optionMap, adPasteButtonRow, adPasteModal, stripInvisibleChars, reflowAdDescription, type AdPasteModal, type EphemeralResponse, buildAnalyzerEmbed, analyzerButtonRow, ANALYZER_BUTTONS } from "@rukki/discord-adapter";
import { AD_MODAL_TEXT_CUSTOM_ID, modalAdValue } from "@rukki/discord-adapter";
import { PLANS } from "@rukki/shared";

export interface HandlerDeps {
  stores: AppStores;
  events: DomainEventCollector;
  appBaseUrl: string;
  botToken?: string | null;
}

type Interaction = {
  type?: number;
  guild_id?: string;
  member?: { user?: { id: string; username?: string; global_name?: string }; permissions?: string };
  user?: { id: string; username?: string; global_name?: string };
  data: {
    name?: string;
    custom_id?: string;
    options?: Array<{ name: string; value?: unknown; options?: Array<{ name: string; value: unknown }> }>;
    components?: Array<{ components?: Array<{ custom_id?: string; value?: string }> }>;
  };
};

const ADMINISTRATOR = 1n << 3n;
const MANAGE_GUILD = 1n << 5n;

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export interface AdPopupInteraction {
  type?: number;
  guild_id?: string;
  data: {
    name?: string;
    options?: Array<{ name: string; value?: unknown; options?: Array<{ name: string; value?: unknown }> }>;
  };
}

function adCommandSelection(interaction: AdPopupInteraction): { isAd: boolean; action: string; hasText: boolean } {
  const root = interaction.data.options?.[0];
  const commandName = Array.isArray(root?.options) ? root?.name : interaction.data.name;
  const subs = Array.isArray(root?.options) ? root!.options! : [];
  const action = String(subs.find((o) => o.name === "action")?.value ?? "").trim();
  const hasText = subs.some((o) => o.name === "ad" && String(o.value ?? "").trim() !== "");
  return { isAd: commandName === "ad", action, hasText };
}

export function shouldOpenAdPopup(interaction: AdPopupInteraction): boolean {
  if (interaction.type !== 2) return false;
  const { isAd, action, hasText } = adCommandSelection(interaction);
  if (!isAd || hasText) return false;
  return action === "" || action === "edit" || action === "save";
}

export interface AdPopupAdStore {
  ads: {
    listVersions(guildId: string): Promise<Array<{ serverName: string; description: string; inviteUrl: string; cta: string | null }>>;
  };
}

export async function buildAdPopup(
  stores: AdPopupAdStore,
  interaction: AdPopupInteraction,
): Promise<AdPasteModal | null> {
  if (!shouldOpenAdPopup(interaction)) return null;
  const guildId = interaction.guild_id;
  if (!guildId) return null;

  let prefill: string | null = null;
  try {
    const latest = (await stores.ads.listVersions(guildId)).at(-1) ?? null;
    if (latest) {
      prefill = [latest.serverName, latest.description, latest.inviteUrl]
        .filter((part) => part.trim().length > 0)
        .join("\n");
    }
  } catch {
    prefill = null;
  }
  return adPasteModal(prefill);
}

function ephemeralWithButton(content: string): EphemeralResponse {
  const response = ephemeral(content);
  response.data.components = adPasteButtonRow();
  return response;
}

function parseDays(raw: unknown): number[] | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim().toLowerCase();
  if (t === "everyday" || t === "daily" || t === "all" || t === "every day") return [0, 1, 2, 3, 4, 5, 6];
  if (t === "weekdays" || t === "weekday") return [1, 2, 3, 4, 5];
  if (t === "weekends" || t === "weekend") return [0, 6];
  const DAY_ALIASES: Record<string, number> = {
    sun: 0,
    sunday: 0,
    su: 0,
    mon: 1,
    monday: 1,
    mo: 1,
    tue: 2,
    tues: 2,
    tuesday: 2,
    tu: 2,
    wed: 3,
    weds: 3,
    wednesday: 3,
    we: 3,
    thu: 4,
    thur: 4,
    thurs: 4,
    thursday: 4,
    thr: 4,
    thru: 4,
    fri: 5,
    friday: 5,
    fr: 5,
    sat: 6,
    saturday: 6,
    sa: 6,
  };
  const parts = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const days: number[] = [];
  for (const p of parts) {
    const key = p.toLowerCase();
    let idx = DAY_ALIASES[key];
    if (idx === undefined) {
      let normalized = key.slice(0, 3);
      if (normalized === "thr") normalized = "thu";
      idx = DAY_ALIASES[normalized];
    }
    if (idx !== undefined) days.push(idx);
  }
  return days.length > 0 ? [...new Set(days)].sort((a, b) => a - b) : null;
}

export function createCommandHandlers(deps: HandlerDeps) {
  const configService = new GuildConfigService(deps.stores.configs, deps.events);
  const scheduleService = new ScheduleService(deps.stores.schedules, deps.events);
  const adService = new AdService(deps.stores.ads, deps.events);
  const quotaService = new QuotaService(deps.stores.quotaLedger);

  const entitlements = new EntitlementService(deps.stores.billing);
  const entFor = async (guildId: string) => entitlements.effectiveEntitlement(guildId);
  void seedDefaultPlanDetails(deps.stores.planDetails).catch(() => undefined);
  const cycleId = (): string => {
    const now = new Date();
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  };

  async function authorize(interaction: Interaction): Promise<string | null> {
    const guildId = interaction.guild_id;
    const discordUserId = interaction.member?.user?.id ?? interaction.user?.id;
    if (!guildId || !discordUserId) return null;

    const perms = BigInt(interaction.member?.permissions ?? "0");
    const canManage = (perms & ADMINISTRATOR) !== 0n || (perms & MANAGE_GUILD) !== 0n;
    if (!canManage) {
      const user = await deps.stores.users.getByDiscordId(discordUserId);
      if (user) {
        const role = await deps.stores.members.getRole(guildId, user.userId);
        if (role) return guildId;
      }
      return null;
    }
    const existing = await deps.stores.guilds.get(guildId);
    await deps.stores.guilds.upsert({ guildId, name: existing?.name ?? guildId, icon: existing?.icon ?? null });
    return guildId;
  }

  async function checkChannelPermissions(guildId: string, channelId: string): Promise<{
    status: "ready" | "warning" | "blocked" | "unknown";
    missing: string[];
  }> {
    if (!deps.botToken) return { status: "unknown", missing: [] };
    try {
      const result = await computeBotChannelPermissions({
        botToken: deps.botToken,
        guildId,
        channelId,
      });
      return { status: result.channelStatus, missing: result.missingPermissions };
    } catch {
      return { status: "unknown", missing: [] };
    }
  }

  async function readinessCheck(guildId: string): Promise<{ ok: boolean; problems: string[] }> {
    const problems: string[] = [];
    const config = await configService.get(guildId);

    if (!config?.partnershipChannelId) {
      problems.push("1. Set a partnership channel first: /rukki set channel:<channel>");
    }
    const ad = await adService.latest(guildId);
    if (!ad) {
      problems.push(`${problems.length + 1}. Create your partnership ad: /rukki ad ad:<paste your whole ad>`);
    }

    if (config?.partnershipChannelId && deps.botToken) {
      const perm = await checkChannelPermissions(guildId, config.partnershipChannelId);
      if (perm.status === "blocked") {
        problems.push(
          `${problems.length + 1}. I can't post in <#${config.partnershipChannelId}> — missing: ${perm.missing.join(", ")}. Fix channel permissions for my bot role.`,
        );
      } else if (perm.status === "warning") {
        problems.push(
          `${problems.length + 1}. Warning: <#${config.partnershipChannelId}> — missing: ${perm.missing.join(", ")}. Delivery may fail.`,
        );
      }
    }

    return { ok: problems.length === 0, problems };
  }

  async function handleSetChannel(opts: Record<string, unknown>, guildId: string, actorDiscordId: string): Promise<EphemeralResponse> {
    const channelId = opts["channel"] as string | undefined;
    if (!channelId) return ephemeral("Pick a text channel: /rukki set channel:<channel>");

    const existing = await configService.get(guildId);
    await configService.update(guildId, (await entFor(guildId)).planId, actorDiscordId, {
      partnershipChannelId: channelId,
      pingMode: existing?.pingMode ?? "none",
      allowedPingRoleId: existing?.allowedPingRoleId ?? null,
      timezone: existing?.timezone ?? "UTC",
    });

    const perm = await checkChannelPermissions(guildId, channelId);
    if (perm.status === "ready") {
      return ephemeralWithButton(`✅ Partnership channel set to <#${channelId}>.\n✅ I can view and post there.\n\nNext: create your ad with /rukki ad ad:<paste your whole ad> — or click the button below to paste it in a popup (keeps your line breaks).`);
    }
    if (perm.status === "warning") {
      return ephemeralWithButton(`⚠️ Channel set to <#${channelId}>, but I'm missing: ${perm.missing.join(", ")}.\nFix my role permissions in that channel, then continue with /rukki ad ad:<your ad> — or click the button below to paste it in a popup.`);
    }
    if (perm.status === "blocked") {
      return ephemeralWithButton(`❌ I cannot post in <#${channelId}> — missing: ${perm.missing.join(", ")}.\nGive my bot role: View Channel, Send Messages, Read Message History, Embed Links.\nThen run /rukki set channel:<channel> again.`);
    }
    return ephemeralWithButton(`Channel saved as <#${channelId}> (couldn't verify permissions yet — I'll recheck before posting).\n\nNext: /rukki ad ad:<your whole ad> — or click the button below to paste with formatting.`);
  }

  async function handleSchedule(opts: Record<string, unknown>, guildId: string, actorDiscordId: string): Promise<EphemeralResponse> {
    const readiness = await readinessCheck(guildId);
    if (!readiness.ok) {
      return ephemeralWithButton(
        `⛔ Before scheduling partnerships, finish setup:\n\n${readiness.problems.join("\n")}\n\nTip: click the button below to paste your ad in a popup (keeps your line breaks).`,
      );
    }

    const rawTimezone = String(opts["timezone"] ?? "").trim() || "Asia/Kolkata";
    const rawTime = (opts["time"] as string | undefined) ?? "18:00";
    const days = parseDays(opts["days"]);
    const rawCount = opts["count"] as number | string | undefined;

    const { normalizeTimezone } = await import("@rukki/shared");
    const timezone = normalizeTimezone(rawTimezone);
    if (!timezone) {
      return ephemeral(
        `❓ Unknown timezone "${rawTimezone}".\nTry one of these: IST · UTC · Asia/Kolkata · America/New_York · Europe/London.`,
      );
    }

    const timeOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime);
    if (!timeOk) {
      return ephemeral(`❓ Invalid time "${rawTime}". Use HH:MM 24-hour format, e.g. 19:07`);
    }
    if (!days && opts["days"] !== undefined) {
      return ephemeral(`❓ Could not understand days "${String(opts["days"])}". Try: Mon,Tue,Fri or Fri or everyday`);
    }

    const existing = await scheduleService.get(guildId);
    const ent = await entFor(guildId);
    const plan = PLANS[ent.planId];
    const quotaSummaryPre = await quotaService.summary(guildId, cycleId(), ent.allowance);
    const effectiveCap = quotaSummaryPre.granted;

    let count: number | undefined;
    let scheduleWarning: string | null = null;
    if (rawCount !== undefined) {
      const n = Math.trunc(Number(rawCount));
      if (!Number.isInteger(n) || n < 1) {
        return ephemeral(`❓ Count must be a whole number ≥1. Free plan allows up to ${PLANS.free.monthlyAllowance} per run (your plan ${plan.displayName}: up to ${effectiveCap}).`);
      }
      if (n > 50) {
        return ephemeral(`❓ Count too high — max 50 per run.`);
      }
      // Allow any count up to 50 — quota is enforced at run time.
      // If requested count exceeds remaining, only remaining will be delivered.
      // Projected monthly check is now a warning, not a block.
      const daysPerWeek = (days ?? existing?.days ?? [0, 1, 2, 3, 4, 5, 6]).length;
      const projectedMonthly = Math.ceil(daysPerWeek * n * 4.33);
      if (quotaSummaryPre.remaining === 0) {
        scheduleWarning = `⚠️ You have 0 credits left this month (${quotaSummaryPre.consumed}/${effectiveCap} used) — this schedule will fail with "insufficient credits" until next month or you upgrade.`;
      } else if (n > quotaSummaryPre.remaining) {
        scheduleWarning = `⚠️ You asked for ${n} per run but have ${quotaSummaryPre.remaining} left (${quotaSummaryPre.consumed}/${effectiveCap} used) — only ${quotaSummaryPre.remaining} will run this time. Upgrade with /rukki upgrade for more.`;
      } else if (projectedMonthly > effectiveCap) {
        scheduleWarning = `⚠️ Note: ~${projectedMonthly}/month (${daysPerWeek} day(s)/week × ${n} × ~4.3 weeks) exceeds your ${plan.displayName} monthly cap ${effectiveCap} — runs will be capped to remaining credits.`;
      }
      count = n;
    }

    try {
      const doc = await scheduleService.update(guildId, actorDiscordId, {
        days: days ?? existing?.days ?? [0, 1, 2, 3, 4, 5, 6],
        localTime: rawTime,
        timezone,
        quietHours: existing?.quietHours ?? { startLocal: "23:00", endLocal: "07:00" },
        paused: false,
        ...(count !== undefined ? { count } : {}),
      });

      const quotaSummary = quotaSummaryPre;
      const effective = quotaSummary.granted;
      const { formatNextRunAt } = await import("@rukki/core");
      const nextRunStr = doc.nextRunAt ? formatNextRunAt(doc.nextRunAt, timezone) : "paused / not scheduled";
      const allowanceLine =
        effective !== ent.allowance
          ? `Plan: ${plan.displayName} — up to ${effective} partnerships/month (base ${ent.allowance} + ${quotaSummary.credited} bonus - ${quotaSummary.debited} adj)`
          : `Plan: ${plan.displayName} — up to ${effective} partnerships/month (/rukki usage)`;
      const countLine = `Partnerships per run: ${doc.count ?? 1} (Free cap ${PLANS.free.monthlyAllowance}, your cap ${effective}${(doc.count ?? 1) > effective ? " ⚠️ exceeds monthly cap" : ""})`;
      const warningSuffix = scheduleWarning ? `\n${scheduleWarning}` : "";
      return ephemeral(
        `✅ Schedule saved: ${doc.days.map((d) => DAY_NAMES[d]).join(", ")} at ${rawTime} (${timezone}).\n${allowanceLine}\n${countLine}\nNext run: ${nextRunStr}${warningSuffix}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/quiet hours/i.test(msg)) {
        return ephemeral(`⛔ ${msg}\nQuiet hours are ${existing?.quietHours.startLocal ?? "23:00"}–${existing?.quietHours.endLocal ?? "07:00"} (${timezone}). Pick a different time.`);
      }
      return ephemeral(`⚠️ Could not save schedule: ${msg}`);
    }
  }

  const INVITE_RE = /(?:https?:\/\/)?(?:www\.)?discord\.gg\/[\w-]+/i;

  function extractAdParts(opts: Record<string, unknown>): {
    input: { serverName: string; description: string; category: string; inviteUrl: string; cta?: string };
    autoDetected: string[];
  } {
    let description = String(opts["ad"] ?? "");
    const autoDetected: string[] = [];
    // Slash-command options flatten line breaks into spaces. Decode the
    // fossilized layout BEFORE title detection so the first short line
    // (the server name) becomes its own line again — and store the decoded
    // multi-line text so the DB keeps the author's real structure.
    if (!description.includes("\n")) {
      description = reflowAdDescription(description);
      if (description.includes("\n")) autoDetected.push("line-breaks");
    }

    let inviteUrl = "";
    const match = INVITE_RE.exec(description);
    if (match?.[0]) {
      inviteUrl = match[0].startsWith("http") ? match[0] : `https://${match[0]}`;
      description = description.replace(match[0], "").trim();
      autoDetected.push("invite");
    }

    let serverName = "";
    const rawLines = description.split("\n");
    const cleanLines = rawLines.map((l) =>
      stripInvisibleChars(l).replace(/[*_~`]/g, "").replace(/^[^\w]+/, "").trim(),
    );
    // A real title is a SHORT line. When the paste arrives as one giant line
    // (slash option collapses newlines), treating it as the title would swallow
    // the whole ad — so long lines are always kept as body text.
    const titleIndex = cleanLines.findIndex((l) => l.length >= 3 && l.length <= 80);
    if (titleIndex >= 0) {
      const candidate = cleanLines[titleIndex]!.replace(/\s*[-=_~]{3,}\s*$/, "").trim();
      const title = candidate.length >= 3 ? candidate : cleanLines[titleIndex]!;
      const rest = rawLines
        .filter((_, i) => i !== titleIndex && cleanLines[i] !== title)
        .join("\n")
        .trim();
      if (rest.length > 0) {
        serverName = title.slice(0, 80);
        description = rest;
        autoDetected.push("title");
      }
    }

    // Single-line paste like "ITSUKI CREW ------ ⋆ Welcome..." — the name is
    // the short prefix in front of the first separator run.
    if (!autoDetected.includes("title") && rawLines.length === 1) {
      const single = cleanLines[0] ?? "";
      const m = /^([^\-=_~⋆\n]{3,60})\s*[-=_~]{3,}\s*(.+)$/.exec(single);
      if (m && m[2]!.trim().length > 0) {
        serverName = m[1]!.trim();
        description = m[2]!.trim();
        autoDetected.push("title");
      }
    }

    return {
      input: {
        serverName: serverName || "My Server",
        description: description.trim(),
        category: "community",
        inviteUrl,
      },
      autoDetected,
    };
  }

  async function handleAd(opts: Record<string, unknown>, guildId: string, actorDiscordId: string, actorUsername?: string): Promise<EphemeralResponse> {
    let action = (opts["action"] as string) ?? (String(opts["ad"] ?? "").trim() === "" ? "preview" : "save");
    const pasted = String(opts["ad"] ?? "").trim();
    const existing = await adService.latest(guildId);
    if (action === "__auto__") action = existing ? "edit" : "save";
    const { input, autoDetected } = extractAdParts(opts);
    const suffix = autoDetected.length > 0 ? `\n\nAuto-detected: ${autoDetected.join(", ")}` : "";

    if (action === "preview") {
      if (pasted === "") {
        if (!existing) {
          return ephemeralWithButton("Nothing to preview yet — your server has no saved ad.\nCreate one: /rukki ad ad:<paste your whole ad>\nOr click the button below to paste it in a popup (keeps your line breaks).");
        }
        const current = await adService.preview({
          serverName: existing.serverName,
          description: existing.description,
          category: existing.category,
          inviteUrl: existing.inviteUrl,
          cta: existing.cta ?? undefined,
        });
        return ephemeralWithButton(
          `👁 CURRENT SAVED AD (v${existing.version}) — this is what partners receive:\n\n${current.renderedText}\n\nUpdate it: run /rukki ad — the popup opens with your ad pre-filled (keeps line breaks).`,
        );
      }
      const preview = await adService.preview(input);
      return ephemeralWithButton(
        `👁 PREVIEW of your NEW text (nothing saved):\n\n${preview.renderedText}\n\nWarnings: ${preview.warnings.join("; ") || "none"}${suffix}\n\nSave it: run /rukki ad — the popup opens pre-filled, edit and submit there (keeps line breaks).`,
      );
    }

    if (pasted === "") {
      return ephemeralWithButton("Paste your ad text into the ad field (or run with action:preview to see your current ad).\nEasier: click the button below — the popup keeps your line breaks and formatting.");
    }

    if (!input.inviteUrl) {
      return ephemeralWithButton(
        "I couldn't find a discord.gg invite in your ad. Add one line like:\ndiscord.gg/yourcode\nthen run /rukki ad again.",
      );
    }

    if (action === "edit") {
      if (!existing) {
        return ephemeralWithButton("You don't have an ad yet — run /rukki ad without action to create one.");
      }
      const result = await adService.edit(guildId, actorDiscordId, existing.adVersionId, input, actorUsername);
      return ephemeralWithButton(
        `✏️ Ad updated → version ${result.doc.version} (v${existing.version} stays frozen for already-queued partnerships).\nPings removed: yes · Invite valid: yes\nWarnings: ${result.warnings.join("; ") || "none"}${suffix}`,
      );
    }

    if (existing) {
      return ephemeralWithButton(
        `⚠️ Your server already has an ad (version ${existing.version}).\n• To update it: /rukki ad action:edit ad:<new text>\n• To see it: /rukki ad action:preview`,
      );
    }

    const result = await adService.create(guildId, actorDiscordId, input, actorUsername);
    return ephemeralWithButton(
      `✅ Ad saved as version ${result.doc.version}.\nPings removed: yes · Invite valid: yes\nWarnings: ${result.warnings.join("; ") || "none"}${suffix}\n\nThis frozen version is what partners will receive. Update later with action:edit or the button below.\n\nNext: /rukki set channel:<channel> then /rukki schedule.`,
    );
  }

  async function handleUsage(guildId: string): Promise<EphemeralResponse> {
    const ent = await entFor(guildId);
    const plan = PLANS[ent.planId];
    const summary = await quotaService.summary(guildId, cycleId(), ent.allowance);
    const config = await configService.get(guildId);
    const schedule = await scheduleService.get(guildId);
    const ad = await adService.latest(guildId);
    const readiness = await readinessCheck(guildId);
    const planLine =
      ent.source === "admin_grant" && ent.allowance !== plan.monthlyAllowance
        ? `Plan: ${plan.displayName} (admin target: ${ent.allowance}/mo)`
        : `Plan: ${plan.displayName}`;
    // Show effective capacity (allowance + credits - debits) so Usage/Remaining/percentage all match.
    const effectiveCapacity = summary.granted;
    const usageDetail =
      summary.credited !== 0 || summary.debited !== 0 || summary.granted !== ent.allowance
        ? `Usage: ${summary.consumed} / ${effectiveCapacity} partnerships (base ${ent.allowance}${summary.credited ? ` +${summary.credited} bonus` : ""}${summary.debited ? ` -${summary.debited}` : ""})`
        : `Usage: ${summary.consumed} / ${effectiveCapacity} partnerships`;
    let nextRunLine = "not scheduled";
    if (schedule?.nextRunAt) {
      try {
        const { formatNextRunAt } = await import("@rukki/core");
        nextRunLine = formatNextRunAt(schedule.nextRunAt, schedule.timezone);
      } catch {
        nextRunLine = schedule.nextRunAt;
      }
    } else if (schedule?.paused) {
      nextRunLine = "paused";
    }
    return ephemeral(
      [
        planLine,
        usageDetail,
        `Remaining: ${summary.remaining} (${summary.percentageUsed}% used)`,
        `Reserved (in flight): ${summary.reserved}`,
        `Resets: 1st of next month (UTC)`,
        `Channel: ${config?.partnershipChannelId ? `<#${config.partnershipChannelId}>` : "❌ not set (/rukki set)"}`,
        `Ad: ${ad ? `✅ v${ad.version}` : "❌ not created (/rukki ad)"}`,
        `Automation: ${config?.automationEnabled ? "ON" : "OFF"}${schedule?.paused ? " (paused)" : ""}`,
        `Next run: ${nextRunLine}`,
        ...(readiness.ok ? [] : [`Setup incomplete: ${readiness.problems.length} step(s) remaining`]),
      ].join("\n"),
    );
  }

  function handleUpgrade(): EphemeralResponse {
    const rows = (["basic", "pro", "max"] as const)
      .map((p) => `${PLANS[p].displayName}: $${PLANS[p].monthlyPriceUsd}/mo - ${PLANS[p].monthlyAllowance} partnerships${PLANS[p].aiEnabled ? " + AI Analyzer" : ""}`)
      .join("\n");
    return ephemeral(`Rukki plans:\n${rows}\nFree stays at ${PLANS.free.monthlyAllowance}.\nUpgrade via Razorpay hosted checkout — payment details are NEVER collected in Discord.`);
  }

  async function handleAnalyzer(guildId: string, actorDiscordId: string, view: string = "overview"): Promise<EphemeralResponse> {
    const ent = await entFor(guildId);
    const plan = PLANS[ent.planId];
    if (!plan.aiEnabled) {
      return ephemeral(`🔒 **AI Analyzer is Pro/Max only**\nYour plan: ${plan.displayName} (Free/Basic = locked preview).\nUpgrade with /rukki upgrade to unlock: Community Health, Activity Trend, Event/Topic Intelligence, and evidence-backed recommendations.\n\n*Know What Your Server Needs Next.*`);
    }
    const { analyzer } = await import("@rukki/core");
    const svc = new analyzer.AnalyzerService(deps.stores as never);
    await svc.ensureConfig(guildId);
    let run = await svc.getLatest(guildId);
    // auto-run if no data or stale (>24h) or explicit refresh
    const needsRefresh = !run || view === "refresh" || (run.completedAt && Date.now() - new Date(run.completedAt).getTime() > 24 * 3600_000);
    if (needsRefresh) {
      try {
        run = await svc.runAnalysis(guildId, { requestedBy: actorDiscordId, periodDays: 30 });
      } catch (e) {
        return ephemeral(`⚠️ Analyzer failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!run) return ephemeral("No analysis available yet. Try again in a moment.");
    const recs = await deps.stores.recommendations.listByRun(run.analysisRunId);
    const top = recs[0]?.title ?? "No recommendations yet";

    if (view === "activity") {
      const trend = run.activityTrend;
      return {
        type: 4,
        data: {
          flags: 64,
          content: `**Activity Trend — last ${run.periodDays}d**\nTrend: ${trend?.trend} (${trend?.confidence ?? 0}) change ${trend?.changePercent ?? 0}% vs ${trend?.comparisonPeriod}\nEvidence: ${(trend?.evidence ?? []).join("; ")}\nData quality: ${run.dataQuality}`,
          components: analyzerButtonRow(),
        },
      };
    }
    if (view === "events") {
      const ev = run.eventStats.map((e: { eventName: string; participants: number; engagementIncrease: number }) => `${e.eventName}: ${e.participants} participants +${e.engagementIncrease}%`).join("\n") || "No events yet";
      return { type: 4, data: { flags: 64, content: `**Event Intelligence**\n${ev}`, components: analyzerButtonRow() } };
    }
    if (view === "topics") {
      const tp = run.topicStats.map((t: { topic: string; messageCount: number; participants: number; engagementScore: number; trend: string }) => `${t.topic}: ${t.messageCount} msgs, ${t.participants} participants, score ${t.engagementScore} (${t.trend})`).join("\n") || "No topics yet";
      return { type: 4, data: { flags: 64, content: `**Conversation Topics**\n${tp}`, components: analyzerButtonRow() } };
    }
    if (view === "recommendations") {
      const list = recs.map((r: { title: string; confidence: number; recommendation: string; reason: string; evidence: unknown }, i: number) => `**${i + 1}. ${r.title}** (${Math.round(r.confidence * 100)}%): ${r.recommendation}\nWhy: ${r.reason}\nEvidence: ${JSON.stringify(r.evidence).slice(0, 200)}`).join("\n\n") || "No recommendations — not enough data.";
      return { type: 4, data: { flags: 64, content: `**Recommended Actions**\n${list}`, components: analyzerButtonRow() } };
    }
    // overview default
    const embed = buildAnalyzerEmbed({
      health: run.health?.health ?? "insufficient_data",
      trend: run.activityTrend?.trend ?? "insufficient_data",
      score: run.health?.score,
      topRecommendation: top,
      periodDays: run.periodDays,
    });
    return { type: 4, data: { flags: 64, content: embed.content, components: embed.components } };
  }

  return async function handleInteraction(interaction: Interaction): Promise<EphemeralResponse> {
    // Handle analyzer button interactions (type 3) before auth check for custom_id routing
    const customId = (interaction as unknown as { data?: { custom_id?: string } }).data?.custom_id ?? "";
    if ((interaction.type === 3 || interaction.type === 4) && customId.startsWith("analyzer:")) {
      const view = customId.replace("analyzer:", "");
      const guildIdBtn = interaction.guild_id ?? "";
      if (!guildIdBtn) return ephemeral("Missing guild context.");
      // authorize button user same as slash
      const btnGuildId = await authorize(interaction as unknown as Interaction);
      if (!btnGuildId) return ephemeral("You need Manage Server to view Analyzer.");
      const actor = interaction.member?.user?.id ?? interaction.user?.id ?? "unknown";
      return handleAnalyzer(btnGuildId, actor, view);
    }
    const guildId = await authorize(interaction);
    const discordUserId = interaction.member?.user?.id ?? interaction.user?.id ?? "unknown";
    const username =
      interaction.member?.user?.username ?? interaction.user?.username ?? `user-${discordUserId}`;
    const displayName =
      interaction.member?.user?.global_name ?? interaction.user?.global_name ?? username;
    if (guildId && discordUserId !== "unknown") {
      try {
        const perms = BigInt(interaction.member?.permissions ?? "0");
        await deps.stores.guildManagers.upsert({
          guildId,
          discordUserId,
          username,
          displayName,
          role: (perms & ADMINISTRATOR) !== 0n ? "owner" : "manager",
        });
      } catch {
        // manager tracking must never block command execution
      }
    }
    if (!guildId) {
      return ephemeral("You need to be the server owner or have Manage Server permission to use Rukki.");
    }
    const command = interaction.data.options?.[0]?.name ?? interaction.data.name ?? "";
    const opts = optionMap(interaction);

    if (interaction.type === 5 || interaction.data.custom_id === AD_MODAL_TEXT_CUSTOM_ID) {
      const text = modalAdValue(interaction);
      if (!text || text.trim().length === 0) {
        return ephemeral("The popup came back empty — run /rukki ad and click the button again.");
      }
      return handleAd({ ad: text, action: "__auto__" }, guildId, discordUserId, username);
    }

    switch (command) {
      case "set":
        return handleSetChannel(opts, guildId, discordUserId);
      case "schedule":
        return handleSchedule(opts, guildId, discordUserId);
      case "ad":
        return handleAd(opts, guildId, discordUserId, username);
      case "usage":
        return handleUsage(guildId);
      case "upgrade":
        return handleUpgrade();
      case "analyzer":
        return handleAnalyzer(guildId, discordUserId, "overview");
      default:
        return ephemeral("Unknown command.");
    }
  };
}
