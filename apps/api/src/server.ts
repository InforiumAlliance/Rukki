import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { DomainEventCollector, InMemoryStores, type AppStores } from "@rukki/core";
import { SessionManager } from "./session.js";
import { registerAuthRoutes, type OAuthConfig } from "./routesAuth.js";
import { registerGuildRoutes } from "./routesGuilds.js";
import { registerConfigRoutes } from "./routesConfig.js";
import { registerBillingRoutes } from "./routesBilling.js";
import { registerAdminRoutes } from "./routesAdmin.js";
import { registerAnalyzerRoutes } from "./routesAnalyzer.js";
import { getDb } from "./firebase.js";

export interface BuildOptions {
  logger?: boolean;
  oauth?: OAuthConfig;
  botToken?: string | null;
  sessionSecret?: string;
  stores?: AppStores;
}

export async function buildApp(opts: BuildOptions = {}): Promise<FastifyInstance> {
  const logger = opts.logger ?? true;
  const app = Fastify({
    logger: logger
      ? {
          level: process.env.LOG_LEVEL ?? "info",
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.cookie",
              "*.botToken",
              "*.razorpayKeySecret",
              "*.webhookSecret",
              "*.clientSecret",
            ],
            censor: "[REDACTED]",
          },
        }
      : false,
    genReqId: () => randomUUID(),
    trustProxy: true,
  });

  app.get("/health", async () => {
    const db = getDb();
    return {
      status: "ok",
      service: "rukki-api",
      firebase: db ? "connected" : "not_configured",
      ts: Date.now(),
    };
  });

  const sessions = opts.sessionSecret && opts.sessionSecret.length >= 32
    ? new SessionManager(opts.sessionSecret)
    : null;
  registerAuthRoutes(app, opts.oauth ?? {
    clientId: "",
    clientSecret: "",
    redirectUri: "",
    botToken: null,
    applicationId: null,
    appBaseUrl: "http://localhost:8080",
  }, sessions);
  registerGuildRoutes(app, { botToken: opts.botToken ?? null });

  const stores = opts.stores ?? new InMemoryStores();
  const events = new DomainEventCollector();
  registerConfigRoutes(app, {
    stores,
    events,
    sessions: sessions ? { lookup: (c) => sessions.verifyCookie(c) } : null,
  });
  registerBillingRoutes(app, {
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? null,
    keyId: process.env.RAZORPAY_KEY_ID ?? null,
    billing: stores.billing,
  });
  registerAdminRoutes(app, stores, events, process.env.ADMIN_API_TOKEN ?? null, opts.botToken ?? null);
  registerAnalyzerRoutes(app, { stores, adminToken: process.env.ADMIN_API_TOKEN ?? null });

  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (req, body: string, done) => {
      (req as unknown as { rawBody?: string }).rawBody = body;
      try {
        done(null, JSON.parse(body));
      } catch (e) {
        done(e as Error, undefined);
      }
    },
  );

  type RukkiHandle = { stores: AppStores; events: DomainEventCollector; sessions: SessionManager | null };
  (app as unknown as { rukki: RukkiHandle }).rukki = { stores, events, sessions };

  registerStaticSites(app);

  return app;
}

function resolveAdminOut(): string | null {
  const candidates = [
    process.env.ADMIN_OUT_DIR ? resolve(process.cwd(), process.env.ADMIN_OUT_DIR) : null,
    resolve(process.cwd(), "apps/admin/out"),
    resolve(process.cwd(), "../admin/out"),
    resolve(process.cwd(), "../../apps/admin/out"),
    resolve(dirname(fileURLToPath(import.meta.url)), "../../admin/out"),
    resolve("/opt/render/project/src/apps/admin/out"),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function registerStaticSites(app: FastifyInstance): void {
  app.get("/", async (_req, reply) => reply.redirect("/admin/"));

  const adminOut = resolveAdminOut();
  if (adminOut && existsSync(adminOut)) {
    app.log.info({ adminOut }, "serving admin static");
    void app.register(fastifyStatic, { root: adminOut, prefix: "/admin/", index: ["index.html"] });
    // Next export with basePath/assetPrefix bug: page chunk is requested at /_next/... without /admin prefix
    // Serve it as fallback from the same out/_next dir
    void app.register(fastifyStatic, { root: resolve(adminOut, "_next"), prefix: "/_next/", decorateReply: false });
    app.setNotFoundHandler((request, reply) => {
      const wantsHtml = !(request.url.startsWith("/api") || request.url.startsWith("/auth") || request.url.startsWith("/webhooks") || request.url.startsWith("/_next"));
      if (wantsHtml && request.method === "GET" && !request.url.startsWith("/admin")) {
        return reply.redirect("/admin/");
      }
      if (wantsHtml && request.method === "GET") {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "not_found" });
    });
  } else {
    app.log.warn({ tried: [process.env.ADMIN_OUT_DIR, process.cwd()], adminOut }, "admin static not found - /admin/ will 404");
  }
}

export function loadApiEnv(env: NodeJS.ProcessEnv = process.env): Required<Pick<BuildOptions, "oauth" | "botToken" | "sessionSecret">> & { port: number } {
  return {
    oauth: {
      clientId: env.DISCORD_OAUTH_CLIENT_ID ?? "",
      clientSecret: env.DISCORD_OAUTH_CLIENT_SECRET ?? "",
      redirectUri: env.DISCORD_OAUTH_REDIRECT_URI ?? "",
      botToken: env.DISCORD_BOT_TOKEN ?? null,
      applicationId: env.DISCORD_APPLICATION_ID ?? null,
      appBaseUrl: env.APP_BASE_URL ?? "http://localhost:8080",
    },
    botToken: env.DISCORD_BOT_TOKEN || null,
    sessionSecret: env.SESSION_SECRET ?? "",
    port: Number.parseInt(env.PORT ?? "8080", 10),
  };
}
