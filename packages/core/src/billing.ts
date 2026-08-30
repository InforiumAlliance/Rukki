import { PLANS, type PlanId } from "@rukki/shared";
import type { AdminAuditLogDoc, SubscriptionDoc } from "@rukki/firestore";

export interface EntitlementSnapshotRecord {
  snapshotId: string;
  guildId: string;
  planId: PlanId;
  allowance: number;
  aiEnabled: boolean;
  billingInterval: "monthly" | "annual" | null;
  source: "razorpay" | "admin_grant" | "system";
  effectiveAt: string;
  expiresAt: string | null;
  reason: string;
}

export interface StoredBillingEvent {
  billingEventId: string;
  providerEventKey: string;
  eventType: string;
  payload: unknown;
  receivedAt: string;
  processedAt: string | null;
}

export interface BillingRepositories {
  events: {
    getById(id: string): Promise<StoredBillingEvent | null>;
    save(e: StoredBillingEvent): Promise<void>;
  };
  subscriptions: {
    getForGuild(guildId: string): Promise<SubscriptionDoc | null>;
    save(s: SubscriptionDoc): Promise<void>;
  };
  entitlements: {
    listForGuild(guildId: string): Promise<EntitlementSnapshotRecord[]>;
    listAll?(): Promise<EntitlementSnapshotRecord[]>;
    save(s: EntitlementSnapshotRecord): Promise<void>;
  };
  audit: {
    append(entry: AdminAuditLogDoc): Promise<void>;
  };
}

export const GRACE_PERIOD_MS = 3 * 24 * 3600_000;

export interface RazorpaySubscriptionEntity {
  id: string;
  plan_id?: string;
  status?: string;
  current_start?: number;
  current_end?: number;
  short_url?: string;
}

export interface RazorpayWebhookShape {
  event: string;
  payload?: {
    subscription?: { entity?: RazorpaySubscriptionEntity };
  };
}

const baseSnap = (
  guildId: string,
  planId: PlanId,
  source: EntitlementSnapshotRecord["source"],
  reason: string,
): Omit<EntitlementSnapshotRecord, "snapshotId"> => ({
  guildId,
  planId,
  allowance: PLANS[planId].monthlyAllowance,
  aiEnabled: PLANS[planId].aiEnabled,
  billingInterval: null,
  source,
  effectiveAt: new Date().toISOString(),
  expiresAt: null,
  reason,
});

export class EntitlementService {
  constructor(private readonly repos: BillingRepositories) {}

  async applyWebhookEvent(input: {
    providerEventKey: string;
    eventType: string;
    payload: unknown;
    guildId: string;
    planId: PlanId | null;
    sub: RazorpaySubscriptionEntity | null;
    now?: Date;
  }): Promise<{ applied: boolean; state: SubscriptionDoc["status"]; snapshot: EntitlementSnapshotRecord | null }> {
    const existing = await this.repos.events.getById(input.providerEventKey);
    if (existing?.processedAt) {
      const snaps = await this.repos.entitlements.listForGuild(input.guildId);
      const latest = snaps.at(-1) ?? null;
      return { applied: false, state: latest ? this.stateFromSnapshot(latest) : "none", snapshot: latest };
    }

    await this.repos.events.save({
      billingEventId: input.providerEventKey,
      providerEventKey: input.providerEventKey,
      eventType: input.eventType,
      payload: input.payload,
      receivedAt: new Date().toISOString(),
      processedAt: null,
    });

    let sub = await this.repos.subscriptions.getForGuild(input.guildId);
    if (!sub) {
      sub = {
        schemaVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        subscriptionId: `sub_${input.guildId}`,
        guildId: input.guildId,
        razorpayCustomerId: null,
        razorpaySubscriptionId: input.sub?.id ?? null,
        razorpayPlanId: input.sub?.plan_id ?? null,
        planId: input.planId ?? "free",
        billingInterval: "monthly",
        status: "none",
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        graceEndsAt: null,
      };
    }

    const now = input.now ?? new Date();
    let snapshot: EntitlementSnapshotRecord | null = null;
    let newState: SubscriptionDoc["status"] = sub.status;

    switch (true) {
      case input.eventType === "subscription.activated" || input.eventType === "subscription.charged": {
        const planId = input.planId ?? sub.planId;
        newState = "active";
        sub.status = "active";
        sub.planId = planId;
        sub.currentPeriodEnd = input.sub?.current_end ? new Date(input.sub.current_end * 1000).toISOString() : sub.currentPeriodEnd;
        sub.currentPeriodStart = input.sub?.current_start ? new Date(input.sub.current_start * 1000).toISOString() : sub.currentPeriodStart;
        sub.graceEndsAt = null;
        sub.cancelAtPeriodEnd = false;
        snapshot = {
          ...baseSnap(input.guildId, planId, "razorpay", input.eventType),
          snapshotId: `snap_${crypto.randomUUID()}`,
        };
        break;
      }
      case input.eventType === "subscription.halted" || input.eventType === "subscription.pending_update": {
        newState = "past_due";
        sub.status = "past_due";
        const periodEnd = sub.currentPeriodEnd ?? new Date(now.getTime()).toISOString();
        sub.graceEndsAt = new Date(new Date(periodEnd).getTime() + GRACE_PERIOD_MS).toISOString();
        snapshot = {
          ...baseSnap(input.guildId, sub.planId, "system", `${input.eventType}:grace_active`),
          snapshotId: `snap_${input.providerEventKey}_grace`,
          expiresAt: sub.graceEndsAt,
        };
        break;
      }
      case input.eventType === "subscription.completed" || input.eventType === "subscription.expired": {
        newState = "expired";
        sub.status = "expired";
        sub.graceEndsAt = null;
        snapshot = {
          ...baseSnap(input.guildId, "free", "system", `${input.eventType}:downgrade_to_free`),
          snapshotId: `snap_${input.providerEventKey}_free`,
        };
        break;
      }
      case input.eventType === "subscription.cancelled": {
        newState = "cancelled";
        sub.status = "cancelled";
        sub.cancelAtPeriodEnd = true;
        snapshot = null;
        break;
      }
      default:
        break;
    }

    sub.updatedAt = now.toISOString();
    await this.repos.subscriptions.save(sub);

    if (snapshot && newState !== "none") await this.repos.entitlements.save(snapshot);

    const evt = await this.repos.events.getById(input.providerEventKey);
    if (evt) {
      evt.processedAt = now.toISOString();
      await this.repos.events.save(evt);
    }

    await this.repos.audit.append({
      auditId: `aud_${crypto.randomUUID()}`,
      actorAdminId: "system:billing",
      action: `BILLING_${input.eventType.toUpperCase()}`,
      targetType: "guild",
      targetId: input.guildId,
      before: null,
      after: { state: newState, planId: sub.planId },
      reason: "razorpay_webhook",
      requestId: input.providerEventKey,
      ipHashOrRedactedContext: "",
      createdAt: now.toISOString(),
    });

    return { applied: true, state: newState, snapshot };
  }

  private stateFromSnapshot(s: EntitlementSnapshotRecord): SubscriptionDoc["status"] {
    return s.planId === "free" ? "expired" : "active";
  }

  async effectiveEntitlement(guildId: string, now: Date = new Date()): Promise<EntitlementSnapshotRecord> {
    const snaps = await this.repos.entitlements.listForGuild(guildId);
    const valid = snaps.filter(
      (s) =>
        new Date(s.effectiveAt).getTime() <= now.getTime() &&
        (s.expiresAt === null || new Date(s.expiresAt).getTime() > now.getTime()),
    );
    const latest = valid.at(-1);
    if (latest) return latest;
    return {
      ...baseSnap(guildId, "free", "system", "default_free_entitlement"),
      snapshotId: `snap_default_${guildId}`,
    };
  }
}


