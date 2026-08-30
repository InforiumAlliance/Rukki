export interface ServerMatchingProfile {
  guildId: string;
  optedIn: boolean;
  suspended: boolean;
  blocked: boolean;
  hasBotInstall: boolean;
  channelValid: boolean;
  permissionsValid: boolean;
  quotaAvailable: boolean;
  moderationApproved: boolean;
  adReady: boolean;

  categories: string[];
  tags: string[];
  languages: string[];
  nsfwPolicy: "exclude" | "allow";
  region: string | null;
  memberCount: number;
  activityLevel: "low" | "medium" | "high";
  timezoneOffsetMinutes: number | null;
  scheduleDays: number[];
  scheduleMinutes: number;
  quietStartMinute: number;
  quietEndMinute: number;

  ownerDiscordUserId: string;
  networkGuildIds: string[];

  cooldownUntil: string | null;

  trustScore: number;
  recentMatchCount: number;
  exposureCount: number;
  unselectedStreak: number;
}

export type HardFilterReason =
  | "not_opted_in"
  | "suspended"
  | "blocked"
  | "no_bot_install"
  | "channel_invalid"
  | "permissions_invalid"
  | "quota_unavailable"
  | "owner_network_conflict"
  | "cooldown_active"
  | "schedule_no_overlap"
  | "ad_not_ready"
  | "moderation_not_approved"
  | "nsfw_incompatible";

export interface HardFilterResult {
  pass: boolean;
  reason: HardFilterReason | null;
}

export interface ScoredCandidate {
  profile: ServerMatchingProfile;
  score: number;
  components: Record<string, number>;
}

export interface MatchReasonInput {
  sharedCategories: string[];
  sharedTags: string[];
  sharedLanguages: string[];
  timezoneGapHours: number | null;
  memberRatio: number;
  scheduleOverlapDays: number;
}

export interface PartnerView {
  guildId: string;
}

export interface MatchResult {
  status: "matched" | "no_match";
  partner: PartnerView | null;
  score: number;
  reasons: string[];
  noMatchReason?: "empty_pool" | "below_threshold";
}
