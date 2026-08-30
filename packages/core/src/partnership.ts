import type { DeliveryAttemptDoc, PartnershipDoc, PartnershipTransactionDoc } from "@rukki/firestore";
import { assertTransition, InvalidTransitionError, isTerminal } from "./stateMachine.js";
import { findMatch, type ServerMatchingProfile } from "./matching/index.js";
import type { QuotaService } from "./quota.js";
import type { DomainEventCollector } from "./events.js";
import type { PartnershipTransactionRepository } from "./repos.js";

const baseDoc = () => ({
  schemaVersion: 1 as const,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

export interface PartnershipRepository {
  get(partnershipId: string): Promise<PartnershipDoc | null>;
  save(doc: PartnershipDoc): Promise<void>;
}

export interface DeliveryAttemptRepository {
  getById(attemptId: string): Promise<DeliveryAttemptDoc | null>;
  save(doc: DeliveryAttemptDoc): Promise<void>;
  listByPartnership(partnershipId: string): Promise<DeliveryAttemptDoc[]>;
}

export class PartnershipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartnershipError";
  }
}

export function newPartnershipId(): string {
  return `pn_${crypto.randomUUID()}`;
}

function transitionIfCurrent(doc: PartnershipDoc, to: PartnershipDoc["state"]): boolean {
  if (doc.state === to) return false;
  if (isTerminal(doc.state)) throw new InvalidTransitionError(doc.state, to);
  assertTransition(doc.state, to);
  doc.state = to;
  doc.updatedAt = new Date().toISOString();
  return true;
}

export interface MatchOutcome {
  partnershipId: string;
  partnerGuildId: string;
  score: number;
  reasons: string[];
}

export class PartnershipService {
  constructor(
    private readonly partnerships: PartnershipRepository,
    private readonly attempts: DeliveryAttemptRepository,
    private readonly quota: QuotaService,
    private readonly events: DomainEventCollector,
    private readonly cycleIdFor: (guildId: string) => string = () =>
      `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, "0")}`,
    private readonly transactions?: PartnershipTransactionRepository,
  ) {}

  private async recordTransaction(
    p: PartnershipDoc,
    meta?: { recordedBy?: "system" | "admin"; note?: string | null },
  ): Promise<void> {
    if (!this.transactions) return;
    const nowIso = new Date().toISOString();
    const transactionId = `ptx_${p.partnershipId}`;
    const existing = await this.transactions.getById(transactionId);
    const doc: PartnershipTransactionDoc = existing ?? {
      schemaVersion: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      transactionId,
      partnershipId: p.partnershipId,
      guildAId: p.guildAId,
      guildBId: p.guildBId,
      planAId: null,
      planBId: null,
      matchScore: p.matchScore,
      matchReasons: p.matchReasons,
      state: p.state,
      initiatedAt: p.createdAt,
      completedAt: null,
      cancelledAt: null,
      recordedBy: "system",
      note: null,
    };
    doc.matchScore = p.matchScore;
    doc.matchReasons = p.matchReasons;
    doc.state = p.state;
    doc.completedAt = p.completedAt;
    doc.cancelledAt = p.cancelledAt;
    doc.recordedBy = meta?.recordedBy ?? doc.recordedBy;
    if (meta?.note !== undefined) doc.note = meta.note;
    doc.updatedAt = nowIso;
    await this.transactions.save(doc);
  }

  async runMatching(
    seekerGuildId: string,
    seekerProfile: ServerMatchingProfile,
    candidates: ServerMatchingProfile[],
    rng?: () => number,
  ): Promise<MatchOutcome | null> {
    const result = findMatch(seekerProfile, candidates, rng ? { rng } : {});
    if (result.status !== "matched" || !result.partner) return null;

    const nowIso = new Date().toISOString();
    const doc: PartnershipDoc = {
      ...baseDoc(),
      partnershipId: newPartnershipId(),
      guildAId: seekerGuildId,
      guildBId: result.partner.guildId,
      matchScore: result.score,
      matchReasons: result.reasons,
      state: "draft",
      scheduledFor: nowIso,
      reservedAt: null,
      completedAt: null,
      cancelledAt: null,
      idempotencyKey: `match:${seekerGuildId}:${result.partner.guildId}:${nowIso.slice(0, 13)}`,
    };
    transitionIfCurrent(doc, "eligible");
    transitionIfCurrent(doc, "queued");
    transitionIfCurrent(doc, "matched");
    await this.partnerships.save(doc);
    await this.recordTransaction(doc, { note: "partnership_matched" });

    this.events.emit({
      eventType: "PARTNERSHIP_MATCHED",
      guildId: seekerGuildId,
      source: "job",
      payload: { partnershipId: doc.partnershipId, partnerGuildId: result.partner.guildId, score: result.score },
    });
    return {
      partnershipId: doc.partnershipId,
      partnerGuildId: result.partner.guildId,
      score: result.score,
      reasons: result.reasons,
    };
  }

  async reservePair(partnershipId: string): Promise<void> {
    const p = await this.mustGet(partnershipId);
    if (p.state === "reserved") return;
    transitionIfCurrent(p, "reserved");
    p.reservedAt = new Date().toISOString();

    await this.quota.reserve(p.guildAId, p.partnershipId, this.cycleIdFor(p.guildAId));
    await this.partnerships.save(p);
    this.events.emit({
      eventType: "PARTNERSHIP_RESERVED",
      guildId: p.guildAId,
      source: "job",
      payload: { partnershipId },
    });
  }

  async startDelivery(partnershipId: string): Promise<void> {
    const p = await this.mustGet(partnershipId);
    if (!transitionIfCurrent(p, "delivering")) return;
    await this.partnerships.save(p);
    this.events.emit({
      eventType: "DELIVERY_STARTED",
      guildId: p.guildAId,
      source: "job",
      payload: { partnershipId },
    });
  }

  async reportDelivery(
    partnershipId: string,
    guildId: string,
    outcome: "success" | "transient_failure" | "permanent_failure",
    meta: { attemptNumber: number; channelId: string; adVersionId: string; discordMessageId?: string | null; nodeId?: string | null; errorCode?: string | null },
  ): Promise<PartnershipDoc> {
    const p = await this.mustGet(partnershipId);
    if (guildId !== p.guildAId && guildId !== p.guildBId) {
      throw new PartnershipError("Guild not part of this partnership");
    }
    if (isTerminal(p.state)) return p;

    const attempt: DeliveryAttemptDoc = {
      ...baseDoc(),
      deliveryAttemptId: `att_${partnershipId}_${guildId}_${meta.attemptNumber}`,
      partnershipId,
      guildId,
      channelId: meta.channelId,
      adVersionId: meta.adVersionId,
      attemptNumber: meta.attemptNumber,
      status: outcome,
      discordMessageId: meta.discordMessageId ?? null,
      errorCode: meta.errorCode ?? null,
      retryAfter: null,
      nodeId: meta.nodeId ?? null,
    };
    const existingAttempt = await this.attempts.getById(attempt.deliveryAttemptId);
    if (!existingAttempt) await this.attempts.save(attempt);

    if (outcome === "success") {
      this.events.emit({ eventType: "DELIVERY_SUCCEEDED", guildId, source: "job", payload: { partnershipId } });
    } else {
      this.events.emit({
        eventType: "DELIVERY_FAILED",
        guildId,
        source: "job",
        payload: { partnershipId, outcome },
      });
    }

    const sideA = await this.sideStatus(partnershipId, p.guildAId);
    const sideB = await this.sideStatus(partnershipId, p.guildBId);

    if (sideA === "success" && sideB === "success") {
      await this.complete(partnershipId);
      return (await this.mustGet(partnershipId))!;
    }

    if (this.permanentlyStuck(sideA, sideB)) {
      if (p.state !== "partially_delivered" && !isTerminal(p.state)) {
        transitionIfCurrent(p, "partially_delivered");
      }
      await this.partnerships.save(p);
      await this.compensate(partnershipId);
      return (await this.mustGet(partnershipId))!;
    }

    if (outcome === "transient_failure" && p.state === "delivering") {
      transitionIfCurrent(p, "retrying");
    }
    await this.partnerships.save(p);
    return p;
  }

  private permanentlyStuck(a: string | null, b: string | null): boolean {
    const stuck = (x: string | null) => x === "permanent_failure";
    return stuck(a) || stuck(b);
  }

  private async sideStatus(partnershipId: string, guildId: string): Promise<string | null> {
    const list = await this.attempts.listByPartnership(partnershipId);
    const relevant = list.filter((a) => a.guildId === guildId);
    if (relevant.some((a) => a.status === "success")) return "success";
    if (relevant.length === 0) return null;
    if (relevant.every((a) => a.status === "permanent_failure")) return "permanent_failure";
    return "pending";
  }

  async complete(partnershipId: string): Promise<void> {
    const p = await this.mustGet(partnershipId);
    if (p.state === "completed") return;

    if (p.state === "delivering" || p.state === "retrying" || p.state === "reserved") {
      transitionIfCurrent(p, "completed");
    } else {
      assertTransition(p.state, "completed");
    }
    p.completedAt = new Date().toISOString();
    await this.partnerships.save(p);
    await this.recordTransaction(p, { note: "partnership_completed" });

    const res = await this.quota.consume(p.guildAId, partnershipId, this.cycleIdFor(p.guildAId));
    if (res === "created") {
      this.events.emit({
        eventType: "USAGE_CONSUMED",
        guildId: p.guildAId,
        source: "job",
        payload: { partnershipId, quantity: 1 },
      });
    }
    this.events.emit({
      eventType: "PARTNERSHIP_COMPLETED",
      guildId: p.guildAId,
      source: "job",
      payload: { partnershipId, partnerGuildId: p.guildBId },
    });
  }

  async compensate(partnershipId: string): Promise<void> {
    const p = await this.mustGet(partnershipId);
    if (p.state === "compensated") return;
    if (p.state === "completed") throw new PartnershipError("Cannot compensate a completed partnership");

    if (p.state !== "partially_delivered") {
      transitionIfCurrent(p, "partially_delivered");
      await this.partnerships.save(p);
    }
    transitionIfCurrent(p, "compensated");
    await this.partnerships.save(p);
    await this.recordTransaction(p, { note: "partnership_compensated" });

    await this.quota.release(p.guildAId, partnershipId);
    this.events.emit({
      eventType: "PARTNERSHIP_COMPENSATED",
      guildId: p.guildAId,
      source: "job",
      payload: { partnershipId },
    });
  }

  async cancel(partnershipId: string): Promise<void> {
    const p = await this.mustGet(partnershipId);
    if (isTerminal(p.state)) return;
    transitionIfCurrent(p, "cancelled");
    p.cancelledAt = new Date().toISOString();
    await this.partnerships.save(p);
    await this.recordTransaction(p, { note: "partnership_cancelled" });

    await this.quota.release(p.guildAId, partnershipId);
    this.events.emit({
      eventType: "PARTNERSHIP_COMPENSATED",
      guildId: p.guildAId,
      source: "job",
      payload: { partnershipId, via: "cancelled" },
    });
  }

  private async mustGet(partnershipId: string): Promise<PartnershipDoc> {
    const p = await this.partnerships.get(partnershipId);
    if (!p) throw new PartnershipError(`Partnership ${partnershipId} not found`);
    return p;
  }
}
