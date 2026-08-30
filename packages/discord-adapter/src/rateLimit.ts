export interface RateLimitState {
  bucket: string | null;
  remaining: number;
  resetAfterMs: number;
  isGlobal: boolean;
}

export interface DiscordRateLimitHeaders {
  "x-ratelimit-bucket"?: string;
  "x-ratelimit-remaining"?: string;
  "x-ratelimit-reset-after"?: string;
  "x-ratelimit-global"?: string;
  "retry-after"?: string;
}

export function parseRateLimitHeaders(headers: DiscordRateLimitHeaders): RateLimitState {
  const retryAfterRaw = headers["retry-after"] ?? headers["x-ratelimit-reset-after"];
  return {
    bucket: headers["x-ratelimit-bucket"] ?? null,
    remaining: Number.parseInt(headers["x-ratelimit-remaining"] ?? "1", 10),
    resetAfterMs: Math.ceil(Number.parseFloat(retryAfterRaw ?? "0") * 1000) || 0,
    isGlobal: headers["x-ratelimit-global"] !== undefined,
  };
}

export function computeBackoffMs(state: RateLimitState, attempt: number): number {
  if (state.remaining <= 0 && state.resetAfterMs > 0) {
    return state.resetAfterMs + jitter();
  }
  const base = BACKOFF_STEPS[Math.min(attempt, BACKOFF_STEPS.length - 1)] ?? 900_000;
  return base + jitter();
}

export const BACKOFF_STEPS: readonly number[] = [0, 15_000, 60_000, 300_000, 900_000];

function jitter(): number {
  return Math.floor(Math.random() * 250);
}
