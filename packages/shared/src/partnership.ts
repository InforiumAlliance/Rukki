export const PARTNERSHIP_STATES = [
  "draft",
  "eligible",
  "queued",
  "matched",
  "reserved",
  "delivering",
  "completed",
  "paused",
  "skipped",
  "retrying",
  "partially_delivered",
  "failed",
  "compensated",
  "cancelled",
  "moderation_hold",
] as const;

export type PartnershipState = (typeof PARTNERSHIP_STATES)[number];

export const TERMINAL_SUCCESS_STATES: readonly PartnershipState[] = ["completed"];
export const TERMINAL_FAILURE_STATES: readonly PartnershipState[] = [
  "failed",
  "compensated",
  "cancelled",
];
export const TERMINAL_STATES: readonly PartnershipState[] = [
  ...TERMINAL_SUCCESS_STATES,
  ...TERMINAL_FAILURE_STATES,
  "skipped",
];

export const DELIVERY_STATUSES = [
  "pending",
  "success",
  "transient_failure",
  "permanent_failure",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const PING_MODES = ["none", "role", "here", "everyone"] as const;
export type PingMode = (typeof PING_MODES)[number];

export const MASS_MENTION_MODES: readonly PingMode[] = ["here", "everyone"];

export const MODERATION_STATUSES = [
  "not_submitted",
  "approved",
  "rejected",
  "moderation_hold",
] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

export const LEDGER_ENTRY_TYPES = [
  "RESERVATION",
  "CONSUMPTION",
  "RELEASE",
  "ADMIN_CREDIT",
  "ADMIN_DEBIT",
  "COMPENSATION",
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];
