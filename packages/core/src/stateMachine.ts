import type { PartnershipState } from "@rukki/shared";

const TRANSITIONS: Record<PartnershipState, readonly PartnershipState[]> = {
  draft: ["eligible", "moderation_hold", "cancelled"],
  eligible: ["queued", "paused", "moderation_hold", "cancelled"],
  queued: ["matched", "skipped", "paused", "moderation_hold", "cancelled"],
  matched: ["reserved", "skipped", "cancelled"],
  reserved: ["delivering", "compensated", "cancelled"],
  delivering: ["completed", "retrying", "partially_delivered", "failed"],
  retrying: ["delivering", "partially_delivered", "failed", "compensated"],
  partially_delivered: ["retrying", "compensated", "failed"],
  paused: ["eligible", "cancelled"],
  skipped: [],
  failed: ["compensated"],
  compensated: [],
  completed: [],
  cancelled: [],
  moderation_hold: ["eligible", "cancelled"],
};

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: PartnershipState,
    public readonly to: PartnershipState,
  ) {
    super(`Illegal partnership transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function canTransition(from: PartnershipState, to: PartnershipState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: PartnershipState, to: PartnershipState): void {
  if (!canTransition(from, to)) {
    throw new InvalidTransitionError(from, to);
  }
}

export function isTerminal(state: PartnershipState): boolean {
  return TRANSITIONS[state].length === 0;
}

export const ALLOWED_TRANSITIONS: Readonly<Record<PartnershipState, readonly PartnershipState[]>> =
  TRANSITIONS;
