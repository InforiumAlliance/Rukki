import type { JobStore, StoredJob } from "./store.js";

export interface RecoveryReport {
  scanned: number;
  recovered: Array<{ jobId: string; fromNodeId: string | null; newStatus: "queued" | "retrying" }>;
}

export async function recoverExpiredJobs(
  store: JobStore,
  now: Date = new Date(),
  maxAttempts = 5,
): Promise<RecoveryReport> {
  const jobs = await store.listJobs();
  const report: RecoveryReport = { scanned: jobs.length, recovered: [] };

  for (const job of jobs) {
    if (job.status !== "running") continue;
    if (!job.leaseExpiresAt || new Date(job.leaseExpiresAt).getTime() > now.getTime()) continue;

    const reset: StoredJob = {
      ...job,
      status: job.attempt >= maxAttempts ? "failed" : "retrying",
      ownerNodeId: null,
      fencingToken: null,
      leaseId: null,
      leaseExpiresAt: null,
      updatedAt: now.toISOString(),
    };
    await store.saveJob(reset);
    report.recovered.push({ jobId: job.jobId, fromNodeId: job.ownerNodeId, newStatus: reset.status as "retrying" });
  }
  return report;
}
