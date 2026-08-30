import { DISCORD_API_BASE, PERMISSIONS, REQUIRED_CHANNEL_PERMISSIONS } from "./oauth.js";
import type { UserGuild } from "./oauth.js";

export type GuildAuthority = "owner" | "manager" | "none";

export function resolveGuildAuthority(guild: Pick<UserGuild, "owner" | "permissions">): GuildAuthority {
  if (guild.owner) return "owner";
  const perms = BigInt(guild.permissions || "0");
  const manages = (perms & PERMISSIONS.ADMINISTRATOR) !== 0n || (perms & PERMISSIONS.MANAGE_GUILD) !== 0n;
  return manages ? "manager" : "none";
}

export function isAuthorizedToManage(authority: GuildAuthority): boolean {
  return authority !== "none";
}

export interface InstallCheckResult {
  installationStatus: "installed" | "missing";
  channelStatus: "ready" | "warning" | "blocked" | "unknown";
  missingPermissions: string[];
}

const PERMISSION_NAMES: Record<string, string> = {
  "1024": "VIEW_CHANNEL",
  "2048": "SEND_MESSAGES",
  "16384": "EMBED_LINKS",
  "65536": "READ_MESSAGE_HISTORY",
};

export function evaluateChannelPermissions(
  botPermissionsInChannel: string,
  requiredBits: bigint = REQUIRED_CHANNEL_PERMISSIONS,
): { status: InstallCheckResult["channelStatus"]; missing: string[] } {
  const have = BigInt(botPermissionsInChannel || "0") | PERMISSIONS.ADMINISTRATOR;
  const missing: string[] = [];
  for (const [bit, name] of Object.entries(PERMISSION_NAMES)) {
    const b = BigInt(bit);
    if ((requiredBits & b) !== 0n && (have & b) === 0n) missing.push(name);
  }
  const status = missing.length === 0 ? "ready" : missing.length >= 2 ? "blocked" : "warning";
  return { status, missing };
}

export interface ChannelPermissionCheck {
  channelStatus: "ready" | "warning" | "blocked" | "unknown";
  missingPermissions: string[];
  channelType: number | null;
}

interface DiscordOverwrite {
  id: string;
  type: number;
  allow: string;
  deny: string;
}

interface DiscordChannelResponse {
  id: string;
  type: number;
  permission_overwrites?: DiscordOverwrite[];
}

interface DiscordGuildRole {
  id: string;
  permissions: string;
}

interface DiscordBotMember {
  roles: string[];
}
export interface BotChannelPermissionResult extends ChannelPermissionCheck {
  effectivePermissions: string;
}

export async function computeBotChannelPermissions(input: {
  botToken: string;
  guildId: string;
  channelId: string;
}): Promise<BotChannelPermissionResult> {
  const headers = { Authorization: "Bot " + input.botToken };

  const memberRes = await fetch(DISCORD_API_BASE + "/users/@me/guilds/" + input.guildId + "/member", { headers });
  if (!memberRes.ok) {
    return { channelStatus: "unknown", missingPermissions: [], channelType: null, effectivePermissions: "0" };
  }
  const member = (await memberRes.json()) as DiscordBotMember;

  const rolesRes = await fetch(DISCORD_API_BASE + "/guilds/" + input.guildId + "/roles", { headers });
  if (!rolesRes.ok) {
    return { channelStatus: "unknown", missingPermissions: [], channelType: null, effectivePermissions: "0" };
  }
  const roles = (await rolesRes.json()) as DiscordGuildRole[];

  const channelRes = await fetch(DISCORD_API_BASE + "/channels/" + input.channelId, { headers });
  if (!channelRes.ok) {
    const status = channelRes.status === 403 || channelRes.status === 404 ? "blocked" : "unknown";
    return {
      channelStatus: status,
      missingPermissions: status === "blocked" ? ["VIEW_CHANNEL"] : [],
      channelType: null,
      effectivePermissions: "0",
    };
  }
  const channel = (await channelRes.json()) as DiscordChannelResponse;
  if (channel.type !== 0) {
    return { channelStatus: "blocked", missingPermissions: ["CHANNEL_MUST_BE_TEXT"], channelType: channel.type, effectivePermissions: "0" };
  }

  const everyone = roles.find((r) => r.id === input.guildId);
  let perms = BigInt(everyone?.permissions ?? "0");
  const roleMap = new Map(roles.map((r) => [r.id, BigInt(r.permissions)]));
  for (const roleId of member.roles) {
    const p = roleMap.get(roleId);
    if (p !== undefined) perms |= p;
  }
  if ((perms & PERMISSIONS.ADMINISTRATOR) !== 0n) {
    return { channelStatus: "ready", missingPermissions: [], channelType: 0, effectivePermissions: PERMISSIONS.ADMINISTRATOR.toString() };
  }

  const overwrites = channel.permission_overwrites ?? [];
  const everyoneOw = overwrites.find((o) => o.id === input.guildId);
  if (everyoneOw) {
    perms = (perms & ~BigInt(everyoneOw.deny)) | BigInt(everyoneOw.allow);
  }
  for (const ow of overwrites) {
    if (ow.type === 0 && member.roles.includes(ow.id)) {
      perms = (perms & ~BigInt(ow.deny)) | BigInt(ow.allow);
    }
  }
  const botMemberOw = overwrites.find((o) => o.type === 1 && o.id !== input.guildId);
  if (botMemberOw) {
    perms = (perms & ~BigInt(botMemberOw.deny)) | BigInt(botMemberOw.allow);
  }

  const evaluation = evaluateChannelPermissions(perms.toString());
  return {
    channelStatus: evaluation.status,
    missingPermissions: evaluation.missing,
    channelType: 0,
    effectivePermissions: perms.toString(),
  };
}
