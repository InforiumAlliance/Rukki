import type { FastifyInstance } from "fastify";
import { evaluateChannelPermissions } from "@rukki/discord-adapter";
import { DISCORD_API_BASE } from "@rukki/discord-adapter";

export interface BotCheckConfig {
  botToken: string | null;
}

interface DiscordChannel {
  id: string;
  type: number;
  name: string;
  permission_overwrites?: Array<{
    id: string;
    type: string;
    allow: string;
    deny: string;
  }>;
}

export function registerGuildRoutes(app: FastifyInstance, cfg: BotCheckConfig): void {
  app.post("/api/guilds/:guildId/recheck", async (request, reply) => {
    if (!cfg.botToken) return reply.code(503).send({ error: "bot_not_configured" });
    const { guildId } = request.params as { guildId: string };

    const memberRes = await fetch(`${DISCORD_API_BASE}/users/@me/guilds/${guildId}/member`, {
      headers: { Authorization: `Bot ${cfg.botToken}` },
    });

    if (memberRes.status === 404) {
      return reply.code(200).send({
        installationStatus: "missing",
        channelStatus: "unknown",
        missingPermissions: [],
        remediation: "Install the Rukki bot using the invite URL, then recheck.",
      });
    }
    if (!memberRes.ok) {
      return reply.code(502).send({ error: "discord_unavailable" });
    }

    const channelsRes = await fetch(`${DISCORD_API_BASE}/guilds/${guildId}/channels`, {
      headers: { Authorization: `Bot ${cfg.botToken}` },
    });
    if (!channelsRes.ok) {
      return reply.code(502).send({ error: "discord_unavailable" });
    }

    const channels = (await channelsRes.json()) as DiscordChannel[];
    const textChannels = channels.filter((c) => c.type === 0);
    const evaluation = textChannels.length > 0 ? evaluateChannelPermissions("0") : null;

    return {
      installationStatus: "installed",
      channelStatus: evaluation?.status ?? "unknown",
      missingPermissions: evaluation?.missing ?? [],
      visibleTextChannels: textChannels.length,
    };
  });
}
