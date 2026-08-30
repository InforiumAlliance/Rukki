export const PLAN_IDS = ["free", "basic", "pro", "max"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const BILLING_INTERVALS = ["monthly", "annual"] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

import type { PingMode } from "./partnership.js";

export const ALL_PING_MODES: readonly PingMode[] = ["none", "role", "here", "everyone"];
export const NO_PING_MODES: readonly PingMode[] = ["none"];

export interface PlanDefinition {
  planId: PlanId;
  displayName: string;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  monthlyAllowance: number;
  aiEnabled: boolean;
  prioritySupport: false | "standard" | "priority";
  allowedPingModes: readonly PingMode[];
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    planId: "free",
    displayName: "Free",
    monthlyPriceUsd: 0,
    annualPriceUsd: 0,
    monthlyAllowance: 5,
    aiEnabled: false,
    prioritySupport: false,
    allowedPingModes: NO_PING_MODES,
  },
  basic: {
    planId: "basic",
    displayName: "Basic",
    monthlyPriceUsd: 1.5,
    annualPriceUsd: 18,
    monthlyAllowance: 15,
    aiEnabled: false,
    prioritySupport: "standard",
    allowedPingModes: ALL_PING_MODES,
  },
  pro: {
    planId: "pro",
    displayName: "Pro",
    monthlyPriceUsd: 5,
    annualPriceUsd: 60,
    monthlyAllowance: 30,
    aiEnabled: true,
    prioritySupport: "priority",
    allowedPingModes: ALL_PING_MODES,
  },
  max: {
    planId: "max",
    displayName: "Max",
    monthlyPriceUsd: 10,
    annualPriceUsd: 120,
    monthlyAllowance: 50,
    aiEnabled: true,
    prioritySupport: "priority",
    allowedPingModes: ALL_PING_MODES,
  },
};

export const PLAN_RANK: Record<PlanId, number> = { free: 0, basic: 1, pro: 2, max: 3 };

export function isUpgrade(from: PlanId, to: PlanId): boolean {
  return PLAN_RANK[to] > PLAN_RANK[from];
}

export function effectivePingMode(planId: PlanId, requested: PingMode): PingMode {
  const allowed = PLANS[planId].allowedPingModes;
  return allowed.includes(requested) ? requested : "none";
}

export const MAX_AD_CHARS = 4000;
