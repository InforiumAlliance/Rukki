import type { StoredJob, JobStore } from "./store.js";
import { EXECUTABLE_STATUSES } from "./store.js";
import type { JobLease } from "./lease.js";
import type { JobStatus } from "./jobModel.js";

export class StaleWorkerError extends Error {
  constructor(jobId: string, nodeId: string) {
    super(`Node ${nodeId} attempted to finalize job ${jobId} with a stale fencing token`);
    this.name = "StaleWorkerError";
  }
}

export interface AcquireResult {
  ok: boolean;
  fencingToken: number | null;
  reason: "acquired" | "renewed" | "owned_by_other_node" | "expired_lease_contested" | null;
}

export interface ClaimResult {
  ok: boolean;
  job: StoredJob | null;
  fencingToken: number | null;
  reason: "claimed" | "no_due_jobs" | "contested" | null;
}

function nowOr(now?: Date): Date {
  return now ?? new Date();
}

export async function acquireLease(
  store: JobStore,
  jobId: string,
  nodeId: string,
  ttlMs: number,
  now: Date = nowOr(),
): Promise<AcquireResult> {
  const current = await store.getLease(jobId);
  if (current && current.nodeId !== nodeId && new Date(current.leaseExpiresAt).getTime() > now.getTime()) {
    return { ok: false, fencingToken: null, reason: "owned_by_other_node" };
  }
  const fencingToken = (current?.fencingToken ?? 0) + 1;
  const lease: JobLease = {
    jobId,
    nodeId,
    fencingToken,
    attempt: (current?.attempt ?? 0) + 1,
    leaseExpiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    heartbeatAt: now.toISOString(),
  };
  await store.saveLease(lease);
  return { ok: true, fencingToken, reason: current ? "renewed" : "acquired" };
}

export async function renewLease(
  store: JobStore,
  jobId: string,
  nodeId: string,
  fencingToken: number,
  ttlMs: number,
  now: Date = nowOr(),
): Promise<boolean> {
  const current = await store.getLease(jobId);
  if (!current || current.nodeId !== nodeId || current.fencingToken !== fencingToken) {
    return false;
  }
  if (new Date(current.leaseExpiresAt).getTime() <= now.getTime()) {
    return false;
  }
  await store.saveLease({
    ...current,
    leaseExpiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    heartbeatAt: now.toISOString(),
  });
  return true;
}

export async function claimNextDueJob(
  store: JobStore,
  nodeId: string,
  ttlMs: number,
  now: Date = nowOr(),
): Promise<ClaimResult> {
  const jobs = await store.listJobs();
  const due = jobs
    .filter((j) => new Date(j.scheduledFor).getTime() <= now.getTime())
    .filter(
      (j) =>
        (EXECUTABLE_STATUSES as readonly string[]).includes(j.status) ||
        (j.status === "running" &&
          j.leaseExpiresAt !== null &&
          new Date(j.leaseExpiresAt).getTime() <= now.getTime()),
    )
    .filter((j) => !j.leaseExpiresAt || new Date(j.leaseExpiresAt).getTime() <= now.getTime())
    .sort((a, b) => a.scheduledFor.localeCompare(b.scheduledFor));

  for (const job of due) {
    const acquired = await acquireLease(store, job.jobId, nodeId, ttlMs, now);
    if (!acquired.ok || acquired.fencingToken === null) continue;

    const lease = await store.getLease(job.jobId);
    const claimed: StoredJob = {
      ...job,
      status: "running",
      ownerNodeId: nodeId,
      leaseId: job.jobId,
      fencingToken: acquired.fencingToken,
      attempt: lease?.attempt ?? job.attempt + 1,
      heartbeatAt: now.toISOString(),
      leaseExpiresAt: lease?.leaseExpiresAt ?? null,
      updatedAt: now.toISOString(),
    };
    await store.saveJob(claimed);
    return { ok: true, job: claimed, fencingToken: acquired.fencingToken, reason: "claimed" };
  }
  return { ok: false, job: null, fencingToken: null, reason: "no_due_jobs" };
}

export function canFinalize(job: StoredJob, nodeId: string, fencingToken: number, now: Date = nowOr()): boolean {
  if (job.ownerNodeId !== nodeId) return false;
  if (job.fencingToken !== fencingToken) return false;
  if (!job.leaseExpiresAt || new Date(job.leaseExpiresAt).getTime() <= now.getTime()) return false;
  return true;
}

export async function finalizeJob(
  store: JobStore,
  jobId: string,
  nodeId: string,
  fencingToken: number,
  outcome: Extract<JobStatus, "completed" | "failed" | "retrying">,
  now: Date = nowOr(),
): Promise<void> {
  const job = await store.getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);
  if (!canFinalize(job, nodeId, fencingToken, now)) {
    throw new StaleWorkerError(jobId, nodeId);
  }
  await store.saveJob({
    ...job,
    status: outcome,
    completedAt: outcome === "completed" ? now.toISOString() : null,
    heartbeatAt: now.toISOString(),
    updatedAt: now.toISOString(),
    ownerNodeId: outcome === "retrying" ? null : job.ownerNodeId,
    leaseExpiresAt: outcome === "completed" || outcome === "failed" ? null : job.leaseExpiresAt,
  });
}
