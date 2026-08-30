export const EVENT_TYPES = [
  "USER_OAUTH_COMPLETED",
  "GUILD_CONNECTED",
  "BOT_INSTALL_VERIFIED",
  "GUILD_CONFIG_UPDATED",
  "AD_VERSION_CREATED",
  "MATCH_RULES_UPDATED",
  "SCHEDULE_UPDATED",
  "PARTNERSHIP_ELIGIBLE",
  "PARTNERSHIP_MATCHED",
  "PARTNERSHIP_RESERVED",
  "DELIVERY_STARTED",
  "DELIVERY_SUCCEEDED",
  "DELIVERY_FAILED",
  "PARTNERSHIP_COMPLETED",
  "PARTNERSHIP_COMPENSATED",
  "USAGE_CONSUMED",
  "SUBSCRIPTION_UPDATED",
  "BILLING_EVENT_RECEIVED",
  "AI_ANALYSIS_STARTED",
  "AI_ANALYSIS_COMPLETED",
  "AI_RECOMMENDATION_CREATED",
  "BOT_REMOVED",
  "ADMIN_ACTION_EXECUTED",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export interface RukkiEvent<TPayload = unknown> {
  eventId: string;
  eventType: EventType;
  occurredAt: string;
  guildId: string | null;
  source: "api" | "bot" | "web" | "admin" | "job";
  correlationId: string;
  idempotencyKey: string | null;
  schemaVersion: 1;
  payload: TPayload;
}

export function makeEvent<T>(
  input: Pick<RukkiEvent<T>, "eventType" | "guildId" | "source" | "payload"> &
    Partial<Pick<RukkiEvent<T>, "eventId" | "occurredAt" | "correlationId" | "idempotencyKey">>,
): RukkiEvent<T> {
  return {
    eventId: input.eventId ?? crypto.randomUUID(),
    eventType: input.eventType,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    guildId: input.guildId,
    source: input.source,
    correlationId: input.correlationId ?? crypto.randomUUID(),
    idempotencyKey: input.idempotencyKey ?? null,
    schemaVersion: 1,
    payload: input.payload,
  };
}
