import type { FastifyInstance } from "fastify";
import {
  AdService,
  type AppStores,
  type DomainEventCollector,
  GuildConfigService,
  MatchingRulesService,
  QuotaService,
  ScheduleService,
} from "@rukki/core";
import { PLANS, type PlanId } from "@rukki/shared";

export interface SessionLike {
  userId: string;
}

export interface SessionLookup {
  lookup(cookieHeader: string | undefined): SessionLike | null;
}

export interface ConfigRouteDeps {
  stores: AppStores;
  events: DomainEventCollector;
  sessions: SessionLookup | null;
}

async function requireGuildAccess(
  deps: ConfigRouteDeps,
  cookie: string | undefined,
  guildId: string,
): Promise<{ userId: string } | null> {
  if (!deps.sessions) return null;
  const session = deps.sessions.lookup(cookie);
  if (!session) return null;
  const role = await deps.stores.members.getRole(guildId, session.userId);
  return role ? { userId: session.userId } : null;
}

function planForGuild(_guildId: string): PlanId {
  return "free";
}

function guard(err: unknown): string {
  return err instanceof Error ? err.message : "invalid request";
}

export function registerConfigRoutes(app: FastifyInstance, deps: ConfigRouteDeps): void {
  const configService = new GuildConfigService(deps.stores.configs, deps.events);
  const rulesService = new MatchingRulesService(deps.stores.rules, deps.events);
  const scheduleService = new ScheduleService(deps.stores.schedules, deps.events);
  const adService = new AdService(deps.stores.ads, deps.events);

  app.addHook("onResponse", async () => {
    for (const event of deps.events.drain()) {
      app.log.info({ auditEvent: event.eventType, guildId: event.guildId }, "AUDIT");
    }
  });

  app.get("/api/guilds/:guildId/config", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    return { config: await configService.get(guildId) };
  });

  app.put("/api/guilds/:guildId/config", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    try {
      const doc = await configService.update(guildId, planForGuild(guildId), auth.userId, request.body as never);
      return { config: doc };
    } catch (e) {
      return reply.code(400).send({ error: guard(e) });
    }
  });

  app.get("/api/guilds/:guildId/ads", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    return { latest: await adService.latest(guildId) };
  });

  app.post("/api/guilds/:guildId/ads", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    try {
      const body = request.body as { ad?: never; editOf?: string | null; actorUsername?: string | null };
      const result = body.editOf
        ? await adService.edit(guildId, auth.userId, body.editOf, body.ad as never, body.actorUsername)
        : await adService.create(guildId, auth.userId, body.ad as never, body.actorUsername);
      return { adVersion: result.doc, warnings: result.warnings };
    } catch (e) {
      return reply.code(400).send({ error: guard(e) });
    }
  });

  app.post("/api/guilds/:guildId/ads/preview", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    const body = request.body as { ad?: never };
    return { preview: await adService.preview(body.ad ?? ({} as never)) };
  });

  app.get("/api/guilds/:guildId/rules", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    return { rules: await rulesService.get(guildId) };
  });

  app.patch("/api/guilds/:guildId/rules", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    try {
      return { rules: await rulesService.update(guildId, auth.userId, request.body) };
    } catch (e) {
      return reply.code(400).send({ error: guard(e) });
    }
  });

  app.get("/api/guilds/:guildId/schedule", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    return { schedule: await scheduleService.get(guildId) };
  });

  app.put("/api/guilds/:guildId/schedule", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    try {
      return { schedule: await scheduleService.update(guildId, auth.userId, request.body as never) };
    } catch (e) {
      return reply.code(400).send({ error: guard(e) });
    }
  });

  app.post("/api/guilds/:guildId/schedule/pause", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    try {
      const body = request.body as { paused?: boolean };
      return { schedule: await scheduleService.setPaused(guildId, auth.userId, body.paused ?? true) };
    } catch (e) {
      return reply.code(400).send({ error: guard(e) });
    }
  });

  const quotaService = new QuotaService(deps.stores.quotaLedger);
  const cycleId = (): string => {
    const now = new Date();
    return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  };

  app.get("/api/guilds/:guildId/usage", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    const plan = PLANS[planForGuild(guildId)];
    const summary = await quotaService.summary(guildId, cycleId(), plan.monthlyAllowance);
    return { plan: plan.planId, ...summary };
  });

  app.get("/api/guilds/:guildId/usage/ledger", async (request, reply) => {
    const { guildId } = request.params as { guildId: string };
    const auth = await requireGuildAccess(deps, request.headers.cookie, guildId);
    if (!auth) return reply.code(401).send({ error: "unauthorized" });
    const entries = await deps.stores.quotaLedger.listByGuild(guildId);
    return { ledger: entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
  });
}
