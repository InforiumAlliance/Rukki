import type { ScoredCandidate, ServerMatchingProfile } from "./types.js";

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const RANDOMNESS_BAND = 5;

export function rankCandidates(scored: ScoredCandidate[]): ScoredCandidate[] {
  return [...scored].sort(
    (a, b) => b.score - a.score || fairnessKey(a.profile) - fairnessKey(b.profile),
  );
}

function fairnessKey(p: ServerMatchingProfile): number {
  return p.unselectedStreak * -1 + p.recentMatchCount * 2 + p.exposureCount * 0.01;
}

export function selectWithBoundedRandomness(
  ranked: ScoredCandidate[],
  rng: Rng = Math.random,
  band: number = RANDOMNESS_BAND,
): ScoredCandidate {
  const top = ranked[0]!;
  const bandMembers = ranked.filter((r) => r.score >= top.score - band);
  const idx = Math.floor(rng() * bandMembers.length);
  return bandMembers[Math.min(idx, bandMembers.length - 1)]!;
}

export interface FairnessStateUpdates {
  selectedGuildId: string;
  exposed: string[];
}

export function applyFairnessUpdates(
  profiles: ServerMatchingProfile[],
  updates: FairnessStateUpdates,
): void {
  for (const p of profiles) {
    p.exposureCount += 1;
    if (p.guildId === updates.selectedGuildId) {
      p.recentMatchCount += 1;
      p.unselectedStreak = 0;
    } else if (updates.exposed.includes(p.guildId)) {
      p.unselectedStreak += 1;
    }
  }
}
