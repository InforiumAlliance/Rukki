import { hardCompatible } from "./hardFilters.js";
import { collectMatchReasons, scoreCandidate } from "./score.js";
import { rankCandidates, selectWithBoundedRandomness } from "./select.js";
import type { MatchResult, ServerMatchingProfile } from "./types.js";

export const DEFAULT_MATCH_THRESHOLD = 55;

export interface FindMatchOptions {
  threshold?: number;
  blockedGuildIds?: string[];
  rng?: () => number;
}

export function findMatch(
  seeker: ServerMatchingProfile,
  candidates: ServerMatchingProfile[],
  options: FindMatchOptions = {},
): MatchResult {
  const threshold = options.threshold ?? DEFAULT_MATCH_THRESHOLD;
  const blocked = new Set([...(options.blockedGuildIds ?? []), ...seeker.networkGuildIds]);

  const pool = candidates.filter(
    (c) =>
      c.guildId !== seeker.guildId &&
      !blocked.has(c.guildId) &&
      hardCompatible(seeker, c).pass,
  );
  if (pool.length === 0) {
    return { status: "no_match", partner: null, score: 0, reasons: [], noMatchReason: "empty_pool" };
  }

  const scored = pool.map((c) => scoreCandidate(seeker, c));
  const eligible = scored.filter((s) => s.score >= threshold);
  if (eligible.length === 0) {
    return { status: "no_match", partner: null, score: 0, reasons: [], noMatchReason: "below_threshold" };
  }

  const ranked = rankCandidates(eligible);
  const chosen = selectWithBoundedRandomness(ranked, options.rng);

  return {
    status: "matched",
    partner: { guildId: chosen.profile.guildId },
    score: chosen.score,
    reasons: collectMatchReasons(seeker, chosen.profile, chosen.components),
  };
}
