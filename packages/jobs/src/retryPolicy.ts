export const DEFAULT_RETRY_SCHEDULE_MS: readonly number[] = [0, 15_000, 60_000, 300_000, 900_000];

export const MAX_DELIVERY_ATTEMPTS = DEFAULT_RETRY_SCHEDULE_MS.length;

export function retryDelayMs(attempt: number, schedule: readonly number[] = DEFAULT_RETRY_SCHEDULE_MS): number {
  const idx = Math.min(Math.max(attempt, 0), schedule.length - 1);
  return schedule[idx] ?? 0;
}

export function shouldGiveUp(attempt: number, maxAttempts: number = MAX_DELIVERY_ATTEMPTS): boolean {
  return attempt >= maxAttempts;
}

export interface DiscordRateLimitHint {
  retryAfterMs: number | null;
  isGlobal: boolean;
}

export function effectiveDelayMs(
  attempt: number,
  hint: DiscordRateLimitHint | null,
  schedule: readonly number[] = DEFAULT_RETRY_SCHEDULE_MS,
): number {
  const base = retryDelayMs(attempt, schedule);
  if (hint && hint.retryAfterMs !== null && hint.retryAfterMs > base) {
    return hint.retryAfterMs + (hint.isGlobal ? 1_000 : 250);
  }
  return base;
}
