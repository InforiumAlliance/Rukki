import type { HardFilterResult, ServerMatchingProfile } from "./types.js";

export function hardCompatible(
  seeker: ServerMatchingProfile,
  candidate: ServerMatchingProfile,
): HardFilterResult {
  if (!candidate.optedIn) return { pass: false, reason: "not_opted_in" };
  if (candidate.suspended) return { pass: false, reason: "suspended" };
  if (candidate.blocked) return { pass: false, reason: "blocked" };

  if (!candidate.hasBotInstall) return { pass: false, reason: "no_bot_install" };
  if (!candidate.channelValid) return { pass: false, reason: "channel_invalid" };
  if (!candidate.permissionsValid) return { pass: false, reason: "permissions_invalid" };
  if (!candidate.quotaAvailable) return { pass: false, reason: "quota_unavailable" };
  if (!candidate.adReady) return { pass: false, reason: "ad_not_ready" };
  if (!candidate.moderationApproved) return { pass: false, reason: "moderation_not_approved" };

  const nsfwIncompatible =
    seeker.nsfwPolicy === "exclude" && candidate.categories.some((c) => c.startsWith("nsfw:"));
  if (nsfwIncompatible) return { pass: false, reason: "nsfw_incompatible" };

  const network = new Set([seeker.ownerDiscordUserId, ...seeker.networkGuildIds]);
  if (network.has(candidate.ownerDiscordUserId) || network.has(candidate.guildId)) {
    return { pass: false, reason: "owner_network_conflict" };
  }

  const nowMs = Date.now();
  if (candidate.cooldownUntil && new Date(candidate.cooldownUntil).getTime() > nowMs) {
    return { pass: false, reason: "cooldown_active" };
  }

  const overlapDays = candidate.scheduleDays.filter((d) => seeker.scheduleDays.includes(d));
  if (overlapDays.length === 0) return { pass: false, reason: "schedule_no_overlap" };

  return { pass: true, reason: null };
}
