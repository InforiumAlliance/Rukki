import {
  guildConfigurationSchema,
  matchingRulesSchema,
  normalizeTimezone,
  PLANS,
  type PlanId,
} from "@rukki/shared";
import type { GuildConfigurationDoc, MatchingRulesDoc } from "@rukki/firestore";
import type { ConfigRepository, RulesRepository } from "./repos.js";
import type { DomainEventCollector } from "./events.js";

export class AuthorizationError extends Error {
  constructor(message = "Not authorized for this guild") {
    super(message);
    this.name = "AuthorizationError";
  }
}

export interface UpdateConfigInput {
  partnershipChannelId: string;
  pingMode?: "none" | "role" | "here" | "everyone";
  allowedPingRoleId?: string | null;
  timezone: string;
  quietHours?: { startLocal: string; endLocal: string };
  automationEnabled?: boolean;
  dataCollectionEnabled?: boolean;
  excludedChannelIds?: string[];
}

export class GuildConfigService {
  constructor(
    private readonly configs: ConfigRepository,
    private readonly events: DomainEventCollector,
  ) {}

  async get(guildId: string): Promise<GuildConfigurationDoc | null> {
    return this.configs.get(guildId);
  }

  async update(
    guildId: string,
    planId: PlanId,
    actorId: string,
    input: UpdateConfigInput,
  ): Promise<GuildConfigurationDoc> {
    const existing = await this.configs.get(guildId);
    const requestedPing =
      input.pingMode ?? (existing?.pingMode as GuildConfigurationDoc["pingMode"]) ?? "none";

    const effectivePing = PLANS[planId].allowedPingModes.includes(requestedPing)
      ? requestedPing
      : "none";

    const candidate = {
      guildId,
      automationEnabled: input.automationEnabled ?? existing?.automationEnabled ?? false,
      partnershipChannelId: input.partnershipChannelId,
      pingMode: effectivePing,
      allowedPingRoleId:
        effectivePing === "role" ? (input.allowedPingRoleId ?? null) : null,
      timezone: normalizeTimezone(input.timezone) ?? input.timezone,
      quietHours: input.quietHours ?? existing?.quietHours ?? { startLocal: "23:00", endLocal: "07:00" },
      dataCollectionEnabled: input.dataCollectionEnabled ?? existing?.dataCollectionEnabled ?? false,
      excludedChannelIds: input.excludedChannelIds ?? existing?.excludedChannelIds ?? [],
      schemaVersion: 1 as const,
    };

    const parsed = guildConfigurationSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Invalid configuration: ${issue?.path.join(".")}: ${issue?.message}`);
    }

    const doc: GuildConfigurationDoc = {
      ...candidate,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await this.configs.save(doc);

    this.events.emit({
      eventType: "GUILD_CONFIG_UPDATED",
      guildId,
      source: "api",
      payload: { pingModeRequested: requestedPing, pingModeApplied: effectivePing },
      actorId,
    });
    return doc;
  }
}

export class MatchingRulesService {
  constructor(
    private readonly rules: RulesRepository,
    private readonly events: DomainEventCollector,
  ) {}

  async get(guildId: string): Promise<MatchingRulesDoc | null> {
    return this.rules.get(guildId);
  }

  async update(guildId: string, actorId: string, input: unknown): Promise<MatchingRulesDoc> {
    const existing = await this.rules.get(guildId);
    const parsed = matchingRulesSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Invalid rules: ${issue?.path.join(".")}: ${issue?.message}`);
    }
    const doc: MatchingRulesDoc = {
      ...parsed.data,
      cooldownHours: parsed.data.cooldownHours ?? existing?.cooldownHours ?? 168,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await this.rules.save(doc);
    this.events.emit({ eventType: "MATCH_RULES_UPDATED", guildId, source: "api", payload: {}, actorId });
    return doc;
  }
}
