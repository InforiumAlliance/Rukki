import type { Firestore, Transaction } from "firebase-admin/firestore";
import type { JobLease } from "@rukki/jobs";
import type { JobStore, StoredJob } from "@rukki/jobs";

const JOBS = "jobQueue";
const LEASES = "jobLeases";

export class FirestoreJobStore implements JobStore {
  constructor(private readonly db: Firestore) {}

  async listJobs(): Promise<StoredJob[]> {
    const snap = await this.db.collection(JOBS).get();
    return snap.docs.map((d) => d.data() as StoredJob);
  }

  async getJob(jobId: string): Promise<StoredJob | null> {
    const doc = await this.db.collection(JOBS).doc(jobId).get();
    return doc.exists ? (doc.data() as StoredJob) : null;
  }

  async saveJob(job: StoredJob): Promise<void> {
    await this.db.collection(JOBS).doc(job.jobId).set(job);
  }

  async getLease(jobId: string): Promise<JobLease | null> {
    const doc = await this.db.collection(LEASES).doc(jobId).get();
    return doc.exists ? (doc.data() as JobLease) : null;
  }

  async saveLease(lease: JobLease): Promise<void> {
    await this.db.collection(LEASES).doc(lease.jobId).set(lease);
  }

  /**
   * Atomic claim: re-reads lease + job inside a transaction so two nodes
   * racing for the same expired job produce exactly one winner (§18.4–18.7).
   */
  claimJobAtomically(jobId: string, nodeId: string, ttlMs: number, now: Date): Promise<StoredJob | null> {
    return this.db.runTransaction(async (tx: Transaction) => {
      const jobRef = this.db.collection(JOBS).doc(jobId);
      const leaseRef = this.db.collection(LEASES).doc(jobId);

      const snaps = await tx.getAll(jobRef, leaseRef);
      const jobSnap = snaps[0]!;
      const leaseSnap = snaps[1]!;
      if (!jobSnap.exists) return null;
      const job = jobSnap.data() as StoredJob;
      const claimableStatuses = ["queued", "retrying"];
      const leaseExpired =
        !job.leaseExpiresAt || new Date(job.leaseExpiresAt).getTime() <= now.getTime();
      const eligible =
        (claimableStatuses.includes(job.status) && (!job.leaseExpiresAt || new Date(job.leaseExpiresAt).getTime() <= now.getTime())) ||
        (job.status === "running" && leaseExpired);
      if (!eligible) return null;

      const currentLease = leaseSnap.exists ? (leaseSnap.data() as JobLease) : null;
      if (
        currentLease &&
        currentLease.nodeId !== nodeId &&
        new Date(currentLease.leaseExpiresAt).getTime() > now.getTime()
      ) {
        return null;
      }

      const fencingToken = (currentLease?.fencingToken ?? 0) + 1;
      const lease: JobLease = {
        jobId,
        nodeId,
        fencingToken,
        attempt: (currentLease?.attempt ?? job.attempt) + 1,
        leaseExpiresAt: new Date(now.getTime() + ttlMs).toISOString(),
        heartbeatAt: now.toISOString(),
      };
      tx.set(leaseRef, lease);

      const claimed: StoredJob = {
        ...job,
        status: "running",
        ownerNodeId: nodeId,
        leaseId: jobId,
        fencingToken,
        attempt: lease.attempt,
        heartbeatAt: lease.heartbeatAt,
        leaseExpiresAt: lease.leaseExpiresAt,
        updatedAt: now.toISOString(),
      };
      tx.set(jobRef, claimed);
      return claimed;
    });
  }

  /**
   * Fencing-guarded finalize: write is rejected when the caller's token is
   * stale relative to the stored job — split-brain protection.
   */
  finalizeAtomically(
    jobId: string,
    nodeId: string,
    fencingToken: number,
    outcome: "completed" | "failed" | "retrying",
    now: Date,
  ): Promise<"applied" | "stale"> {
    return this.db.runTransaction(async (tx: Transaction) => {
      const ref = this.db.collection(JOBS).doc(jobId);
      const snap = await tx.get(ref);
      if (!snap.exists) return "stale";
      const job = snap.data() as StoredJob;
      if (job.ownerNodeId !== nodeId || job.fencingToken !== fencingToken) return "stale";
      if (job.leaseExpiresAt && new Date(job.leaseExpiresAt).getTime() <= now.getTime()) return "stale";

      tx.set(ref, {
        ...job,
        status: outcome,
        completedAt: outcome === "completed" ? now.toISOString() : null,
        ownerNodeId: outcome === "retrying" ? null : job.ownerNodeId,
        leaseExpiresAt: outcome === "retrying" ? job.leaseExpiresAt : null,
        heartbeatAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      return "applied";
    });
  }
}
