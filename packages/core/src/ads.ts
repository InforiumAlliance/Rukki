import { randomUUID } from "node:crypto";
import { MAX_AD_CHARS } from "@rukki/shared";
import { sanitizeAdContent, containsPingingMention, renderAdLayout } from "@rukki/discord-adapter";
import type { AdVersionDoc } from "@rukki/firestore";
import type { AdRepository } from "./repos.js";
import type { DomainEventCollector } from "./events.js";

export interface AdInput {
  serverName: string;
  description: string;
  category: string;
  tags?: string[];
  inviteUrl: string;
  cta?: string;
  language?: string;
}

export interface AdPreview {
  renderedText: string;
  warnings: string[];
  charCount: number;
  lineCount: number;
  fitsDiscordEmbed: boolean;
}

const baseDoc = () => ({
  schemaVersion: 1 as const,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

function sanitizeAdInput(input: AdInput): { cleaned: AdInput; warnings: string[] } {
  const desc = sanitizeAdContent(input.description, MAX_AD_CHARS);
  const name = sanitizeAdContent(input.serverName, 100);
  const cta = input.cta ? sanitizeAdContent(input.cta, 200) : null;

  const warnings: string[] = [];
  const removed = desc.removedMassMentions + name.removedMassMentions + (cta?.removedMassMentions ?? 0);
  if (removed > 0) warnings.push(`${removed} mass mention(s) (@here/@everyone) neutralized`);
  const entityRemoved =
    desc.removedEntityMentions + name.removedEntityMentions + (cta?.removedEntityMentions ?? 0);
  if (entityRemoved > 0) warnings.push(`${entityRemoved} user/role/channel mention(s) removed`);
  if (desc.truncatedTo !== null) warnings.push(`description truncated to ${MAX_AD_CHARS} chars`);

  const cleaned: AdInput = { ...input, serverName: name.text, description: desc.text };
  if (cta) cleaned.cta = cta.text;

  return { cleaned, warnings };
}

export class AdService {
  constructor(
    private readonly ads: AdRepository,
    private readonly events: DomainEventCollector,
  ) {}

  async create(
    guildId: string,
    actorId: string,
    input: AdInput,
    actorUsername?: string | null,
  ): Promise<{ doc: AdVersionDoc; warnings: string[] }> {
    return this.persistNewVersion(guildId, actorId, input, actorUsername);
  }

  async edit(
    guildId: string,
    actorId: string,
    adVersionIdBeingEdited: string | null,
    input: AdInput,
    actorUsername?: string | null,
  ): Promise<{ doc: AdVersionDoc; warnings: string[] }> {
    if (adVersionIdBeingEdited) {
      const prior = await this.ads.getVersion(adVersionIdBeingEdited);
      if (!prior || prior.guildId !== guildId) throw new Error("Ad version not found");
      if (prior.immutable !== true) throw new Error("Refusing to mutate a non-immutable record");
    }
    return this.persistNewVersion(guildId, actorId, input, actorUsername);
  }

  private async persistNewVersion(
    guildId: string,
    actorId: string,
    input: AdInput,
    actorUsername?: string | null,
  ): Promise<{ doc: AdVersionDoc; warnings: string[] }> {
    const { cleaned, warnings } = sanitizeAdInput(input);
    const existing = await this.ads.listVersions(guildId);
    const nextVersion = (existing.at(-1)?.version ?? 0) + 1;

    let invite: URL;
    try {
      invite = new URL(cleaned.inviteUrl);
      if (!["http:", "https:"].includes(invite.protocol)) throw new Error("bad protocol");
    } catch {
      throw new Error("Invalid invite URL");
    }

    const doc: AdVersionDoc = {
      ...baseDoc(),
      adVersionId: `adv_${randomUUID()}`,
      guildId,
      version: nextVersion,
      serverName: cleaned.serverName,
      description: cleaned.description,
      category: cleaned.category,
      tags: cleaned.tags ?? [],
      inviteUrl: invite.toString(),
      cta: cleaned.cta ?? "",
      language: cleaned.language ?? "en",
      bannerStoragePath: null,
      allowedMentions: { roles: false, everyone: false },
      moderationStatus: "not_submitted",
      immutable: true,
      createdBy: actorId,
      createdByUsername: actorUsername ?? null,
      lastEditedByUsername: null,
    };

    await this.ads.saveVersion(doc);
    this.events.emit({
      eventType: "AD_VERSION_CREATED",
      guildId,
      source: "api",
      payload: { adVersionId: doc.adVersionId, version: doc.version },
      actorId,
    });
    return { doc, warnings };
  }

  async getVersion(guildId: string, adVersionId: string): Promise<AdVersionDoc | null> {
    const doc = await this.ads.getVersion(adVersionId);
    return doc && doc.guildId === guildId ? doc : null;
  }

  async latest(guildId: string): Promise<AdVersionDoc | null> {
    return (await this.ads.listVersions(guildId)).at(-1) ?? null;
  }

  async preview(input: AdInput): Promise<AdPreview> {
    const { cleaned, warnings } = sanitizeAdInput(input);
    const rendered = renderAdLayout({
      serverName: cleaned.serverName,
      description: cleaned.description,
      inviteUrl: cleaned.inviteUrl,
      cta: cleaned.cta ?? null,
      category: cleaned.category,
      tags: cleaned.tags ?? [],
    });

    return {
      renderedText: rendered,
      warnings:
        containsPingingMention(rendered)
          ? [...warnings, "WARNING: pingable mention survived sanitization - must never happen"]
          : warnings,
      charCount: rendered.length,
      lineCount: rendered.split("\n").length,
      fitsDiscordEmbed: rendered.length <= 4096,
    };
  }
}
