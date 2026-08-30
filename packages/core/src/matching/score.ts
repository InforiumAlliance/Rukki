import type { MatchReasonInput, ScoredCandidate, ServerMatchingProfile } from "./types.js";

export const MATCH_WEIGHTS = {
  category: 25,
  tags: 15,
  language: 15,
  timezone: 10,
  memberFit: 10,
  activityFit: 10,
  schedule: 5,
  trustFit: 5,
  fairness: 5,
} as const;

export function overlapRatio(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b.map((x) => x.toLowerCase()));
  const shared = a.filter((x) => setB.has(x.toLowerCase())).length;
  return shared / Math.max(a.length, b.length);
}

export function categoryScore(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  return Math.round(overlapRatio(seeker.categories, c.categories) * 100);
}

export function tagScore(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  return Math.round(overlapRatio(seeker.tags, c.tags) * 100);
}

export function languageScore(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  return Math.round(overlapRatio(seeker.languages, c.languages) * 100);
}

export function timezoneScore(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  if (seeker.timezoneOffsetMinutes === null || c.timezoneOffsetMinutes === null) return 50;
  const gap = Math.abs(seeker.timezoneOffsetMinutes - c.timezoneOffsetMinutes);
  const gapHours = Math.min(gap, 1440 - gap) / 60;
  return Math.round(Math.max(0, 100 - (gapHours / 12) * 100));
}

export function memberFit(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  const a = Math.max(1, seeker.memberCount);
  const b = Math.max(1, c.memberCount);
  const ratio = Math.min(a, b) / Math.max(a, b);
  return Math.round(Math.max(0, (ratio - 1 / 3) / (2 / 3)) * 100);
}

const ACTIVITY_ORDER = { low: 0, medium: 1, high: 2 } as const;

export function activityFit(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  const dist = Math.abs(ACTIVITY_ORDER[seeker.activityLevel] - ACTIVITY_ORDER[c.activityLevel]);
  return [100, 60, 20][dist] ?? 0;
}

export function scheduleFit(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  const shared = c.scheduleDays.filter((d) => seeker.scheduleDays.includes(d)).length;
  const union = new Set([...seeker.scheduleDays, ...c.scheduleDays]).size;
  return union === 0 ? 0 : Math.round((shared / union) * 100);
}

export function trustFit(_seeker: ServerMatchingProfile, c: ServerMatchingProfile): number {
  return Math.round(Math.max(0, Math.min(1, c.trustScore)) * 100);
}

export function fairnessAdjustment(c: ServerMatchingProfile): number {
  const boost = Math.min(40, c.unselectedStreak * 4);
  const penalty = Math.min(60, c.recentMatchCount * 8 + Math.floor(c.exposureCount / 10) * 5);
  return Math.max(0, Math.min(100, 50 + boost - penalty));
}

function tzGapHours(seeker: ServerMatchingProfile, c: ServerMatchingProfile): number | null {
  if (seeker.timezoneOffsetMinutes === null || c.timezoneOffsetMinutes === null) return null;
  const raw = Math.abs(seeker.timezoneOffsetMinutes - c.timezoneOffsetMinutes);
  return Math.min(raw, 1440 - raw) / 60;
}

export function collectMatchReasons(
  seeker: ServerMatchingProfile,
  c: ServerMatchingProfile,
  components: Record<string, number>,
): string[] {
  const input: MatchReasonInput = {
    sharedCategories: seeker.categories.filter((x) =>
      c.categories.some((y) => y.toLowerCase() === x.toLowerCase()),
    ),
    sharedTags: seeker.tags.filter((x) => c.tags.some((y) => y.toLowerCase() === x.toLowerCase())),
    sharedLanguages: seeker.languages.filter((x) =>
      c.languages.some((y) => y.toLowerCase() === x.toLowerCase()),
    ),
    timezoneGapHours: tzGapHours(seeker, c),
    memberRatio:
      Math.min(seeker.memberCount, c.memberCount) / Math.max(1, Math.max(seeker.memberCount, c.memberCount)),
    scheduleOverlapDays: c.scheduleDays.filter((d) => seeker.scheduleDays.includes(d)).length,
  };

  const reasons: string[] = [];
  if (input.sharedCategories.length > 0)
    reasons.push(`Shared categories: ${input.sharedCategories.slice(0, 3).join(", ")}`);
  if ((components["language"] ?? 0) >= 70 && input.sharedLanguages.length > 0)
    reasons.push(`Both communities support ${input.sharedLanguages.join(", ")}`);
  if ((components["timezone"] ?? 0) >= 70)
    reasons.push("Compatible active-time windows");
  if (input.scheduleOverlapDays > 0)
    reasons.push(`${input.scheduleOverlapDays} overlapping scheduled day(s)`);
  if (input.memberRatio >= 0.5) reasons.push("Similar community sizes");
  if (input.sharedTags.length > 0) reasons.push(`Common interests: ${input.sharedTags.slice(0, 4).join(", ")}`);
  return reasons;
}

export function scoreCandidate(
  seeker: ServerMatchingProfile,
  candidate: ServerMatchingProfile,
): ScoredCandidate {
  const components: Record<string, number> = {
    category: categoryScore(seeker, candidate),
    tags: tagScore(seeker, candidate),
    language: languageScore(seeker, candidate),
    timezone: timezoneScore(seeker, candidate),
    memberFit: memberFit(seeker, candidate),
    activityFit: activityFit(seeker, candidate),
    schedule: scheduleFit(seeker, candidate),
    trustFit: trustFit(seeker, candidate),
    fairness: fairnessAdjustment(candidate),
  };

  let score = 0;
  for (const [key, weight] of Object.entries(MATCH_WEIGHTS) as Array<[keyof typeof MATCH_WEIGHTS, number]>) {
    score += weight * ((components[key] ?? 0) / 100);
  }

  return { profile: candidate, score: Math.round(score * 10) / 10, components };
}
