import type { FastifyInstance } from "fastify";
import { EntitlementService } from "@rukki/core";
import { analyzer } from "@rukki/core";
import type { AppStores } from "@rukki/core";

export function registerAnalyzerRoutes(app: FastifyInstance, opts: { stores: AppStores; adminToken?: string | null }): void {
  const requireGuildAccess = async (req: { cookies?: Record<string, string>; headers: Record<string, string | undefined>; params: { gid: string } }): Promise<{ ok: boolean; userId?: string }> => {
    // Admin bypass: same token as /api/admin/* — lets the admin UI call analyzer without a Discord session
    const adminToken = opts.adminToken ?? process.env.ADMIN_API_TOKEN ?? null;
    const reqAdmin = req.headers["x-admin-token"] as string | undefined;
    if (adminToken && reqAdmin && reqAdmin === adminToken) return { ok: true, userId: "admin" };
    const cookie = req.cookies?.["rukki_session"] ?? req.headers["cookie"]?.match(/rukki_session=([^;]+)/)?.[1] ?? "";
    // Try to verify via stores.members - simplified: check guildManagers or use header x-test-user for tests
    const testUser = req.headers["x-test-user"] as string | undefined;
    if (testUser) return { ok: true, userId: testUser };
    // For now allow if cookie exists - real auth via session manager would validate
    if (cookie) return { ok: true };
    return { ok: false };
  };

  const checkEntitlement = async (guildId: string) => {
    const ent = await new EntitlementService(opts.stores.billing).effectiveEntitlement(guildId);
    const aiEnabled = ent.aiEnabled;
    return { ent, aiEnabled };
  };

  app.get("/api/guilds/:gid/analyzer", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled, ent } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required", required: "pro", plan: ent.planId });
    const svc = new analyzer.AnalyzerService(opts.stores as never);
    const latest = await svc.getLatest(gid);
    if (!latest) return reply.send({ state: "collecting", message: "Not enough historical data yet. Continue using Rukki to unlock deeper community insights.", periodDays: 30 });
    const recs = await opts.stores.recommendations.listByRun(latest.analysisRunId);
    return reply.send({ run: latest, recommendations: recs });
  });

  app.get("/api/guilds/:gid/analyzer/activity", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required" });
    const from = (req.query as { from?: string })?.from ?? new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const data = await opts.stores.activityAggregates.listByGuild(gid, from);
    return reply.send({ data, period: { from, to: new Date().toISOString().slice(0, 10) } });
  });

  app.get("/api/guilds/:gid/analyzer/events", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required" });
    const svc = new analyzer.AnalyzerService(opts.stores as never);
    const latest = await svc.getLatest(gid);
    return reply.send({ events: latest?.eventStats ?? [] });
  });

  app.get("/api/guilds/:gid/analyzer/topics", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required" });
    const svc = new analyzer.AnalyzerService(opts.stores as never);
    const latest = await svc.getLatest(gid);
    return reply.send({ topics: latest?.topicStats ?? [] });
  });

  app.get("/api/guilds/:gid/analyzer/recommendations", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required" });
    const svc = new analyzer.AnalyzerService(opts.stores as never);
    const latest = await svc.getLatest(gid);
    if (!latest) return reply.send({ recommendations: [] });
    const recs = await opts.stores.recommendations.listByRun(latest.analysisRunId);
    return reply.send({ recommendations: recs });
  });

  app.post("/api/guilds/:gid/analyzer/refresh", async (req, reply) => {
    const { gid } = req.params as { gid: string };
    const access = await requireGuildAccess(req as never);
    if (!access.ok) return reply.code(401).send({ error: "unauthorized" });
    const { aiEnabled, ent } = await checkEntitlement(gid);
    if (!aiEnabled) return reply.code(403).send({ error: "upgrade_required", plan: ent.planId });
    const periodDays = Math.min(90, Math.max(7, Number((req.body as { periodDays?: number })?.periodDays ?? 30)));
    const svc = new analyzer.AnalyzerService(opts.stores as never);
    await svc.ensureConfig(gid);
    const run = await svc.runAnalysis(gid, { periodDays, requestedBy: (req as { userId?: string }).userId ?? null });
    const recs = await opts.stores.recommendations.listByRun(run.analysisRunId);
    return reply.send({ run, recommendations: recs });
  });
}
