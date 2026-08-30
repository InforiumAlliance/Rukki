import type { FastifyInstance } from "fastify";
import {
  AdService,
  EntitlementService,
  GuildConfigService,
  QuotaService,
  runPartnershipsNow,
  ScheduleService,
  discordAdPoster,
  type AdPoster,
  type AppStores,
  type DomainEventCollector,
  type PartnershipRunResult,
} from "@rukki/core";
import { PLANS, type PlanId } from "@rukki/shared";

export function registerAdminRoutes(
  app: FastifyInstance,
  stores: AppStores,
  events: DomainEventCollector,
  token: string | null,
  botToken?: string | null,
): void {
  const requireAdmin = (request: { headers: Record<string, unknown> }): boolean =>
    Boolean(token) && request.headers["x-admin-token"] === token;

  const poster: AdPoster | undefined = botToken ? discordAdPoster(botToken) : undefined;

  type RunState =
    | { status: "running" }
    | { status: "done"; result: PartnershipRunResult }
    | { status: "error"; error: string };
  const runStates = new Map<string, RunState>();

  const cycleId = (): string => {
    const now = new Date();
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  };

  const appendAudit = async (action: string, guildId: string, before: unknown, after: unknown, reason: string): Promise<void> => {
    await stores.billing.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "admin",
      action,
      targetType: "guild",
      targetId: guildId,
      before,
      after,
      reason,
      requestId: crypto.randomUUID(),
      ipHashOrRedactedContext: "",
      createdAt: new Date().toISOString(),
    });
  };

  // Cache + batch optimization for 1K scale: was N+1 per guild (quota + entitlement + schedule) -> now 5 queries total
  let metricsCache: { data: unknown; expiresAt: number } | null = null;
  let metricsInflight: Promise<unknown> | null = null;
  const METRICS_TTL_MS = 10_000;
  const invalidateMetrics = () => { metricsCache = null; };

  app.get("/api/admin/metrics", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const now = Date.now();
    if (metricsCache && now < metricsCache.expiresAt) return reply.send(metricsCache.data);
    if (metricsInflight) {
      const data = await metricsInflight;
      return reply.send(data);
    }

    metricsInflight = (async () => {
      const cid = cycleId();
      // Batch fetch: guilds + all schedules + all ledger + all entitlements + stats in parallel (5 queries vs 2N)
      const [guilds, allSchedules, consumptions, jobs, ledgerAll, entAll] = await Promise.all([
        stores.guilds.list(),
        stores.schedules.list(),
        stores.stats.listConsumptions(),
        stores.stats.listJobs(),
        (stores.quotaLedger as unknown as { listAll?: () => Promise<unknown[]> }).listAll
          ? (stores.quotaLedger as unknown as { listAll: () => Promise<unknown[]> }).listAll!()
          : Promise.resolve([] as unknown[]),
        (stores.billing.entitlements as unknown as { listAll?: () => Promise<unknown[]> }).listAll
          ? (stores.billing.entitlements as unknown as { listAll: () => Promise<unknown[]> }).listAll!()
          : Promise.resolve([] as unknown[]),
      ]);

      const useBatch = (ledgerAll as unknown[]).length > 0 || (entAll as unknown[]).length > 0 || guilds.length > 50;
      const scheduleByGuild = new Map(allSchedules.map((s: { guildId: string }) => [s.guildId, s]));

      // Build entitlement map once (batch) — effectiveEntitlement logic needs latest non-expired per guild
      const entByGuild = new Map<string, { allowance: number; planId: string }>();
      if (useBatch && (entAll as unknown[]).length > 0) {
        const byGuild = new Map<string, typeof entAll>();
        for (const snap of entAll as unknown as Array<{ guildId: string; effectiveAt: string; expiresAt: string | null; allowance: number; planId: string }>) {
          const arr = byGuild.get(snap.guildId) ?? [];
          arr.push(snap as never);
          byGuild.set(snap.guildId, arr);
        }
        const nowDate = new Date();
        for (const g of guilds) {
          const snaps = (byGuild.get(g.guildId) ?? []) as Array<{ effectiveAt: string; expiresAt: string | null; allowance: number; planId: string }>;
          const valid = snaps.filter((s) => new Date(s.effectiveAt).getTime() <= nowDate.getTime() && (s.expiresAt === null || new Date(s.expiresAt).getTime() > nowDate.getTime()));
          valid.sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt));
          const latest = valid.at(-1);
          entByGuild.set(g.guildId, latest ? { allowance: latest.allowance, planId: latest.planId } : { allowance: 5, planId: "free" });
        }
      }

      // Group ledger by guild/cycle once for quota summaries
      const ledgerByGuild = new Map<string, Array<{ type: string; status: string; quantity: number; cycleId: string }>>();
      if (useBatch && (ledgerAll as unknown[]).length > 0) {
        for (const e of ledgerAll as unknown as Array<{ guildId: string; type: string; status: string; quantity: number; cycleId: string }>) {
          if (e.cycleId !== cid) continue;
          const arr = ledgerByGuild.get(e.guildId) ?? [];
          arr.push(e);
          ledgerByGuild.set(e.guildId, arr);
        }
      }

      const quota = new QuotaService(stores.quotaLedger);
      const entitlements = new EntitlementService(stores.billing);

      const guildSummaries = await Promise.all(
        guilds.map(async (g) => {
          let ent: { allowance: number; planId: string };
          let s: { consumed: number; reserved: number; remaining: number; allowance: number; credited: number; debited: number; granted: number };
          if (useBatch && entByGuild.has(g.guildId) && ledgerByGuild.size > 0) {
            ent = entByGuild.get(g.guildId)!;
            const entries = ledgerByGuild.get(g.guildId) ?? [];
            let reserved = 0, consumed = 0, credited = 0, debited = 0;
            for (const e of entries) {
              if (e.status === "voided") continue;
              if (e.type === "RESERVATION") reserved += 1;
              else if (e.type === "CONSUMPTION") consumed += 1;
              else if (e.type === "ADMIN_CREDIT") credited += e.quantity;
              else if (e.type === "ADMIN_DEBIT") debited += e.quantity;
            }
            const granted = Math.max(0, ent.allowance + credited - debited);
            const remaining = Math.max(0, granted - consumed - reserved);
            s = { consumed, reserved, remaining, allowance: ent.allowance, credited, debited, granted };
          } else {
            const e = await entitlements.effectiveEntitlement(g.guildId);
            ent = { allowance: e.allowance, planId: e.planId };
            s = await quota.summary(g.guildId, cid, e.allowance);
          }
          const sched = scheduleByGuild.get(g.guildId) as { paused?: boolean | null; nextRunAt?: string | null; timezone?: string | null; days?: number[] | null; localTime?: string | null; count?: number | null } | undefined;
          return {
            guildId: g.guildId,
            name: g.name,
            status: g.status,
            paused: sched?.paused ?? null,
            nextRunAt: sched?.nextRunAt ?? null,
            timezone: sched?.timezone ?? null,
            scheduleDays: sched?.days ?? null,
            scheduleTime: sched?.localTime ?? null,
            scheduleCount: (sched as { count?: number } | null)?.count ?? null,
            consumed: s.consumed,
            reserved: s.reserved,
            remaining: s.remaining,
            allowance: s.allowance,
            credited: s.credited,
            debited: s.debited,
            granted: s.granted,
            planId: ent.planId,
          } as Record<string, unknown>;
        }),
      );

      const consumptionByDay = new Map<string, number>();
      for (const e of consumptions) {
        const day = String(e.createdAt).slice(0, 10);
        consumptionByDay.set(day, (consumptionByDay.get(day) ?? 0) + 1);
      }
      const days: Array<{ day: string; count: number }> = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
        days.push({ day: d.slice(5), count: consumptionByDay.get(d) ?? 0 });
      }

      const queueDepth = jobs.filter((j: { status: string }) => ["queued", "retrying"].includes(j.status)).length;
      const running = jobs.filter((j: { status: string }) => j.status === "running").length;

      const [users, adsCreated, emergencyStop] = await Promise.all([
        stores.stats.countUsers(),
        stores.stats.countAds(),
        stores.stats.getFlag("global_pause"),
      ]);

      return {
        totals: {
          users,
          guilds: guilds.length,
          partnershipsCompleted: consumptions.length,
          adsCreated,
          queueDepth,
          runningJobs: running,
          emergencyStop,
        },
        consumptionTrend: days,
        guilds: guildSummaries,
      };
    })();

    try {
      const data = await metricsInflight;
      metricsCache = { data, expiresAt: Date.now() + METRICS_TTL_MS };
      return reply.send(data);
    } finally {
      metricsInflight = null;
    }
  });

  app.post("/api/admin/emergency/stop-all", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const body = request.body as { enabled?: boolean } | undefined;
    const enable = body?.enabled ?? true;
    await stores.stats.setFlag("global_pause", enable);
    await stores.billing.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "admin",
      action: enable ? "EMERGENCY_STOP_ALL" : "RESUME_ALL",
      targetType: "system",
      targetId: "global",
      before: !enable,
      after: enable,
      reason: "admin_emergency_control",
      requestId: crypto.randomUUID(),
      ipHashOrRedactedContext: "",
      createdAt: new Date().toISOString(),
    });
    events.emit({
      eventType: "ADMIN_ACTION_EXECUTED",
      guildId: null,
      source: "admin",
      payload: { action: enable ? "EMERGENCY_STOP_ALL" : "RESUME_ALL" },
      actorId: "admin",
    });
    invalidateMetrics();
    return { ok: true, emergencyStop: enable };
  });

  app.get("/api/admin/guilds", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    return { guilds: await stores.guilds.list() };
  });

  app.get("/api/admin/audit", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    return { audit: await stores.stats.listAudit(100) };
  });

  app.post("/api/admin/guilds/:guildId/quota-adjustment", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as {
      kind?: "ADMIN_CREDIT" | "ADMIN_DEBIT";
      amount?: number;
      quantity?: number;
      reason?: string;
    };
    const quota = new QuotaService(stores.quotaLedger);
    const amount = Math.trunc(Number(body.amount ?? body.quantity ?? 1));
    if (!Number.isInteger(amount) || amount < 1) {
      return reply.code(400).send({ error: "amount must be a whole number of at least 1" });
    }
    try {
      const entry = await quota.adjustment(
        guildId,
        body.kind ?? "ADMIN_CREDIT",
        cycleId(),
        "admin",
        body.reason ?? "manual adjustment",
        amount,
      );
      const entitlements = new EntitlementService(stores.billing);
      const ent = await entitlements.effectiveEntitlement(guildId);
      const summary = await quota.summary(guildId, cycleId(), ent.allowance);
      await appendAudit(
        body.kind === "ADMIN_DEBIT" ? "QUOTA_DEBITED" : "QUOTA_CREDITED",
        guildId,
        null,
        { amount, kind: body.kind ?? "ADMIN_CREDIT", balance: summary },
        body.reason ?? "manual adjustment",
      );
      events.emit({
        eventType: "ADMIN_ACTION_EXECUTED",
        guildId,
        source: "admin",
        payload: { action: "quota_adjustment", amount },
        actorId: "admin",
      });
      invalidateMetrics();
      return { ok: true, entry, summary };
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "failed" });
    }
  });

  app.post("/api/admin/guilds/:guildId/credits", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { action?: "credit" | "debit"; amount?: number; reason?: string };

    const amount = Math.trunc(Number(body.amount));
    if (!Number.isInteger(amount) || amount < 1 || amount > 1000) {
      return reply.code(400).send({ error: "amount must be a whole number between 1 and 1000" });
    }
    const action = body.action === "debit" ? "debit" : "credit";

    const guild = await stores.guilds.get(guildId);
    if (!guild) return reply.code(404).send({ error: "guild_not_found" });

    const quota = new QuotaService(stores.quotaLedger);
    try {
      const entry = await quota.adjustment(
        guildId,
        action === "credit" ? "ADMIN_CREDIT" : "ADMIN_DEBIT",
        cycleId(),
        "admin",
        body.reason ?? `admin ${action} ${amount} credit(s)`,
        amount,
      );
      const entitlements = new EntitlementService(stores.billing);
      const ent = await entitlements.effectiveEntitlement(guildId);
      const summary = await quota.summary(guildId, cycleId(), ent.allowance);
      await appendAudit(action === "credit" ? "QUOTA_CREDITED" : "QUOTA_DEBITED", guildId, null, { amount, action, balance: summary }, body.reason ?? `admin ${action}`);
      events.emit({
        eventType: "ADMIN_ACTION_EXECUTED",
        guildId,
        source: "admin",
        payload: { action: `credits_${action}`, amount },
        actorId: "admin",
      });
      invalidateMetrics();
      return {
        ok: true,
        guildId,
        action,
        amount,
        applied: entry.quantity,
        balance: {
          allowance: summary.allowance,
          granted: summary.granted,
          used: summary.consumed,
          credited: summary.credited,
          debited: summary.debited,
          reserved: summary.reserved,
          remaining: summary.remaining,
        },
      };
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "failed" });
    }
  });

  app.get("/api/admin/guilds/:guildId/ledger", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const entries = await stores.quotaLedger.listByGuild(guildId);
    const LABELS: Record<string, string> = {
      RESERVATION: "Held for partnership (in flight)",
      CONSUMPTION: "Partnership completed (used)",
      RELEASE: "Reservation released back",
      ADMIN_CREDIT: "Credits added by admin (+)",
      ADMIN_DEBIT: "Credits removed by admin (−)",
      COMPENSATION: "Compensation refunded",
    };
    const rows = entries
      .filter((e) => e.status !== "voided")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((e) => ({
        id: e.ledgerEntryId,
        when: e.createdAt,
        type: e.type,
        label: LABELS[e.type] ?? e.type,
        quantity: e.type === "ADMIN_CREDIT" ? -e.quantity : e.quantity,
        direction: e.type === "ADMIN_CREDIT" || e.type === "RELEASE" || e.type === "COMPENSATION" ? ("in" as const) : ("out" as const),
        status: e.status,
        reason: e.reason,
        partnershipId: e.partnershipId,
        createdBy: e.createdBy,
        cycleId: e.cycleId,
      }));
    return { ledger: rows };
  });

  app.post("/api/admin/guilds/:guildId/partnerships/run", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { count?: number; partnerships?: number };

    const count = Math.trunc(Number(body.count ?? body.partnerships));
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      return reply.code(400).send({ error: "count must be a whole number between 1 and 50" });
    }

    const guild = await stores.guilds.get(guildId);
    if (!guild) return reply.code(404).send({ error: "guild_not_found" });

    const existing = runStates.get(guildId);
    if (existing?.status === "running") {
      return reply.code(409).send({ error: "a run is already in progress for this server" });
    }

    runStates.set(guildId, { status: "running" });
    events.emit({
      eventType: "ADMIN_ACTION_EXECUTED",
      guildId,
      source: "admin",
      payload: { action: "partnerships_run_started", requested: count },
      actorId: "admin",
    });

    void runPartnershipsNow(stores, guildId, count, poster ? { poster } : undefined)
      .then(async (result) => {
        runStates.set(guildId, { status: "done", result });
        await appendAudit("PARTNERSHIPS_RUN_STARTED", guildId, null, result, `admin started ${count} partnership(s)`);
      })
      .catch((e: unknown) => {
        runStates.set(guildId, { status: "error", error: e instanceof Error ? e.message : "run failed" });
      });

    return {
      ok: true,
      message: `Run started for ${count} partnership(s) — ads are being posted both ways. Large ads can take up to a minute.`,
    };
  });

  app.get("/api/admin/guilds/:guildId/partnerships/run-status", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const st = runStates.get(guildId);
    if (!st) return { status: "idle" };
    return st;
  });

  app.get("/api/admin/guilds/:guildId/ad", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const adService = new AdService(stores.ads, events);
    const latest = await adService.latest(guildId);
    if (!latest) return { ad: null };
    return {
      ad: {
        version: latest.version,
        text: `${latest.serverName}\n${latest.description}\n${latest.inviteUrl}`,
      },
    };
  });

  app.post("/api/admin/guilds/:guildId/ad", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { ad?: string };
    const raw = String(body.ad ?? "").trim();
    if (raw.length === 0) return reply.code(400).send({ error: "paste the full ad text" });

    const guild = await stores.guilds.get(guildId);
    if (!guild) return reply.code(404).send({ error: "guild_not_found" });

    let description = raw;
    let inviteUrl = "";
    const inviteMatch = /(?:https?:\/\/)?(?:www\.)?discord\.gg\/[\w-]+/i.exec(description);
    if (inviteMatch?.[0]) {
      inviteUrl = inviteMatch[0].startsWith("http") ? inviteMatch[0] : `https://${inviteMatch[0]}`;
      description = description.replace(inviteMatch[0], "").trim();
    }
    if (!inviteUrl) {
      return reply.code(400).send({ error: "no discord.gg invite link found in the ad text" });
    }

    const cleanedLines = description.split("\n").map((l) => l.replace(/[*_~`]/g, "").trim());
    const titleIndex = cleanedLines.findIndex((l) => l.length >= 3);
    const serverName = titleIndex >= 0 ? cleanedLines[titleIndex]!.slice(0, 80) : "My Server";
    if (titleIndex >= 0) {
      const titleLine = description.split("\n")[titleIndex]!;
      description = description
        .split("\n")
        .filter((l, i) => i !== titleIndex && l.trim() !== titleLine.trim())
        .join("\n")
        .trim();
    }
    if (description.length === 0) description = serverName;

    const adService = new AdService(stores.ads, events);
    try {
      const existing = await adService.latest(guildId);
      const input = { serverName, description, category: "community", inviteUrl };
      const result = existing
        ? await adService.edit(guildId, "admin", existing.adVersionId, input, "admin")
        : await adService.create(guildId, "admin", input, "admin");
      await appendAudit("AD_SAVED_BY_ADMIN", guildId, existing?.version ?? null, result.doc.version, "admin pasted ad text");
      return { ok: true, version: result.doc.version, warnings: result.warnings };
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "failed to save ad" });
    }
  });

  app.post("/api/admin/reset/partnerships", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const cleared = await stores.stats.resetUsageLedger();
    await stores.billing.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "admin",
      action: "RESET_PARTNERSHIP_DATA",
      targetType: "system",
      targetId: "usage_ledger",
      before: { ledgerEntries: cleared },
      after: { ledgerEntries: 0 },
      reason: "admin reset completed partnerships and usage limits",
      requestId: crypto.randomUUID(),
      ipHashOrRedactedContext: "",
      createdAt: new Date().toISOString(),
    });
    events.emit({
      eventType: "ADMIN_ACTION_EXECUTED",
      guildId: null,
      source: "admin",
      payload: { action: "reset_partnership_data", cleared },
      actorId: "admin",
    });
    invalidateMetrics();
    return {
      ok: true,
      cleared,
      note: "All usage counters and credit history were wiped. Servers, users, and ads are untouched.",
    };
  });

  app.post("/api/admin/guilds/:guildId/allowance", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { amount?: number; reason?: string };

    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount < 0 || amount > 1000) {
      return reply.code(400).send({ error: "amount must be an integer between 0 and 1000" });
    }

    const guild = await stores.guilds.get(guildId);
    if (!guild) return reply.code(404).send({ error: "guild_not_found" });

    const entitlements = new EntitlementService(stores.billing);
    const current = await entitlements.effectiveEntitlement(guildId);

    const snapshot = {
      snapshotId: `snap_${crypto.randomUUID()}`,
      guildId,
      planId: current.planId,
      allowance: amount,
      aiEnabled: current.aiEnabled,
      billingInterval: null,
      source: "admin_grant" as const,
      effectiveAt: new Date().toISOString(),
      expiresAt: null,
      reason: body.reason ?? `admin set partnership target to ${amount}`,
    };
    await stores.billing.entitlements.save(snapshot);
    await stores.billing.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "admin",
      action: "SET_PARTNERSHIP_TARGET",
      targetType: "guild",
      targetId: guildId,
      before: current.allowance,
      after: amount,
      reason: snapshot.reason,
      requestId: crypto.randomUUID(),
      ipHashOrRedactedContext: "",
      createdAt: new Date().toISOString(),
    });

    invalidateMetrics();
    return { ok: true, guildId, allowance: amount, previous: current.allowance };
  });

  app.post("/api/admin/guilds/:guildId/plan", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    const body = request.body as { planId?: string; reason?: string };

    const planId = String(body.planId ?? "").trim().toLowerCase() as PlanId;
    if (!["free", "basic", "pro", "max"].includes(planId)) {
      return reply.code(400).send({ error: "planId must be one of: free, basic, pro, max" });
    }
    const plan = PLANS[planId];

    const guild = await stores.guilds.get(guildId);
    if (!guild) return reply.code(404).send({ error: "guild_not_found" });

    const entitlements = new EntitlementService(stores.billing);
    const current = await entitlements.effectiveEntitlement(guildId);

    const snapshot = {
      snapshotId: `snap_${crypto.randomUUID()}`,
      guildId,
      planId,
      allowance: plan.monthlyAllowance,
      aiEnabled: plan.aiEnabled,
      billingInterval: null,
      source: "admin_grant" as const,
      effectiveAt: new Date().toISOString(),
      expiresAt: null,
      reason: body.reason ?? `admin set plan to ${planId} (${plan.displayName})`,
    };
    await stores.billing.entitlements.save(snapshot);

    const quota = new QuotaService(stores.quotaLedger);
    const balance = await quota.summary(guildId, cycleId(), plan.monthlyAllowance);

    const configService = new GuildConfigService(stores.configs, events);
    const existing = await stores.configs.get(guildId);
    if (existing) {
      const requestedPing = existing.pingMode;
      const allowed = plan.allowedPingModes.includes(requestedPing as (typeof plan.allowedPingModes)[number]);
      if (!allowed) {
        await configService.update(guildId, planId, "admin", {
          partnershipChannelId: existing.partnershipChannelId,
          pingMode: "none",
          allowedPingRoleId: null,
          timezone: existing.timezone,
          quietHours: existing.quietHours,
          automationEnabled: existing.automationEnabled,
          dataCollectionEnabled: existing.dataCollectionEnabled,
          excludedChannelIds: existing.excludedChannelIds,
        });
      }
    }

    await stores.billing.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "admin",
      action: "SET_PLAN",
      targetType: "guild",
      targetId: guildId,
      before: { planId: current.planId, allowance: current.allowance, aiEnabled: current.aiEnabled },
      after: { planId, allowance: plan.monthlyAllowance, aiEnabled: plan.aiEnabled },
      reason: snapshot.reason,
      requestId: crypto.randomUUID(),
      ipHashOrRedactedContext: "",
      createdAt: new Date().toISOString(),
    });
    events.emit({
      eventType: "ADMIN_ACTION_EXECUTED",
      guildId,
      source: "admin",
      payload: { action: "set_plan", planId, allowance: plan.monthlyAllowance, aiEnabled: plan.aiEnabled },
      actorId: "admin",
    });

    invalidateMetrics();
    return {
      ok: true,
      guildId,
      planId,
      planName: plan.displayName,
      allowance: plan.monthlyAllowance,
      aiEnabled: plan.aiEnabled,
      previous: { planId: current.planId, allowance: current.allowance },
      balance: { remaining: balance.remaining, granted: balance.granted, allowance: balance.allowance },
    };
  });

  app.post("/api/admin/guilds/:guildId/pause", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    try {
      await new ScheduleService(stores.schedules, events).setPaused(guildId, "admin", true);
      invalidateMetrics();
      return { ok: true, paused: true };
    } catch {
      return reply.code(404).send({ error: "schedule_not_configured" });
    }
  });

  app.post("/api/admin/guilds/:guildId/resume", async (request, reply) => {
    if (!requireAdmin(request)) return reply.code(401).send({ error: "admin_auth_required" });
    const { guildId } = request.params as { guildId: string };
    try {
      await new ScheduleService(stores.schedules, events).setPaused(guildId, "admin", false);
      invalidateMetrics();
      return { ok: true, paused: false };
    } catch {
      return reply.code(404).send({ error: "schedule_not_configured" });
    }
  });
}
