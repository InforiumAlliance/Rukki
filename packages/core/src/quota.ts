import type { UsageLedgerEntryDoc } from "@rukki/firestore";
import type { LedgerEntryType } from "@rukki/shared";

export interface QuotaLedgerRepository {
  listByGuild(guildId: string): Promise<UsageLedgerEntryDoc[]>;
  listAll?(): Promise<UsageLedgerEntryDoc[]>;
  getById(ledgerEntryId: string): Promise<UsageLedgerEntryDoc | null>;
  save(doc: UsageLedgerEntryDoc): Promise<void>;
}

export class QuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuotaError";
  }
}

function entryId(type: LedgerEntryType, guildId: string, partnershipId: string | null): string {
  return partnershipId
    ? `${type}:${guildId}:${partnershipId}`
    : `${type}:${guildId}:${crypto.randomUUID()}`;
}

const baseDoc = () => ({
  schemaVersion: 1 as const,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

export interface QuotaSummary {
  guildId: string;
  cycleId: string;
  allowance: number;
  granted: number;
  reserved: number;
  consumed: number;
  released: number;
  credited: number;
  debited: number;
  remaining: number;
  percentageUsed: number;
}

export class QuotaService {
  constructor(private readonly ledger: QuotaLedgerRepository) {}

  private async findApplied(
    guildId: string,
    partnershipId: string,
    type: LedgerEntryType,
  ): Promise<UsageLedgerEntryDoc | null> {
    const all = await this.ledger.listByGuild(guildId);
    return (
      all.find(
        (e) => e.partnershipId === partnershipId && e.type === type && e.status !== "voided",
      ) ?? null
    );
  }

  async reserve(guildId: string, partnershipId: string, cycleId: string): Promise<"created" | "exists"> {
    const existing = await this.findApplied(guildId, partnershipId, "RESERVATION");
    if (existing) return "exists";

    const doc: UsageLedgerEntryDoc = {
      ...baseDoc(),
      ledgerEntryId: entryId("RESERVATION", guildId, partnershipId),
      guildId,
      partnershipId,
      type: "RESERVATION",
      status: "applied",
      quantity: 1,
      cycleId,
      idempotencyKey: `res:${guildId}:${partnershipId}`,
      reason: null,
      createdBy: null,
    };
    await this.ledger.save(doc);
    return "created";
  }

  async consume(guildId: string, partnershipId: string, cycleId: string): Promise<"created" | "exists"> {
    const priorConsumption = await this.findApplied(guildId, partnershipId, "CONSUMPTION");
    if (priorConsumption) return "exists";

    const reservation = await this.findApplied(guildId, partnershipId, "RESERVATION");
    if (!reservation) throw new QuotaError(`Cannot consume without reservation (${guildId}/${partnershipId})`);

    const doc: UsageLedgerEntryDoc = {
      ...baseDoc(),
      ledgerEntryId: entryId("CONSUMPTION", guildId, partnershipId),
      guildId,
      partnershipId,
      type: "CONSUMPTION",
      status: "applied",
      quantity: 1,
      cycleId,
      idempotencyKey: `cons:${guildId}:${partnershipId}`,
      reason: null,
      createdBy: null,
    };
    await this.ledger.save(doc);

    reservation.status = "voided";
    reservation.updatedAt = new Date().toISOString();
    await this.ledger.save(reservation);
    return "created";
  }

  async release(guildId: string, partnershipId: string): Promise<"released" | "nothing_to_release"> {
    const reservation = await this.findApplied(guildId, partnershipId, "RESERVATION");
    if (!reservation) return "nothing_to_release";

    const doc: UsageLedgerEntryDoc = {
      ...baseDoc(),
      ledgerEntryId: entryId("RELEASE", guildId, partnershipId),
      guildId,
      partnershipId,
      type: "RELEASE",
      status: "applied",
      quantity: 1,
      cycleId: reservation.cycleId,
      idempotencyKey: `rel:${guildId}:${partnershipId}`,
      reason: "reservation_released",
      createdBy: null,
    };
    await this.ledger.save(doc);

    reservation.status = "voided";
    reservation.updatedAt = new Date().toISOString();
    await this.ledger.save(reservation);
    return "released";
  }

  async adjustment(
    guildId: string,
    kind: "ADMIN_CREDIT" | "ADMIN_DEBIT",
    cycleId: string,
    actorAdminId: string,
    reason: string,
    quantity = 1,
  ): Promise<UsageLedgerEntryDoc> {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new QuotaError("Adjustment amount must be a whole number of at least 1");
    }
    const doc: UsageLedgerEntryDoc = {
      ...baseDoc(),
      ledgerEntryId: entryId(kind, guildId, null),
      guildId,
      partnershipId: null,
      type: kind,
      status: "applied",
      quantity,
      cycleId,
      idempotencyKey: `adj:${guildId}:${Date.now()}:${Math.floor(Math.random() * 1e9)}`,
      reason,
      createdBy: actorAdminId,
    };
    await this.ledger.save(doc);
    return doc;
  }

  async summary(guildId: string, cycleId: string, allowance: number): Promise<QuotaSummary> {
    const all = await this.ledger.listByGuild(guildId);
    const entries = all.filter((e) => e.cycleId === cycleId);
    let reserved = 0;
    let consumed = 0;
    let released = 0;
    let credited = 0;
    let debited = 0;

    for (const e of entries) {
      if (e.status === "voided") continue;
      if (e.type === "RESERVATION") reserved += 1;
      else if (e.type === "CONSUMPTION") consumed += 1;
      else if (e.type === "ADMIN_CREDIT") credited += e.quantity;
      else if (e.type === "ADMIN_DEBIT") debited += e.quantity;
      else if (e.type === "RELEASE") released += 1;
    }

    const granted = Math.max(0, allowance + credited - debited);
    const remaining = Math.max(0, granted - consumed - reserved);
    return {
      guildId,
      cycleId,
      allowance,
      granted,
      reserved,
      consumed,
      released,
      credited,
      debited,
      remaining,
      percentageUsed: granted === 0 ? 100 : Math.min(100, Math.round(((consumed + reserved) / granted) * 100)),
    };
  }
}
