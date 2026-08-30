export const JOB_TYPES = [
  "SCHEDULE_SCANNER",
  "MATCH_CREATOR",
  "DELIVERY",
  "RETRY",
  "COMPENSATION",
  "PERMISSION_REVALIDATOR",
  "INVITE_VALIDATOR",
  "USAGE_RECONCILER",
  "BILLING_RECONCILER",
  "ACTIVITY_AGGREGATOR",
  "AI_ANALYZER",
  "RETENTION",
  "NOTIFICATION",
  "HEARTBEAT",
  "LEASE_RECOVERY",
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = [
  "queued",
  "claimed",
  "running",
  "retrying",
  "completed",
  "failed",
  "cancelled",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobRecord {
  jobId: string;
  jobType: JobType;
  guildId: string | null;
  partnershipId: string | null;
  scheduledFor: string;
  status: JobStatus;
  ownerNodeId: string | null;
  leaseId: string | null;
  fencingToken: number | null;
  attempt: number;
  heartbeatAt: string | null;
  leaseExpiresAt: string | null;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  schemaVersion: 1;
}

export function deterministicJobId(input: {
  jobType: JobType;
  guildId: string | null;
  targetId: string;
  windowKey: string;
}): string {
  return `${input.jobType}:${input.guildId ?? "global"}:${input.targetId}:${input.windowKey}`;
}
