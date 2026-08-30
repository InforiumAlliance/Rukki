import { randomBytes, createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  buildAuthorizeUrl,
  buildBotInviteUrl,
  exchangeCode,
  fetchCurrentUser,
  fetchUserGuilds,
  resolveGuildAuthority,
  type UserGuild,
} from "@rukki/discord-adapter";
import type { SessionManager } from "./session.js";

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  botToken: string | null;
  applicationId: string | null;
  appBaseUrl: string;
}

interface PendingState {
  state: string;
  codeVerifier: string;
  createdAt: number;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  cfg: OAuthConfig,
  sessions: SessionManager | null,
): void {
  const pendingStates = new Map<string, PendingState>();

  app.get("/auth/discord", async (request, reply) => {
    if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri) {
      return reply.code(503).send({ error: "oauth_not_configured", hint: "Fill DISCORD_OAUTH_* in .env" });
    }
    if (!sessions) {
      return reply.code(503).send({ error: "session_secret_missing", hint: "Set SESSION_SECRET (64+ chars) in .env" });
    }
    const nonce = randomBytes(16).toString("hex");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

    pendingStates.set(nonce, { state: nonce, codeVerifier, createdAt: Date.now() });

    const url = buildAuthorizeUrl({
      clientId: cfg.clientId,
      redirectUri: cfg.redirectUri,
      state: nonce,
      codeChallenge,
    });
    return reply.header("Set-Cookie", `rukki_oauth_state=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`).redirect(url);
  });

  app.get("/auth/discord/callback", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const { code, state } = query;

    if (!code || !state) {
      return reply.code(400).send({ error: "discord_authorization_denied" });
    }
    const pending = pendingStates.get(state);
    if (
      !pending ||
      pending.createdAt < Date.now() - 10 * 60 * 1000
    ) {
      return reply.code(400).send({ error: "state_mismatch" });
    }
    pendingStates.delete(state);

    try {
      if (!sessions) return reply.code(503).send({ error: "session_secret_missing" });
      const tokens = await exchangeCode({
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        redirectUri: cfg.redirectUri,
        code,
      });
      const user = await fetchCurrentUser(tokens.access_token);
      const session = sessions.create({
        userId: `usr_${user.id}`,
        discordUserId: user.id,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
      });

      return reply
        .header("Set-Cookie", sessions.serializeCookie(session.sessionId))
        .redirect(`${cfg.appBaseUrl}/dashboard`);
    } catch {
      return reply.code(502).send({ error: "provider_unavailable" });
    }
  });

  app.get("/auth/logout", async (request, reply) => {
    if (!sessions) return reply.code(503).send({ error: "session_secret_missing" });
    const session = sessions.verifyCookie(request.headers.cookie);
    if (session) sessions.revoke(session.sessionId);
    return reply.header("Set-Cookie", "rukki_session=; Path=/; Max-Age=0").code(204).send();
  });

  app.get("/api/guilds", async (request, reply) => {
    if (!sessions) return reply.code(503).send({ error: "session_secret_missing" });
    const session = sessions.verifyCookie(request.headers.cookie);
    if (!session) return reply.code(401).send({ error: "session_expired" });

    const guilds: UserGuild[] = await fetchUserGuilds(session.accessToken);
    const manageable = guilds
      .map((g) => ({ id: g.id, name: g.name, icon: g.icon, authority: resolveGuildAuthority(g) }))
      .filter((g) => g.authority !== "none");
    return { guilds: manageable };
  });

  app.get("/api/install-url/:guildId", async (request, reply) => {
    if (!cfg.applicationId) return reply.code(503).send({ error: "bot_not_configured" });
    const { guildId } = request.params as { guildId: string };
    return {
      inviteUrl: buildBotInviteUrl({ clientId: cfg.applicationId, guildId }),
    };
  });
}
