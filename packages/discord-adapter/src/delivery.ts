import type { AdVersion } from "@rukki/shared";
import { sanitizeAdContent, containsPingingMention } from "./sanitize.js";
import { renderAdLayout } from "./messages.js";
import { buildAllowedMentions, type MentionPermissionContext } from "./mentions.js";
import { UnauthorizedMentionError } from "./mentions.js";

export interface RenderedMessage {
  embed: { title: string; description: string; url?: string };
  allowedMentions: { parse: string[]; roles: string[] };
  warnings: string[];
}

export function renderAdMessage(
  ad: Pick<AdVersion, "serverName" | "description" | "inviteUrl" | "cta">,
  ctx: MentionPermissionContext,
): RenderedMessage {
  const desc = sanitizeAdContent(ad.description);
  if (containsPingingMention(desc.text)) {
    throw new UnauthorizedMentionError("Sanitized ad still contains pingable mention - refusing delivery");
  }

  const allowedMentions = buildAllowedMentions(
    ctx.pingMode === "role" && ctx.allowedPingRoleId
      ? { roleIds: [ctx.allowedPingRoleId] }
      : {},
  );
  void ctx;

  return {
    embed: {
      title: ad.serverName,
      description: renderAdLayout({
        serverName: ad.serverName,
        description: desc.text,
        inviteUrl: ad.inviteUrl,
        cta: ad.cta || null,
      }),
      url: ad.inviteUrl,
    },
    allowedMentions,
    warnings: [
      ...(desc.removedMassMentions > 0 ? [`${desc.removedMassMentions} mass mention(s) neutralized at render`] : []),
    ],
  };
}

export interface PostResult {
  messageId: string;
}

export interface MessagePoster {
  post(guildId: string, channelId: string, message: RenderedMessage): Promise<PostResult>;
  fetchRateLimitHint(): { retryAfterMs: number | null; isGlobal: boolean };
}

export class GuildConcurrencyLimiter {
  private active = new Map<string, number>();
  private waiters = new Map<string, Array<() => void>>();

  constructor(private readonly maxPerGuild = 2) {}

  async acquire<T>(guildId: string, fn: () => Promise<T>): Promise<T> {
    await this.waitForSlot(guildId);
    this.active.set(guildId, (this.active.get(guildId) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (this.active.get(guildId) ?? 1) - 1;
      this.active.set(guildId, Math.max(0, n));
      this.releaseWaiters(guildId);
    }
  }

  private waitForSlot(guildId: string): Promise<void> {
    const count = this.active.get(guildId) ?? 0;
    if (count < this.maxPerGuild) return Promise.resolve();
    return new Promise((resolve) => {
      const q = this.waiters.get(guildId) ?? [];
      q.push(resolve);
      this.waiters.set(guildId, q);
    });
  }

  private releaseWaiters(guildId: string): void {
    const count = this.active.get(guildId) ?? 0;
    if (count >= this.maxPerGuild) return;
    const q = this.waiters.get(guildId) ?? [];
    const next = q.shift();
    this.waiters.set(guildId, q);
    next?.();
  }
}
