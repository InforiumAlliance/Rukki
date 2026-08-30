import { z } from "zod";
import { PING_MODES } from "./partnership.js";
import { BILLING_INTERVALS, MAX_AD_CHARS, PLAN_IDS } from "./plans.js";

export const guildConfigurationSchema = z.object({
  guildId: z.string().min(1),
  automationEnabled: z.boolean(),
  partnershipChannelId: z.string().min(1),
  pingMode: z.enum(PING_MODES),
  allowedPingRoleId: z.string().min(1).nullable(),
  timezone: z.string().refine(isValidIANATimezone, { message: "Invalid IANA timezone" }),
  quietHours: z.object({
    startLocal: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    endLocal: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  dataCollectionEnabled: z.boolean(),
  excludedChannelIds: z.array(z.string()).default([]),
  schemaVersion: z.literal(1),
});
export type GuildConfiguration = z.infer<typeof guildConfigurationSchema>;

export const adVersionSchema = z.object({
  adVersionId: z.string().min(1),
  guildId: z.string().min(1),
  version: z.number().int().positive(),
  serverName: z.string().min(1).max(100),
  description: z.string().min(1).max(MAX_AD_CHARS),
  category: z.string().min(1).max(50),
  tags: z.array(z.string().max(30)).max(15).default([]),
  inviteUrl: z.string().url(),
  cta: z.string().max(200),
  language: z.string().min(2).max(10),
  bannerStoragePath: z.string().nullable(),
  allowedMentions: z.object({
    roles: z.boolean(),
    everyone: z.boolean(),
  }),
  moderationStatus: z.enum(["not_submitted", "approved", "rejected", "moderation_hold"]),
  immutable: z.literal(true),
  createdBy: z.string(),
  createdByUsername: z.string().nullable().default(null),
  lastEditedByUsername: z.string().nullable().default(null),
  createdAt: z.string(),
  schemaVersion: z.literal(1),
});
export type AdVersion = z.infer<typeof adVersionSchema>;

export const matchingRulesSchema = z.object({
  guildId: z.string().min(1),
  categories: z.array(z.string()).max(20),
  tags: z.array(z.string()).max(30),
  languages: z.array(z.string()).min(1),
  memberRange: z.object({ min: z.number().int().nonnegative(), max: z.number().int().positive() }),
  region: z.string().nullable(),
  nsfwPolicy: z.enum(["exclude", "allow"]),
  requiredTags: z.array(z.string()),
  excludedTags: z.array(z.string()),
  blockedGuildIds: z.array(z.string()),
  cooldownHours: z.number().int().min(0).max(720).default(168),
  schemaVersion: z.literal(1),
});
export type MatchingRules = z.infer<typeof matchingRulesSchema>;

export const scheduleSchema = z.object({
  guildId: z.string().min(1),
  days: z.array(z.number().int().min(0).max(6)).min(1),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().refine(isValidIANATimezone, { message: "Invalid IANA timezone" }),
  quietHours: z.object({
    startLocal: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    endLocal: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  paused: z.boolean(),
  nextRunAt: z.string().datetime().nullable(),
  count: z.number().int().min(1).max(50).optional(),
  schemaVersion: z.literal(1),
});
export type Schedule = z.infer<typeof scheduleSchema>;

export const entitlementSnapshotSchema = z.object({
  snapshotId: z.string(),
  guildId: z.string(),
  planId: z.enum(PLAN_IDS),
  allowance: z.number().int().nonnegative(),
  aiEnabled: z.boolean(),
  billingInterval: z.enum(BILLING_INTERVALS),
  source: z.enum(["razorpay", "admin_grant", "system"]),
  effectiveAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable(),
  reason: z.string(),
});

const IANA_ZONE_SHAPE = /^(?:[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+|Etc\/[A-Za-z0-9_+\-]+)$/;

export function isValidIANATimezone(tz: string): boolean {
  if (tz === "UTC") return true;
  if (!IANA_ZONE_SHAPE.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// Common abbreviations people type instead of full IANA names.
const TZ_ALIASES: Record<string, string> = {
  ist: "Asia/Kolkata",
  kolkata: "Asia/Kolkata",
  calcutta: "Asia/Kolkata",
  india: "Asia/Kolkata",
  delhi: "Asia/Kolkata",
  mumbai: "Asia/Kolkata",
  utc: "UTC",
  gmt: "UTC",
  z: "UTC",
  et: "America/New_York",
  est: "America/New_York",
  edt: "America/New_York",
  ct: "America/Chicago",
  cst: "America/Chicago",
  cdt: "America/Chicago",
  mst: "America/Denver",
  pt: "America/Los_Angeles",
  pst: "America/Los_Angeles",
  pdt: "America/Los_Angeles",
  bst: "Europe/London",
  cet: "Europe/Paris",
  eet: "Europe/Athens",
  jst: "Asia/Tokyo",
  kst: "Asia/Seoul",
  hkt: "Asia/Hong_Kong",
  sgt: "Asia/Singapore",
  pkt: "Asia/Karachi",
  npt: "Asia/Kathmandu",
  aest: "Australia/Sydney",
  nzst: "Pacific/Auckland",
};

// IANA link zones whose modern spelling people expect (ICU resolves these
// to legacy primaries like Asia/Calcutta).
const TZ_PREFERRED: Record<string, string> = {
  "asia/kolkata": "Asia/Kolkata",
  "asia/calcutta": "Asia/Kolkata",
};

/**
 * Accepts sloppy timezone input ("ist", "asia/kolkata", "ASIA KOLKATA") and
 * returns a valid IANA name, or null when nothing sensible matches.
 */
export function normalizeTimezone(input: string): string | null {
  const tz = input.trim();
  if (tz.length === 0) return null;

  const compact = tz.toLowerCase().replace(/[\s_]/g, "");
  const alias = TZ_ALIASES[compact];
  if (alias) return alias;

  const candidates = [tz, tz.replace(/\s+/g, "/")];
  for (const candidate of candidates) {
    if (!isValidIANATimezone(candidate)) continue;
    const preferred = TZ_PREFERRED[candidate.toLowerCase()];
    if (preferred) return preferred;
    return candidate;
  }
  return null;
}
